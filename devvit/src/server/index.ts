import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { createServer, getServerPort, settings, context, reddit, redis } from '@devvit/web/server';
import type { OnCommentCreateRequest, OnCommentUpdateRequest, OnCommentDeleteRequest, TriggerResponse, MenuItemRequest, UiResponse } from '@devvit/web/shared';
import { getTrackedSubreddit } from './config.ts';
import { normalizeCommentEvent, toIso } from './ingest.ts';
import { acknowledge, peekPending, enqueueComment, getPendingCount, removeStoredBodyAndQueueDeletion } from './outbox.ts';
import { deliverBatch } from './delivery.ts';
import { createActions } from './reddit/actions.ts';
import { pollOneAction } from './reddit/transport.ts';
import { ActionError, postId, type Scope } from './reddit/scope.ts';

const app = new Hono();
async function installation() {
  const subreddit = await reddit.getCurrentSubreddit();
  if (context.subredditId !== subreddit.id) throw new Error('Installation mismatch');
  const threadIds = [...(getTrackedSubreddit(subreddit.name)?.tradeThreadPostIds ?? [])];
  let sandboxThread: string | undefined;
  const configured = await settings.get<string>('sandboxThreadId');
  if (subreddit.type === 'private' && configured) {
    const id = postId(configured);
    const post = await reddit.getPostById(id);
    if (post.subredditId === subreddit.id) { sandboxThread = id; threadIds.push(id); }
  }
  const scope: Scope = {subredditId:subreddit.id, subredditName:subreddit.name, threadIds};
  const actions = createActions(reddit, subreddit, scope, {
    get: id => redis.hGet('tradeflair:reply-claims', id),
    claim: async id => (await redis.hSetNX('tradeflair:reply-claims', id, 'pending')) === 1,
    complete: async (id, replyId) => { await redis.hSet('tradeflair:reply-claims', {[id]:replyId}); },
  });
  return {subreddit, scope, actions, sandboxThread};
}
const ok: TriggerResponse = {status:'ok'};
async function requireModerator(subreddit: Awaited<ReturnType<typeof reddit.getCurrentSubreddit>>) {
  const user = await reddit.getCurrentUser();
  if (!user || !(await subreddit.getModerators({username:user.username,limit:1}).all()).some(mod => mod.username.toLowerCase() === user.username.toLowerCase())) throw new Error('Moderator required');
}
async function collect(input: OnCommentCreateRequest | OnCommentUpdateRequest, type: 'CommentCreate' | 'CommentUpdate') {
  if (await settings.get<boolean>('collectionEnabled') !== true) {
    // A configured sandbox may be used to diagnose a disabled setting.
    if (await settings.get<string>('sandboxThreadId')) console.log('[TradeFlair] ignored', type, 'collection-disabled');
    return;
  }
  const {scope, subreddit} = await installation();
  if (subreddit.type === 'private') console.log('[TradeFlair] received', type);
  const result = normalizeCommentEvent(input, type, new Date(), (name, id) => name?.toLowerCase() === scope.subredditName.toLowerCase() && !!id && scope.threadIds.includes(id), scope);
  if (result.status === 'ignored' && subreddit.type === 'private') console.log('[TradeFlair] ignored', type, result.reason);
  if (result.status === 'queued') {
    if (input.comment?.deleted) await removeStoredBodyAndQueueDeletion({...result.record,eventType:'CommentDelete'});
    else await enqueueComment(result.record);
    console.log("[TradeFlair] collected",type,"pending",await getPendingCount());
  }
}
app.post('/internal/triggers/on-comment-create', async c => {
  await collect(await c.req.json<OnCommentCreateRequest>(), 'CommentCreate');
  return c.json(ok);
});
app.post('/internal/triggers/on-comment-update', async c => {
  await collect(await c.req.json<OnCommentUpdateRequest>(), 'CommentUpdate');
  return c.json(ok);
});
app.post('/internal/triggers/on-comment-delete', async c => {
  const input = await c.req.json<OnCommentDeleteRequest>();
  const {scope} = await installation();
  if (input.subreddit?.id !== scope.subredditId || !scope.threadIds.includes(input.postId)) return c.json(ok);
  await removeStoredBodyAndQueueDeletion({
    eventType:'CommentDelete', commentId:input.commentId, postId:input.postId,
    subredditId:scope.subredditId, subredditName:scope.subredditName, observedAt:new Date().toISOString(), deletedAt:toIso(input.deletedAt),
  });
  console.log("[TradeFlair] collected CommentDelete pending",await getPendingCount());
  return c.json(ok);
});
app.post('/internal/tasks/drain-outbox', async c => {
  if (await settings.get<boolean>('deliveryEnabled') !== true) return c.json({status:'disabled'});
  const {subreddit} = await installation();
  if (subreddit.type === 'private') return c.json({status:'sandbox-external-disabled'});
  const token = await settings.get<string>('deliveryToken');
  if (!token?.trim() || token.length < 32) return c.json({status:'missing-token'}, 503);
  const result = await deliverBatch({token, queue:{peek:peekPending, acknowledge}});
  console.log('[TradeFlair] delivery', JSON.stringify({...result,pending:await getPendingCount()}));
  return c.json(result);
});
app.post('/internal/tasks/poll-actions', async c => {
  if (await settings.get<boolean>('actionsEnabled') !== true) return c.json({status:'disabled'});
  const {scope, actions, subreddit} = await installation();
  if (!scope.threadIds.length || subreddit.type === 'private') return c.json({status:'out-of-scope'});
  const token = await settings.get<string>('deliveryToken');
  if (!token || token.length < 32) return c.json({status:'missing-token'},503);
  const result = await pollOneAction({scope, token, writesEnabled:await settings.get<boolean>('redditWritesEnabled') === true, execute:actions.execute});
  console.log('[TradeFlair] actions', JSON.stringify(result));
  return c.json(result);
});
app.post('/internal/menu/inspect', async c => {
  try {
    const {targetId} = await c.req.json<MenuItemRequest>();
    const {actions, subreddit} = await installation();
    await requireModerator(subreddit);
    const comment = await actions.comments.read(targetId);
    if (!comment.authorName) return c.json<UiResponse>({showToast:'TradeFlair: unavailable comment'});
    await actions.flair.read(comment.authorName);
    return c.json<UiResponse>({showToast:'TradeFlair: comment and user flair read successfully'});
  } catch {return c.json<UiResponse>({showToast:'TradeFlair: comment not available in tracked scope'});}
});
app.post('/internal/menu/sandbox', async c => {
  let stage = 'request';
  try {
    const {targetId} = await c.req.json<MenuItemRequest>();
    stage = 'installation';
    const {actions, sandboxThread, subreddit} = await installation();
    stage = 'moderator-check';
    await requireModerator(subreddit);
    stage = 'sandbox-settings';
    const testUser = await settings.get<string>('sandboxUsername');
    if (!sandboxThread || !testUser || await settings.get<boolean>('sandboxWritesEnabled') !== true) return c.json<UiResponse>({showToast:'TradeFlair: private sandbox and test write settings required'});
    stage = 'read-comment';
    const comment = await actions.comments.read(targetId);
    if (comment.postId !== sandboxThread || comment.authorName?.toLowerCase() !== testUser.toLowerCase() || !comment.parentId.startsWith('t1_')) return c.json<UiResponse>({showToast:'TradeFlair: use a confirmation reply by the configured test account'});
    stage = 'list-comments';
    await actions.comments.list({postId:sandboxThread,limit:10});
    stage = 'read-flair';
    const flair = await actions.flair.read(testUser);
    stage = 'set-flair';
    await actions.flair.update({username:testUser,text:await settings.get<string>('sandboxFlairText') ?? 'Trades: 1',expectedText:flair.text},true);
    stage = 'reply-added';
    await actions.messaging.replyAdded(targetId,true);
    console.log('[TradeFlair] sandbox test passed');
    return c.json<UiResponse>({showToast:'TradeFlair: comment read/list, flair update and acknowledgement passed'});
  } catch (error) {
    // Never emit raw SDK errors or user data: they can contain sensitive request details.
    const reason = error instanceof ActionError ? error.code : 'reddit-operation-failed';
    console.warn('[TradeFlair] sandbox failed', JSON.stringify({stage,reason}));
    return c.json<UiResponse>({showToast:`TradeFlair: ${stage} failed (${reason})`});
  }
});
serve({fetch:app.fetch,createServer,port:getServerPort()});

import type { RedditClient, Comment } from '@devvit/web/server';
import { ActionError, assertScopedComment, type Scope } from './scope.ts';

export type ReplyClaims = {
  get(id: string): Promise<string | undefined>;
  claim(id: string): Promise<boolean>;
  complete(id: string, replyId: string): Promise<void>;
};
const ACK = 'Added!';
const MAX_REPLIES = 100;

/** Restricted to TradeFlair acknowledgement replies, not an arbitrary comment relay. */
export function createMessaging(reddit: Pick<RedditClient, 'submitComment' | 'getAppUser' | 'getComments'>, scope: Scope, claims: ReplyClaims, getScoped: (id: unknown) => Promise<Comment>) {
  async function replyAdded(targetId: unknown, writesEnabled: boolean) {
    if (!writesEnabled) throw new ActionError('writes-disabled');
    const target = await getScoped(targetId);
    if (!target.parentId.startsWith('t1_') || target.removed || target.spam || target.locked || ['[deleted]', '[removed]'].includes(target.body) || target.authorName === '[deleted]') throw new ActionError('invalid-confirmation-target');
    const appUser = await reddit.getAppUser();
    if (!appUser || appUser.id === target.authorId || appUser.username.toLowerCase() === target.authorName.toLowerCase()) throw new ActionError('invalid-confirmation-target');
    // Check durable idempotency marker and existing direct replies before posting.
    const prior = await claims.get(target.id);
    if (prior && prior !== 'pending') return { replyId: prior, created: false };
    const listing = reddit.getComments({ postId: target.postId, commentId: target.id, limit: MAX_REPLIES, pageSize: MAX_REPLIES, sort: 'new' });
    const direct = await listing.all();
    for (const reply of direct) {
      assertScopedComment(scope, reply);
      if (reply.parentId === target.id && reply.body.trim() === ACK && (reply.authorId === appUser.id || reply.authorName.toLowerCase() === appUser.username.toLowerCase())) {
        await claims.complete(target.id, reply.id);
        return { replyId: reply.id, created: false };
      }
    }
    if (prior === 'pending') throw new ActionError('reply-outcome-uncertain');
    if (listing.hasMore || direct.length >= MAX_REPLIES) throw new ActionError('reply-search-incomplete');
    if (!await claims.claim(target.id)) throw new ActionError('reply-outcome-uncertain');
    // Claim BEFORE side-effect. On timeout/crash keep claim and reconcile against
    // existing Reddit replies; never post a second time blindly.
    let reply: Comment;
    try {
      reply = await reddit.submitComment({ id: target.id, text: ACK, runAs: 'APP' });
      assertScopedComment(scope, reply);
      if (reply.parentId !== target.id) throw new Error('wrong reply parent');
      await claims.complete(target.id, reply.id);
    } catch { throw new ActionError('reply-outcome-uncertain'); }
    return { replyId: reply.id, created: true };
  }
  return { replyAdded };
}

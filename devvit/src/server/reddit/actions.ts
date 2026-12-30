import type { RedditClient, Subreddit } from '@devvit/web/server';
import { createComments } from './comments.ts';
import { createFlair } from './flair.ts';
import { createMessaging, type ReplyClaims } from './messaging.ts';
import { ActionError, type Scope } from './scope.ts';

export const ACTION_TYPES = ['read-comment','list-comments','read-flair','list-flair','set-flair','reply-added'] as const;
export type ActionResult = { jobId: string; status: 'completed' | 'rejected' | 'retry' | 'uncertain'; result?: unknown; reason?: string };
export function createActions(reddit: RedditClient, subreddit: Subreddit, scope: Scope, claims: ReplyClaims) {
  if (subreddit.id !== scope.subredditId || subreddit.name.toLowerCase() !== scope.subredditName.toLowerCase()) throw new ActionError('wrong-subreddit');
  const comments = createComments(reddit, scope);
  const flair = createFlair(reddit, subreddit, scope);
  const messaging = createMessaging(reddit, scope, claims, comments.getScoped);

  async function execute(input: unknown, writesEnabled: boolean): Promise<ActionResult> {
    const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
    const id = raw.jobId;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new ActionError('invalid-job-id');
    try {
      if (raw.subredditId !== scope.subredditId || (raw.subredditName !== undefined && (typeof raw.subredditName !== 'string' || raw.subredditName.toLowerCase() !== scope.subredditName.toLowerCase()))) throw new ActionError('wrong-subreddit');
      if (!scope.threadIds.length) throw new ActionError('no-tracked-threads');
      let result: unknown;
      switch (raw.type) {
        case 'read-comment': result = await comments.read(raw.commentId); break;
        case 'list-comments': result = await comments.list({ postId: raw.postId, parentCommentId: raw.parentCommentId, limit: raw.limit }); break;
        case 'read-flair': result = await flair.read(raw.username); break;
        case 'list-flair': result = await flair.list({ limit: raw.limit, after: raw.after }); break;
        case 'set-flair': result = await flair.update({ username: raw.username, text: raw.text, expectedText: raw.expectedText }, writesEnabled); break;
        case 'reply-added': result = await messaging.replyAdded(raw.commentId, writesEnabled); break;
        default: throw new ActionError('unsupported-action');
      }
      return { jobId: id, status: 'completed', result };
    } catch (error) {
      if (!(error instanceof ActionError)) return { jobId: id, status: 'retry', reason: 'reddit-operation-failed' };
      const uncertain = error.code === 'reply-outcome-uncertain' || error.code === 'flair-verification-failed';
      return { jobId: id, status: uncertain ? 'uncertain' : 'rejected', reason: error.code };
    }
  }
  return { execute, comments, flair, messaging };
}

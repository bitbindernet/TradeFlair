/** No caller may supply a different subreddit. Scope is derived from Devvit context. */
export type Scope = {
  subredditId: string;
  subredditName: string;
  threadIds: readonly string[];
};
export type CommentId = `t1_${string}`;
export type PostId = `t3_${string}`;
export class ActionError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}
export function commentId(value: unknown): CommentId {
  if (typeof value !== 'string' || !/^t1_[a-z0-9]{1,13}$/.test(value)) throw new ActionError('invalid-comment-id');
  return value as CommentId;
}
export function postId(value: unknown): PostId {
  if (typeof value !== 'string' || !/^t3_[a-z0-9]{1,13}$/.test(value)) throw new ActionError('invalid-post-id');
  return value as PostId;
}
export function username(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,20}$/.test(value)) throw new ActionError('invalid-username');
  return value;
}
export function trackedPost(scope: Scope, value: unknown): PostId {
  const id = postId(value);
  if (!scope.threadIds.includes(id)) throw new ActionError('untracked-thread');
  return id;
}
export function assertScopedComment(scope: Scope, comment: {subredditId: string; postId: string}): void {
  if (comment.subredditId !== scope.subredditId) throw new ActionError('wrong-subreddit');
  trackedPost(scope, comment.postId);
}
export function boundedLimit(value: unknown, fallback = 25, max = 50): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) throw new ActionError('invalid-limit');
  return value;
}

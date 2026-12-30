import type { RedditClient, Comment } from '@devvit/web/server';
import { ActionError, assertScopedComment, boundedLimit, commentId, trackedPost, type Scope } from './scope.ts';

type RedditComments = Pick<RedditClient, 'getCommentById' | 'getComments' | 'getPostById'>;
export function serializeComment(comment: Comment) {
  const unavailable = comment.removed || comment.spam || comment.authorName === '[deleted]' || comment.body === '[deleted]' || comment.body === '[removed]';
  return {
    commentId: comment.id, postId: comment.postId, parentId: comment.parentId,
    subredditId: comment.subredditId, subredditName: comment.subredditName,
    authorName: unavailable ? undefined : comment.authorName,
    body: unavailable ? undefined : comment.body,
    createdAt: comment.createdAt.toISOString(), edited: comment.edited,
    unavailable,
  };
}
export function createComments(reddit: RedditComments, scope: Scope) {
  async function getScoped(id: unknown): Promise<Comment> {
    // Validate the returned object before exposing content or making mutations.
    const comment = await reddit.getCommentById(commentId(id));
    assertScopedComment(scope, comment);
    return comment;
  }
  async function read(id: unknown) { return serializeComment(await getScoped(id)); }
  async function list(input: {postId: unknown; parentCommentId?: unknown; limit?: unknown}) {
    const id = trackedPost(scope, input.postId);
    const limit = boundedLimit(input.limit);
    const post = await reddit.getPostById(id);
    if (post.subredditId !== scope.subredditId) throw new ActionError('wrong-subreddit');
    const parent = input.parentCommentId === undefined ? undefined : await getScoped(input.parentCommentId);
    if (parent && parent.postId !== id) throw new ActionError('wrong-parent-thread');
    const listing = reddit.getComments({ postId: id, commentId: parent?.id, limit, pageSize: limit, sort: 'new' });
    const items = await listing.all();
    const comments = items.map(item => {
      assertScopedComment(scope, item);
      if (item.postId !== id) throw new ActionError('wrong-parent-thread');
      return serializeComment(item);
    });
    return { comments, truncated: listing.hasMore || comments.length >= limit };
  }
  return { getScoped, read, list };
}

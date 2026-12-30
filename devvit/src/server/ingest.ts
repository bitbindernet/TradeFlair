import type { OnCommentCreateRequest, OnCommentUpdateRequest } from '@devvit/web/shared';
import { isTrackedTradeThread } from './config.ts';
import type { QueuedComment } from './outbox.ts';

export type CommentIngestResult =
  | { status: 'ignored'; reason: 'missing-comment' | 'untracked-thread' }
  | { status: 'queued'; record: QueuedComment };

export function toIso(value: unknown): string | undefined {
  if (value == null) return undefined;

  const date = value instanceof Date ? value : new Date(typeof value === 'number' && Math.abs(value) < 1e11 ? value * 1000 : value as string | number);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * Convert a Devvit CommentCreate trigger payload into TradeFlair's normalized
 * queue record. This function intentionally performs no Redis or HTTP I/O so
 * the event contract can be unit tested independently.
 */
export function normalizeCommentEvent(
  input: OnCommentCreateRequest | OnCommentUpdateRequest,
  eventType: 'CommentCreate' | 'CommentUpdate',
  observedAt = new Date(),
  tracked = isTrackedTradeThread
): CommentIngestResult {
  const comment = input.comment;
  const subreddit = input.subreddit;

  if (!comment?.id || !comment.postId) {
    return { status: 'ignored', reason: 'missing-comment' };
  }

  if (!tracked(subreddit?.name, comment.postId)) {
    return { status: 'ignored', reason: 'untracked-thread' };
  }

  return {
    status: 'queued',
    record: {
      eventType,
      commentId: comment.id,
      postId: comment.postId,
      parentId: comment.parentId,
      subredditId: subreddit?.id ?? comment.subredditId,
      subredditName: subreddit?.name,
      authorId: input.author?.id,
      authorName: input.author?.name ?? comment.author,
      body: comment.deleted ? undefined : comment.body,
      permalink: comment.permalink,
      createdAt: toIso(comment.createdAt),
      observedAt: observedAt.toISOString(),
    },
  };
}

export function normalizeCommentCreate(input: OnCommentCreateRequest, observedAt = new Date()): CommentIngestResult {
  return normalizeCommentEvent(input, 'CommentCreate', observedAt);
}

import { redis } from '@devvit/web/server';
import { createOutbox } from './queue.ts';

export type QueuedComment = {
  eventType: 'CommentCreate' | 'CommentUpdate' | 'CommentDelete';
  commentId: string;
  postId: string;
  parentId?: string;
  subredditId?: string;
  subredditName?: string;
  authorId?: string;
  authorName?: string;
  body?: string;
  permalink?: string;
  createdAt?: string;
  observedAt: string;
  deletedAt?: string;
};

const outbox = createOutbox(redis);
export const enqueueComment = outbox.enqueue;
export const removeStoredBodyAndQueueDeletion = outbox.enqueue;
export const getPendingCount = outbox.count;
export const peekPending = outbox.peek;
export const acknowledge = outbox.acknowledge;

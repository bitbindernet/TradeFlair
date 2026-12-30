import { createHash } from 'node:crypto';
import type { RedisClient } from '@devvit/web/server';
import type { QueuedComment } from './outbox.ts';

const COMMENTS = 'tradeflair:comments';
const OUTBOX = 'tradeflair:outbox';
const DELETED = 'tradeflair:deleted';
export const MAX_BATCH_SIZE = 20;
const MAX_ATTEMPTS = 5;

export type DeliveryRecord = QueuedComment & { version: string };
export type Receipt = Pick<DeliveryRecord, 'commentId' | 'version'>;

type QueueRedis = Pick<RedisClient, 'watch' | 'hGet' | 'zScore' | 'zRange' | 'zCard'>;
const version = (raw: string) => createHash('sha256').update(raw).digest('hex');

/** Installation-scoped queue. WATCH guards the payload and index together. */
export function createOutbox(redis: QueueRedis) {
  async function enqueue(record: QueuedComment): Promise<void> {
    const deleted = record.eventType === 'CommentDelete';
    // Do not retain unnecessary identifying information in tombstones.
    const payload = deleted ? {
      eventType: record.eventType, commentId: record.commentId, postId: record.postId,
      subredditId: record.subredditId, subredditName: record.subredditName,
      observedAt: record.observedAt, deletedAt: record.deletedAt,
    } : record;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const tx = await redis.watch(COMMENTS, OUTBOX, DELETED);
      try {
        if (!deleted && await redis.hGet(DELETED, record.commentId)) {
          await tx.multi();
          await tx.discard();
          return;
        }
        const current = await redis.hGet(COMMENTS, record.commentId);
        if (!deleted && current && JSON.parse(current).eventType === 'CommentUpdate' && record.eventType === 'CommentCreate') {
          await tx.multi();
          await tx.discard();
          return;
        }
        const score = await redis.zScore(OUTBOX, record.commentId);
        await tx.multi();
        await tx.hSet(COMMENTS, { [record.commentId]: JSON.stringify(payload) });
        if (score == null) await tx.zAdd(OUTBOX, { member: record.commentId, score: Date.now() });
        if (deleted) await tx.hSet(DELETED, { [record.commentId]: '1' });
        const result = await tx.exec();
        if (result.length === 1 + Number(score == null) + Number(deleted) && result.every(v => typeof v === 'number')) return;
      } catch (error) {
        await tx.discard().catch(() => undefined);
        throw error;
      }
    }
    throw new Error('Outbox enqueue conflicted repeatedly');
  }

  async function peek(limit = MAX_BATCH_SIZE): Promise<DeliveryRecord[]> {
    const size = Math.min(MAX_BATCH_SIZE, Math.max(0, Math.trunc(limit)));
    if (!size) return [];
    const members = await redis.zRange(OUTBOX, 0, size - 1, { by: 'rank' });
    const records: DeliveryRecord[] = [];
    for (const { member } of members) {
      const raw = await redis.hGet(COMMENTS, member);
      if (!raw) continue; // A concurrent acknowledgement may have removed this item.
      const record = JSON.parse(raw) as QueuedComment;
      if (record.commentId !== member) throw new Error('Outbox record identity mismatch');
      records.push({ ...record, version: version(raw) });
    }
    return records;
  }

  async function acknowledge(receipts: Receipt[]): Promise<number> {
    let removed = 0;
    for (const receipt of receipts) {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const tx = await redis.watch(COMMENTS, OUTBOX);
        try {
          const raw = await redis.hGet(COMMENTS, receipt.commentId);
          if (!raw || version(raw) !== receipt.version) {
            await tx.multi();
            await tx.discard();
            break; // Never remove a newer create/delete event using an old receipt.
          }
          await tx.multi();
          await tx.zRem(OUTBOX, [receipt.commentId]);
          await tx.hDel(COMMENTS, [receipt.commentId]);
          const result = await tx.exec();
          if (result.length === 2 && result.every(v => typeof v === 'number')) { removed++; break; }
        } catch (error) {
          await tx.discard().catch(() => undefined);
          throw error;
        }
      }
    }
    return removed;
  }

  return { enqueue, peek, acknowledge, count: () => redis.zCard(OUTBOX) };
}

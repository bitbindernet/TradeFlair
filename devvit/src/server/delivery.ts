import { MAX_BATCH_SIZE, type DeliveryRecord, type Receipt } from './queue.ts';

export const DELIVERY_URL = 'https://api.tradeflair.bitbinder.net/api/devvit/comments/batch';
export const DELIVERY_TIMEOUT_MS = 10_000;

type DeliveryQueue = {
  peek(limit: number): Promise<DeliveryRecord[]>;
  acknowledge(receipts: Receipt[]): Promise<number>;
};
type DeliveryOptions = {
  token: string;
  queue: DeliveryQueue;
  fetcher?: typeof fetch;
};
export type DeliveryResult = {
  attempted: number;
  accepted: number;
  acknowledged: number;
  retry: number;
  status: 'empty' | 'delivered' | 'failed';
  httpStatus?: number;
  oldestAgeMs?: number;
};

export async function deliverBatch({ token, queue, fetcher = fetch }: DeliveryOptions): Promise<DeliveryResult> {
  if (!token.trim()) throw new Error('Missing delivery token');
  const records = await queue.peek(MAX_BATCH_SIZE);
  const oldestAgeMs = records.length ? Math.max(0, Date.now() - Math.min(...records.map(r => Date.parse(r.observedAt)).filter(Number.isFinite))) : undefined;
  const base = { attempted: records.length, accepted: 0, acknowledged: 0, retry: records.length, oldestAgeMs: Number.isFinite(oldestAgeMs) ? oldestAgeMs : undefined };
  if (!records.length) return { ...base, status: 'empty' };
  let response: Response;
  let data: unknown;
  try {
    response = await fetcher(DELIVERY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      // Only send fields needed for durable trade processing; the backend can derive permalinks.
      body: JSON.stringify({ records: records.map(({ authorId: _authorId, permalink: _permalink, ...record }) => record) }),
    });
    if (!response.ok) return { ...base, status: 'failed', httpStatus: response.status };
    data = await response.json();
  } catch {
    return { ...base, status: 'failed' };
  }

  if (!data || typeof data !== 'object' || !('accepted' in data) || !Array.isArray(data.accepted)) {
    return { ...base, status: 'failed', httpStatus: response.status };
  }
  const allowed = new Map(records.map(record => [record.commentId, record.version]));
  const accepted = new Map<string, Receipt>();
  for (const receipt of data.accepted) {
    if (!receipt || typeof receipt.commentId !== 'string' || typeof receipt.version !== 'string' ||
        allowed.get(receipt.commentId) !== receipt.version) {
      return { ...base, status: 'failed', httpStatus: response.status }; // Fail closed on invalid receipts.
    }
    accepted.set(receipt.commentId, { commentId: receipt.commentId, version: receipt.version });
  }
  const acknowledged = await queue.acknowledge([...accepted.values()]);
  return { ...base, accepted: accepted.size, acknowledged, retry: records.length - acknowledged, status: 'delivered', httpStatus: response.status };
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { deliverBatch, DELIVERY_URL } from './delivery.ts';
import { MAX_BATCH_SIZE, type DeliveryRecord, type Receipt } from './queue.ts';

const record = (commentId: string): DeliveryRecord => ({
  commentId, version: commentId.repeat(2), postId: 't3_1456rzb', eventType: 'CommentCreate',
  observedAt: '2026-12-30T12:00:00.000Z',
});
const records = [record('t1_one'), record('t1_two')];
function fixture() {
  const acknowledgements: Receipt[] = [];
  return {
    acknowledgements,
    token: 'test-only-token',
    queue: {
      peek: async (limit: number) => { assert.equal(limit, MAX_BATCH_SIZE); return records; },
      acknowledge: async (receipts: Receipt[]) => { acknowledgements.push(...receipts); return receipts.length; },
    },
  };
}

test('sends bounded authenticated HTTPS batch and acknowledges only accepted version', async () => {
  const f = fixture();
  const receipt = { commentId: records[0]!.commentId, version: records[0]!.version };
  const result = await deliverBatch({ ...f, fetcher: async (url, options) => {
    assert.equal(url, DELIVERY_URL);
    assert.equal(options?.method, 'POST');
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer test-only-token');
    assert.equal(options?.redirect, 'error');
    assert.deepEqual(JSON.parse(options?.body as string), { records });
    return Response.json({ accepted: [receipt, receipt] });
  } });
  assert.deepEqual(f.acknowledgements, [receipt]);
  assert.equal(result.retry, 1);
});
test('failed requests preserve every item', async () => {
  for (const fetcher of [
    async () => { throw new Error('timeout'); },
    async () => new Response('', { status: 503 }),
    async () => new Response('not json'),
    async () => Response.json({ accepted: [{commentId: 't1_one', version: 'wrong'}] }),
    async () => Response.json({ accepted: [{commentId: 't1_other', version: 'bad'}] }),
  ]) {
    const f = fixture();
    const result = await deliverBatch({ ...f, fetcher });
    assert.equal(result.status, 'failed');
    assert.equal(result.retry, 2);
    assert.deepEqual(f.acknowledgements, []);
  }
});
test('empty queue does not fetch', async () => {
  const f = fixture();
  const result = await deliverBatch({ ...f, queue: { ...f.queue, peek: async () => [] }, fetcher: async () => { throw new Error('unexpected fetch'); } });
  assert.equal(result.status, 'empty');
});
test('acknowledgement of superseded record counts as pending', async () => {
  const f = fixture();
  const result = await deliverBatch({
    ...f, queue: { ...f.queue, acknowledge: async () => 0 },
    fetcher: async () => Response.json({ accepted: records }),
  });
  assert.equal(result.accepted, 2);
  assert.equal(result.acknowledged, 0);
  assert.equal(result.retry, 2);
});

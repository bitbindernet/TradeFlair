import assert from 'node:assert/strict';
import test from 'node:test';
import { createOutbox, MAX_BATCH_SIZE } from './queue.ts';
import type { RedisClient } from '@devvit/web/server';
import type { QueuedComment } from './outbox.ts';

// Small optimistic-transaction fake. This exercises our compare/ack semantics,
// not the real hosted Redis implementation.
function fakeRedis() {
  const hashes = new Map<string, Map<string,string>>();
  const scores = new Map<string,number>();
  let generation = 0;
  let conflict: (() => Promise<void>) | undefined;
  function hash(key: string) {
    if (!hashes.has(key)) hashes.set(key, new Map());
    return hashes.get(key)!;
  }
  const redis = {
    hGet: async (key: string, field: string) => hash(key).get(field),
    zScore: async (_key: string, member: string) => scores.get(member),
    zRange: async (_key: string, start: number, end: number) => [...scores.entries()]
      .sort((a,b) => a[1]-b[1] || a[0].localeCompare(b[0]))
      .slice(start,end+1).map(([member,score]) => ({ member,score })),
    zCard: async () => scores.size,
    watch: async () => {
      const snapshot = generation;
      const changes: (()=>number)[] = [];
      const tx = {
        multi: async () => {},
        discard: async () => {},
        hSet: async (key: string, values: Record<string,string>) => { changes.push(() => { for (const [k,v] of Object.entries(values)) hash(key).set(k,v); return 1; }); return tx; },
        hDel: async (key: string, fields: string[]) => { changes.push(() => { for (const field of fields) hash(key).delete(field); return 1; }); return tx; },
        zAdd: async (_key: string, entry: {member:string;score:number}) => { changes.push(() => { scores.set(entry.member,entry.score); return 1; }); return tx; },
        zRem: async (_key: string, members: string[]) => { changes.push(() => { for (const member of members) scores.delete(member); return 1; }); return tx; },
        exec: async () => {
          if (conflict) { const action = conflict; conflict = undefined; await action(); }
          if (snapshot !== generation) return [];
          generation++; return changes.map(change => change());
        },
      };
      return tx;
    },
  };
  return { redis: redis as unknown as RedisClient, injectConflict: (fn: () => Promise<void>) => { conflict = fn; } };
}
const create = (commentId = 't1_one'): QueuedComment => ({
  commentId, postId: 't3_1456rzb', eventType: 'CommentCreate',
  body: 'confirmed', authorName: 'example', permalink: '/example', observedAt: new Date().toISOString(),
});

test('duplicate create has one pending item; version-specific acknowledgement drains it', async () => {
  const queue = createOutbox(fakeRedis().redis);
  await queue.enqueue(create());
  await queue.enqueue({ ...create(), body: 'new body' });
  assert.equal(await queue.count(), 1);
  const pending = await queue.peek();
  assert.equal(pending[0]?.body, 'new body');
  assert.equal(await queue.acknowledge(pending), 1);
  assert.equal(await queue.count(), 0);
});
test('delete during delivery is not removed by old acknowledgement; late create cannot resurrect it', async () => {
  const f = fakeRedis();
  const queue = createOutbox(f.redis);
  await queue.enqueue(create());
  const pending = await queue.peek();
  f.injectConflict(async () => queue.enqueue({ ...create(), eventType: 'CommentDelete' }));
  assert.equal(await queue.acknowledge(pending), 0);
  const next = await queue.peek();
  assert.equal(next[0]?.eventType, 'CommentDelete');
  assert.equal(next[0]?.body, undefined);
  assert.equal(next[0]?.authorName, undefined);
  assert.equal(next[0]?.permalink, undefined);
  await queue.acknowledge(next);
  await queue.enqueue(create());
  assert.equal(await queue.count(), 0);
});
test('batch bounds and individual acknowledgement', async () => {
  const queue = createOutbox(fakeRedis().redis);
  for (let i=0;i<MAX_BATCH_SIZE+1;i++) await queue.enqueue(create('t1_'+i));
  assert.equal((await queue.peek(1000)).length, MAX_BATCH_SIZE);
  assert.equal((await queue.peek(0)).length, 0);
  const [first] = await queue.peek();
  assert.ok(first);
  await queue.acknowledge([first]);
  assert.equal(await queue.count(), MAX_BATCH_SIZE);
});

test('pending edit wins over delayed create', async () => {
  const queue = createOutbox(fakeRedis().redis);
  await queue.enqueue({...create(),eventType:'CommentUpdate',body:'edited'});
  await queue.enqueue({...create(),body:'stale'});
  assert.equal((await queue.peek())[0]?.body,'edited');
});

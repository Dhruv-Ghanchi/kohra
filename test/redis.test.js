import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRedis, createRedisCommunityFeed, createRedisLimiter, redisConfig } from '../server/redis.js';

// Tiny in-process stand-in for the Upstash REST pipeline (only the commands Kohra uses).
function fakeUpstash() {
  const kv = new Map(); const z = new Map(); const sets = new Map();
  const run = ([cmd, ...a]) => {
    switch (cmd) {
      case 'SET': kv.set(a[0], a[1]); return 'OK';
      case 'GET': return kv.get(a[0]) ?? null;
      case 'MGET': return a.map((k) => kv.get(k) ?? null);
      case 'INCR': { const n = Number(kv.get(a[0]) ?? 0) + 1; kv.set(a[0], String(n)); return n; }
      case 'PEXPIRE': return 1;
      case 'ZADD': { const m = z.get(a[0]) ?? new Map(); m.set(a[2], Number(a[1])); z.set(a[0], m); return 1; }
      case 'ZREMRANGEBYSCORE': { const m = z.get(a[0]); if (m) for (const [id, s] of m) if (s <= Number(a[2])) m.delete(id); return 0; }
      case 'ZRANGE': { const m = z.get(a[0]) ?? new Map(); const min = Number(a[2]); return [...m].filter(([, s]) => s >= min).sort((x, y) => y[1] - x[1]).map(([id]) => id); }
      case 'SADD': { const s = sets.get(a[0]) ?? new Set(); const had = s.has(a[1]); s.add(a[1]); sets.set(a[0], s); return had ? 0 : 1; }
      case 'SCARD': return sets.get(a[0])?.size ?? 0;
      default: throw new Error(`unsupported ${cmd}`);
    }
  };
  return async (url, init) => ({ ok: true, json: async () => JSON.parse(init.body).map((c) => ({ result: run(c) })) });
}

test('redisConfig accepts Upstash or Vercel KV variable names', () => {
  assert.equal(redisConfig({}), null);
  assert.deepEqual(redisConfig({ KV_REST_API_URL: 'https://x.upstash.io/', KV_REST_API_TOKEN: 't' }), { url: 'https://x.upstash.io', token: 't' });
});

test('Redis feed is shared across instances and hides after 3 distinct reports', async () => {
  const fetchImpl = fakeUpstash();
  const a = createRedisCommunityFeed(createRedis({ url: 'u', token: 't' }, fetchImpl));
  const b = createRedisCommunityFeed(createRedis({ url: 'u', token: 't' }, fetchImpl));
  const item = await a.add({ city: 'Delhi', condition: 'smoke', consent: true });
  const seen = await b.list('delhi');
  assert.equal(seen.items.length, 1);
  assert.equal(seen.counts.smoke, 1);
  await b.report(item.id, 'ip1'); await b.report(item.id, 'ip1');
  assert.equal((await a.list('Delhi')).items.length, 1, 'same reporter counts once');
  await b.report(item.id, 'ip2');
  assert.equal((await b.report(item.id, 'ip3')).hidden, true);
  assert.equal((await a.list('Delhi')).items.length, 0);
});

test('Redis limiter is shared and falls back locally when Redis fails', async () => {
  const fetchImpl = fakeUpstash();
  const mk = () => createRedisLimiter(createRedis({ url: 'u', token: 't' }, fetchImpl), { name: 'x', limit: 2, windowMs: 60_000, fallback: () => 'local' });
  const l1 = mk(); const l2 = mk();
  assert.equal(await l1('ip'), true); assert.equal(await l2('ip'), true); assert.equal(await l1('ip'), false);
  const broken = createRedisLimiter(createRedis({ url: 'u', token: 't' }, async () => ({ ok: false, status: 500 })), { name: 'x', limit: 1, windowMs: 1000, fallback: () => 'local' });
  assert.equal(await broken('ip'), 'local');
});

test('Redis breaker fails fast after an outage and recovers after the cooldown', async () => {
  let t = 1_000_000;
  let calls = 0;
  let up = false;
  const fetchImpl = async () => {
    calls++;
    if (!up) throw new Error('ECONNRESET');
    return { ok: true, status: 200, json: async () => [{ result: 1 }, { result: 1 }] };
  };
  const redis = createRedis({ url: 'u', token: 't' }, fetchImpl, { now: () => t, cooldownMs: 30_000 });
  const allow = createRedisLimiter(redis, { name: 'x', limit: 5, windowMs: 60_000, fallback: () => 'local' });
  assert.equal(await allow('ip'), 'local');
  assert.equal(redis.healthy(), false);
  assert.equal(await allow('ip'), 'local');
  assert.equal(calls, 1, 'second request skips Redis during the cooldown');
  up = true;
  t += 30_000;
  assert.equal(redis.healthy(), true);
  assert.equal(await allow('ip'), true);
  assert.equal(calls, 2);
});
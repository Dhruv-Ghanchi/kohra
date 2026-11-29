import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRedis, createRedisCommunityFeed, createRedisLimiter, redisConfig } from '../server/redis.js';

// Tiny in-process stand-in for the Upstash REST pipeline (only the commands Kohra uses).
function fakeUpstash() {
  const kv = new Map(); const z = new Map(); const sets = new Map();
  const commands = {
    SET: (k, v) => { kv.set(k, v); return 'OK'; },
    GET: (k) => kv.get(k) ?? null,
    MGET: (...keys) => keys.map((k) => kv.get(k) ?? null),
    INCR: (k) => { const n = Number(kv.get(k) ?? 0) + 1; kv.set(k, String(n)); return n; },
    PEXPIRE: () => 1,
    ZADD: (k, score, id) => { const m = z.get(k) ?? new Map(); m.set(id, Number(score)); z.set(k, m); return 1; },
    ZREMRANGEBYSCORE: (k, _min, max) => { const m = z.get(k); if (m) for (const [id, s] of m) if (s <= Number(max)) m.delete(id); return 0; },
    ZRANGE: (k, _start, min) => [...(z.get(k) ?? new Map())].filter(([, s]) => s >= Number(min)).sort((x, y) => y[1] - x[1]).map(([id]) => id),
    SADD: (k, v) => { const s = sets.get(k) ?? new Set(); const had = s.has(v); s.add(v); sets.set(k, s); return had ? 0 : 1; },
    SCARD: (k) => sets.get(k)?.size ?? 0,
  };
  const run = ([cmd, ...a]) => {
    if (!Object.hasOwn(commands, cmd)) throw new Error(`unsupported ${cmd}`);
    return commands[cmd](...a);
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
test('Redis limiter windows follow the injected clock, so a new window starts a fresh count', async () => {
  let t = 120_000;
  const allow = createRedisLimiter(createRedis({ url: 'u', token: 't' }, fakeUpstash()), { name: 'x', limit: 1, windowMs: 60_000, fallback: () => 'local', now: () => t });
  assert.equal(await allow('ip'), true);
  assert.equal(await allow('ip'), false);
  t += 60_000;
  assert.equal(await allow('ip'), true, 'next window');
});

test('stored report tags are keyed per deployment and cannot be matched by hashing a guessed IP', async () => {
  const fetchImpl = fakeUpstash();
  const sadd = [];
  const spy = async (url, init) => {
    for (const [cmd, , member] of JSON.parse(init.body)) if (cmd === 'SADD') sadd.push(member);
    return fetchImpl(url, init);
  };
  const feed = createRedisCommunityFeed(createRedis({ url: 'u', token: 'deploy-a' }, spy));
  const other = createRedisCommunityFeed(createRedis({ url: 'u', token: 'deploy-b' }, spy));
  const item = await feed.add({ city: 'Delhi', condition: 'haze', consent: true });
  await feed.report(item.id, '203.0.113.7');
  await other.report(item.id, '203.0.113.7');
  const { createHash } = await import('node:crypto');
  const naive = createHash('sha256').update(`${item.id}:203.0.113.7`).digest('base64url').slice(0, 16);
  assert.equal(sadd.length, 2);
  assert.ok(!sadd.includes(naive), 'not an unkeyed hash of id:ip');
  assert.ok(sadd.every((tag) => !tag.includes('203.0.113.7')));
  assert.notEqual(sadd[0], sadd[1], 'a different deployment secret gives a different tag');
});

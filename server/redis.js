// Shared state for multi-instance deployments (Vercel functions): a dependency-free Upstash Redis
// REST client, a Redis-backed community feed, and distributed fixed-window rate limits.
// Enabled when UPSTASH_REDIS_REST_URL/TOKEN (or Vercel's KV_REST_API_URL/TOKEN) are set; otherwise
// the app keeps its in-memory, per-process implementations.
import { randomUUID, createHash } from 'node:crypto';
import { HttpError } from './validate.js';
import { CheckinInput, CityName, CONDITIONS, cityKey, TTL_MS } from './community.js';

export function redisConfig(env = process.env) {
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

/** Minimal Upstash REST client: `pipeline([[cmd, ...args], ...])` returns each command's result. */
// After a transport failure, skip Redis for `cooldownMs` so requests fail fast instead of each
// waiting for the 3 s timeout. Command-level errors (bad args) do not trip the breaker.
export function createRedis({ url, token }, fetchImpl = fetch, { prefix = 'kohra:', now = Date.now, cooldownMs = 30_000 } = {}) {
  let downUntil = 0;
  async function pipeline(commands) {
    if (now() < downUntil) throw new Error('Redis unavailable (cooling down)');
    let res;
    try {
      res = await fetchImpl(`${url}/pipeline`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(commands),
        signal: AbortSignal.timeout(3000),
      });
    } catch (err) {
      downUntil = now() + cooldownMs;
      throw err;
    }
    if (!res.ok) {
      if (res.status >= 500 || res.status === 401 || res.status === 403) downUntil = now() + cooldownMs;
      throw new Error(`Redis HTTP ${res.status}`);
    }
    const out = await res.json();
    return out.map((r) => {
      if (r.error) throw new Error(`Redis: ${r.error}`);
      return r.result;
    });
  }
  return { pipeline, key: (k) => `${prefix}${k}`, healthy: () => now() >= downUntil };
}

/**
 * Distributed limiter. If Redis is unreachable it falls back to `fallback`, a per-process limiter
 * that app.js makes stricter than the shared limit so several instances together stay near the
 * intended rate (fail-soft and tighter, never fail-open).
 */
export function createRedisLimiter(redis, { name, limit, windowMs, fallback }) {
  return async function allow(key) {
    const k = redis.key(`rl:${name}:${String(key ?? 'unknown')}:${Math.floor(Date.now() / windowMs)}`);
    try {
      const [count] = await redis.pipeline([['INCR', k], ['PEXPIRE', k, String(windowMs)]]);
      return Number(count) <= limit;
    } catch (err) {
      console.error('[redis] limiter fallback:', err.message);
      return fallback(key);
    }
  };
}

const view = (item) => ({ id: item.id, city: item.city, condition: item.condition, createdAt: new Date(item.createdAtMs).toISOString(), expiresAt: new Date(item.expiresAtMs).toISOString() });

/** Same contract as createCommunityFeed, but async and shared across instances. */
export function createRedisCommunityFeed(redis, { now = Date.now, ttlMs = TTL_MS, hideAfterReports = 3, perCityLimit = 50 } = {}) {
  const itemKey = (id) => redis.key(`ci:${id}`);
  const cityIdx = (key) => redis.key(`city:${key}`);
  const repKey = (id) => redis.key(`rep:${id}`);
  const unavailable = (err) => {
    console.error('[redis] community:', err.message);
    return new HttpError(503, 'The city feed is temporarily unavailable. Try again shortly.');
  };

  async function add(body) {
    const parsed = CheckinInput.safeParse(body);
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid check-in.');
    const t = now();
    const item = { id: randomUUID(), city: parsed.data.city, key: cityKey(parsed.data.city), condition: parsed.data.condition, createdAtMs: t, expiresAtMs: t + ttlMs, hidden: false };
    try {
      await redis.pipeline([
        ['SET', itemKey(item.id), JSON.stringify(item), 'PX', String(ttlMs)],
        ['ZADD', cityIdx(item.key), String(t), item.id],
        ['ZREMRANGEBYSCORE', cityIdx(item.key), '-inf', String(t - ttlMs)],
        ['PEXPIRE', cityIdx(item.key), String(ttlMs)],
      ]);
    } catch (err) { throw unavailable(err); }
    return view(item);
  }

  async function list(city) {
    const parsed = CityName.safeParse(city ?? '');
    if (!parsed.success) throw new HttpError(400, 'Give a city name (letters only).');
    const t = now();
    let items = [];
    try {
      const [ids] = await redis.pipeline([['ZRANGE', cityIdx(cityKey(parsed.data)), '+inf', String(t - ttlMs), 'BYSCORE', 'REV', 'LIMIT', '0', String(perCityLimit * 2)]]);
      if (ids?.length) {
        const [raw] = await redis.pipeline([['MGET', ...ids.map(itemKey)]]);
        items = raw.filter(Boolean).map((s) => JSON.parse(s)).filter((i) => !i.hidden && i.expiresAtMs > t);
      }
    } catch (err) { throw unavailable(err); }
    items = items.sort((a, b) => b.createdAtMs - a.createdAtMs).slice(0, perCityLimit).map(view);
    const counts = Object.fromEntries(CONDITIONS.map((c) => [c, items.filter((i) => i.condition === c).length]));
    return { city: parsed.data, items, counts, ttlHours: Math.round(ttlMs / 3600_000), kind: 'resident-reported', verified: false };
  }

  async function report(id, reporter) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, 'Unknown check-in.');
    let item;
    try {
      const [raw] = await redis.pipeline([['GET', itemKey(id)]]);
      item = raw ? JSON.parse(raw) : null;
    } catch (err) { throw unavailable(err); }
    if (!item || item.hidden || item.expiresAtMs <= now()) throw new HttpError(404, 'This check-in has expired or was already removed.');
    // Only a salted hash of the reporter is kept, and only until the item expires.
    const hash = createHash('sha256').update(`${id}:${reporter}`).digest('base64url').slice(0, 16);
    const remaining = String(Math.max(1, item.expiresAtMs - now()));
    try {
      const [, , size] = await redis.pipeline([['SADD', repKey(id), hash], ['PEXPIRE', repKey(id), remaining], ['SCARD', repKey(id)]]);
      if (Number(size) >= hideAfterReports) {
        item.hidden = true;
        await redis.pipeline([['SET', itemKey(id), JSON.stringify(item), 'KEEPTTL']]);
      }
    } catch (err) { throw unavailable(err); }
    return { ok: true, hidden: item.hidden };
  }

  return { add, list, report, sweep() {} };
}

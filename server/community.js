// Opt-in, city-level community feed. Resident observations only — kept apart from sensor data.
//
// Data minimisation by design: a check-in is { city, condition } plus server timestamps. There is
// no free-text field (so no health details or names), city names may not contain digits (so no
// coordinates, pincodes or phone numbers), and the submitter IP is never stored with the item.
// Items expire after 24 h and are hidden once enough distinct clients report them.
//
// This file holds the validation and view helpers both feeds share, plus the in-memory feed used
// for single-process runs. Multi-instance deployments use the Redis feed in redis.js, which has the
// same { add, list, report, sweep } contract.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from './errors.js';

export const CONDITIONS = /** @type {const} */ (['clear', 'haze', 'smoke', 'dust']);
export const TTL_MS = 24 * 3600_000;

export const CityName = z.string()
  .transform((s) => s.normalize('NFC').replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(2).max(60).regex(/^[\p{L}\p{M}][\p{L}\p{M} .,'’()-]*$/u, 'City names may contain letters, spaces and basic punctuation only.'));

export const CheckinInput = z.object({
  city: CityName,
  condition: z.enum(CONDITIONS),
  consent: z.literal(true, { error: 'Confirm that you agree to share this observation publicly.' }),
}).strict();

export const cityKey = (city) => city.toLocaleLowerCase('en').replace(/[^\p{L}\p{M}]+/gu, ' ').trim();

/** Validates a POSTed check-in or throws a 400 with the first schema message. */
export function parseCheckin(body) {
  const parsed = CheckinInput.safeParse(body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid check-in.');
  return parsed.data;
}

/** Validates a ?city= query or throws a 400. */
export function parseCity(city) {
  const parsed = CityName.safeParse(city ?? '');
  if (!parsed.success) throw new HttpError(400, 'Give a city name (letters only).');
  return parsed.data;
}

/** Rejects anything that is not a UUID before it reaches a store lookup. */
export function assertCheckinId(id) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, 'Unknown check-in.');
}

/** A new check-in record; `key` groups spelling variants of one city. */
export function newCheckin({ city, condition }, t, ttlMs) {
  return { id: randomUUID(), city, key: cityKey(city), condition, createdAtMs: t, expiresAtMs: t + ttlMs, hidden: false };
}

/** @returns {import('./types.js').CommunityCheckin} */
export const checkinView = (item) => ({
  id: item.id,
  city: item.city,
  condition: item.condition,
  createdAt: new Date(item.createdAtMs).toISOString(),
  expiresAt: new Date(item.expiresAtMs).toISOString(),
});

/** The public list response shared by both feeds. */
export function feedPage(city, items, ttlMs) {
  const counts = Object.fromEntries(CONDITIONS.map((c) => [c, items.filter((i) => i.condition === c).length]));
  return { city, items, counts, ttlHours: Math.round(ttlMs / 3600_000), kind: 'resident-reported', verified: false };
}

/**
 * De-duplication tag for one reporter on one check-in. It is an HMAC under a server-side secret:
 * a plain hash of `${id}:${ip}` could be reversed by trying all ~4 billion IPv4 addresses.
 */
export const reporterTag = (secret, id, reporter) => createHmac('sha256', secret).update(`${id}:${reporter}`).digest('base64url').slice(0, 16);

/** Bounded in-memory store; oldest entries are evicted first. */
export function createMemoryStore({ maxEntries = 2000 } = {}) {
  const items = new Map();
  return {
    add(item) {
      if (items.size >= maxEntries) items.delete(items.keys().next().value);
      items.set(item.id, item);
    },
    get: (id) => items.get(id),
    remove: (id) => items.delete(id),
    entries: () => items.values(),
    get size() { return items.size; },
  };
}

/**
 * @param {{ store?: ReturnType<typeof createMemoryStore>, now?: () => number, ttlMs?: number,
 *   hideAfterReports?: number, perCityLimit?: number, secret?: Buffer|string }} [options]
 */
export function createCommunityFeed({
  store = createMemoryStore(), now = Date.now, ttlMs = TTL_MS, hideAfterReports = 3, perCityLimit = 50, secret = randomBytes(32),
} = {}) {
  const live = (item, t) => item.expiresAtMs > t && !item.hidden;

  function sweep() {
    const t = now();
    for (const item of [...store.entries()]) if (item.expiresAtMs <= t) store.remove(item.id);
  }

  function add(body) {
    const input = parseCheckin(body);
    sweep();
    const item = { ...newCheckin(input, now(), ttlMs), reporters: new Set() };
    store.add(item);
    return checkinView(item);
  }

  function list(city) {
    const name = parseCity(city);
    const key = cityKey(name);
    const t = now();
    const items = [...store.entries()]
      .filter((item) => item.key === key && live(item, t))
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, perCityLimit)
      .map(checkinView);
    return feedPage(name, items, ttlMs);
  }

  /** Records one report per client; hides the item once `hideAfterReports` distinct clients reported it. */
  function report(id, reporter) {
    assertCheckinId(id);
    const item = store.get(id);
    if (!item || !live(item, now())) throw new HttpError(404, 'This check-in has expired or was already removed.');
    // Only a keyed tag of the reporter is kept, and only for de-duplication until expiry.
    item.reporters.add(reporterTag(secret, id, reporter));
    if (item.reporters.size >= hideAfterReports) item.hidden = true;
    return { ok: true, hidden: item.hidden };
  }

  return { add, list, report, sweep };
}

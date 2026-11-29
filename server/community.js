// Opt-in, city-level community feed. Resident observations only — kept apart from sensor data.
//
// Data minimisation by design: a check-in is { city, condition } plus server timestamps. There is
// no free-text field (so no health details or names), city names may not contain digits (so no
// coordinates, pincodes or phone numbers), and the submitter IP is never stored with the item.
// Items expire after 24 h and are hidden once enough distinct clients report them.
//
// The default store is in-memory and per-process. On a multi-instance deployment each instance
// has its own feed; run with max-instances=1 or replace `createMemoryStore` with a shared store
// (Firestore/Redis) that implements the same { add, list, get, remove, size, entries } surface.
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from './validate.js';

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
 *   hideAfterReports?: number, perCityLimit?: number }} [options]
 */
export function createCommunityFeed({ store = createMemoryStore(), now = Date.now, ttlMs = TTL_MS, hideAfterReports = 3, perCityLimit = 50 } = {}) {
  const live = (item, t) => item.expiresAtMs > t && !item.hidden;

  function sweep() {
    const t = now();
    for (const item of [...store.entries()]) if (item.expiresAtMs <= t) store.remove(item.id);
  }

  /** @returns {import('./types.js').CommunityCheckin} */
  const view = (item) => ({ id: item.id, city: item.city, condition: item.condition, createdAt: new Date(item.createdAtMs).toISOString(), expiresAt: new Date(item.expiresAtMs).toISOString() });

  function add(body) {
    const parsed = CheckinInput.safeParse(body);
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid check-in.');
    sweep();
    const t = now();
    const item = {
      id: randomUUID(),
      city: parsed.data.city,
      key: cityKey(parsed.data.city),
      condition: parsed.data.condition,
      createdAtMs: t,
      expiresAtMs: t + ttlMs,
      reporters: new Set(),
      hidden: false,
    };
    store.add(item);
    return view(item);
  }

  function list(city) {
    const parsed = CityName.safeParse(city ?? '');
    if (!parsed.success) throw new HttpError(400, 'Give a city name (letters only).');
    const key = cityKey(parsed.data);
    const t = now();
    const items = [...store.entries()]
      .filter((item) => item.key === key && live(item, t))
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, perCityLimit)
      .map(view);
    const counts = Object.fromEntries(CONDITIONS.map((c) => [c, items.filter((i) => i.condition === c).length]));
    return { city: parsed.data, items, counts, ttlHours: Math.round(ttlMs / 3600_000), kind: 'resident-reported', verified: false };
  }

  /** Records one report per client; hides the item once `hideAfterReports` distinct clients reported it. */
  function report(id, reporter) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, 'Unknown check-in.');
    const item = store.get(id);
    if (!item || !live(item, now())) throw new HttpError(404, 'This check-in has expired or was already removed.');
    // Only a salted hash of the reporter is kept, and only for de-duplication until expiry.
    item.reporters.add(createHash('sha256').update(`${id}:${reporter}`).digest('base64url').slice(0, 16));
    if (item.reporters.size >= hideAfterReports) item.hidden = true;
    return { ok: true, hidden: item.hidden };
  }

  return { add, list, report, sweep };
}

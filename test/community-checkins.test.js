import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECKIN_STORAGE_KEY, CHECKIN_TTL_MS, checkinFromHash, checkinShareUrl,
  clearCheckins, createCheckin, decodeCheckin, encodeCheckin, readCheckins, saveCheckin, validateCheckin,
} from '../public/js/community.js';

const now = Date.now();

test('check-in links round-trip city-level observations without coordinates', () => {
  const report = createCheckin({ place: 'Kraków', condition: 'haze', now });
  const encoded = encodeCheckin(report);
  const link = checkinShareUrl(report, 'https://kohra.example', '/');
  const decoded = checkinFromHash(new URL(link).hash, now);

  assert.deepEqual(decoded, report);
  assert.equal(link.includes('lat='), false);
  assert.equal(link.includes('lon='), false);
  assert.deepEqual(Object.keys(decodeCheckin(encoded, now)).sort(), ['condition', 'id', 'observedAt', 'place', 'version']);
});

test('rejects stale, future, malformed, oversized, and unsupported observations', () => {
  const report = createCheckin({ place: 'Delhi', condition: 'smoke', now });
  assert.throws(() => decodeCheckin(encodeCheckin(report), now + CHECKIN_TTL_MS + 1), /older than 24 hours/);
  assert.throws(() => decodeCheckin(encodeCheckin(report), now - 6 * 60 * 1000), /invalid observation time/);
  assert.throws(() => decodeCheckin('x'.repeat(2049), now), /invalid or too large/);
  assert.throws(() => validateCheckin({ ...report, observedAt: 123 }, now), /invalid observation time/);
  assert.throws(() => createCheckin({ place: 'Delhi', condition: 'AQI is 500', now }), /listed air observations/);
  assert.throws(() => checkinFromHash('#community-checkin=not*base64', now), /invalid or too large/);
});

test('local check-ins are deduplicated, sorted, bounded, and only the latest day is retained', () => {
  const memory = new Map();
  const storage = {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, value),
  };
  const first = createCheckin({ place: 'Delhi', condition: 'haze', now });
  const second = createCheckin({ place: 'Delhi', condition: 'dust', now: now + 1000 });

  saveCheckin(first, 'created', storage, now + 1000);
  let items = saveCheckin(second, 'imported', storage, now + 1000);
  items = saveCheckin(second, 'imported', storage, now + 1000);

  assert.equal(memory.has(CHECKIN_STORAGE_KEY), true);
  assert.equal(items.length, 2);
  assert.deepEqual(readCheckins(storage, now + 1000).items.map((item) => item.report.id), [second.id, first.id]);
  storage.removeItem = (key) => memory.delete(key);
  clearCheckins(storage);
  assert.equal(memory.has(CHECKIN_STORAGE_KEY), false);
});

test('invalid saved records are reported as discarded instead of trusted', () => {
  const memory = new Map([[CHECKIN_STORAGE_KEY, JSON.stringify([{ report: { version: 1, id: 'bad' }, source: 'created' }])]]);
  const storage = { getItem: (key) => memory.get(key), setItem: (key, value) => memory.set(key, value) };
  assert.deepEqual(readCheckins(storage, now), { items: [], discarded: 1 });
});

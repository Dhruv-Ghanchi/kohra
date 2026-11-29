export const CHECKIN_STORAGE_KEY = 'kohra:community-checkins:v1';
export const CHECKIN_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CHECKINS = 30;
const MAX_PAYLOAD_LENGTH = 2048;
const MAX_STORAGE_LENGTH = 24 * 1024;
const CONDITIONS = new Set(['clear', 'haze', 'smoke', 'dust']);
const SOURCES = new Set(['created', 'imported']);

function makeId(now) {
  const random = globalThis.crypto?.randomUUID?.().replace(/-/g, '')
    ?? Math.random().toString(36).slice(2);
  return `${now.toString(36)}-${random}`;
}

function cleanPlace(value) {
  if (typeof value !== 'string') throw new Error('Choose a city before creating a check-in.');
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const place = value.normalize('NFC').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  if (place.length < 2 || place.length > 60) throw new Error('The city name must be between 2 and 60 characters.');
  return place;
}

export function validateCheckin(value, now = Date.now()) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1) {
    throw new Error('This check-in link has an unsupported format.');
  }
  if (typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(value.id)) {
    throw new Error('This check-in link has an invalid ID.');
  }
  if (!CONDITIONS.has(value.condition)) throw new Error('Choose one of the listed air observations.');

  const place = cleanPlace(value.place);
  const time = typeof value.observedAt === 'string' ? Date.parse(value.observedAt) : NaN;
  if (!Number.isFinite(time) || time > now + 5 * 60 * 1000 || now - time > CHECKIN_TTL_MS) {
    throw new Error('This check-in is older than 24 hours or has an invalid observation time.');
  }

  return {
    version: 1,
    id: value.id,
    place,
    condition: value.condition,
    observedAt: new Date(time).toISOString(),
  };
}

export function createCheckin({ place, condition, now = Date.now() }) {
  return validateCheckin({
    version: 1,
    id: makeId(now),
    place,
    condition,
    observedAt: new Date(now).toISOString(),
  }, now);
}

export function encodeCheckin(value) {
  const report = validateCheckin(value);
  const bytes = new TextEncoder().encode(JSON.stringify(report));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeCheckin(encoded, now = Date.now()) {
  if (typeof encoded !== 'string' || encoded.length > MAX_PAYLOAD_LENGTH || !/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new Error('This check-in link is invalid or too large.');
  }
  let value;
  try {
    const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('This check-in link has invalid or too large encoded data.');
  }
  return validateCheckin(value, now);
}

export function checkinFromHash(hash, now = Date.now()) {
  const prefix = '#community-checkin=';
  if (!hash.startsWith(prefix)) return null;
  return decodeCheckin(hash.slice(prefix.length), now);
}

export function checkinShareUrl(report, origin, pathname) {
  const url = new URL(pathname || '/', origin);
  url.search = '';
  url.hash = `community-checkin=${encodeCheckin(report)}`;
  return url.href;
}

export function readCheckins(storage, now = Date.now()) {
  const raw = storage.getItem(CHECKIN_STORAGE_KEY);
  if (raw == null) return { items: [], discarded: 0 };
  if (raw.length > MAX_STORAGE_LENGTH) throw new Error("Saved check-in data is too large to read. Clear this browser's Kohra check-in data and try again.");
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    throw new Error("Saved check-ins could not be read. Clear this browser's Kohra check-in data and try again.");
  }
  if (!Array.isArray(saved)) throw new Error('Saved check-ins have an invalid format.');

  const items = [];
  let discarded = 0;
  for (const entry of saved) {
    try {
      const report = validateCheckin(entry?.report, now);
      const source = SOURCES.has(entry.source) ? entry.source : 'imported';
      if (!items.some((item) => item.report.id === report.id)) items.push({ report, source });
    } catch {
      discarded += 1;
    }
  }
  items.sort((a, b) => Date.parse(b.report.observedAt) - Date.parse(a.report.observedAt));
  return { items: items.slice(0, MAX_CHECKINS), discarded };
}

export function saveCheckin(value, source, storage, now = Date.now()) {
  if (!SOURCES.has(source)) throw new Error('The check-in source is invalid.');
  const report = validateCheckin(value, now);
  const current = readCheckins(storage, now);
  const items = [{ report, source }, ...current.items.filter((item) => item.report.id !== report.id)]
    .sort((a, b) => Date.parse(b.report.observedAt) - Date.parse(a.report.observedAt))
    .slice(0, MAX_CHECKINS);
  storage.setItem(CHECKIN_STORAGE_KEY, JSON.stringify(items));
  return items;
}

export function clearCheckins(storage) {
  storage.removeItem(CHECKIN_STORAGE_KEY);
}

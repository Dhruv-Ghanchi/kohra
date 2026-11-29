// Input validation. Anything that reaches the engine or the model passes here.
import { MODES, SOURCES } from '../public/js/engine.js';
import { HttpError } from './errors.js';

export { HttpError } from './errors.js';

const num = (v, min, max) => {
  if (v == null || (typeof v === 'string' && !v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

export function coords(lat, lon) {
  const la = num(lat, -90, 90);
  const lo = num(lon, -180, 180);
  if (la == null || lo == null) throw new HttpError(400, 'Latitude/longitude are missing or out of range.');
  return { lat: Math.round(la * 1e4) / 1e4, lon: Math.round(lo * 1e4) / 1e4 };
}

/** Strips control characters and angle brackets, trims, caps length. */
export function cleanText(s, max) {
  if (typeof s !== 'string') return '';
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  return s.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function lang(v) {
  return v === 'hi' ? 'hi' : 'en';
}

const HEATING = ['none', 'electric', 'gas', 'coal', 'wood'];

/** Whitelists profile fields; unknown keys are dropped. */
export function profile(p = {}) {
  if (typeof p !== 'object' || p === null) p = {};
  const hour = num(p.usualHour, 0, 23);
  return {
    kids: p.kids === true,
    elderly: p.elderly === true,
    respiratory: p.respiratory === true,
    commute: Object.hasOwn(MODES, p.commute) ? p.commute : 'metro',
    commuteKm: num(p.commuteKm, 0, 100) ?? 0,
    heating: HEATING.includes(p.heating) ? p.heating : 'none',
    activityHours: num(p.activityHours, 1, 3) ?? 1,
    usualHour: hour == null ? null : Math.round(hour),
    volume: num(p.volume, 10, 200) ?? 35,
    cadr: num(p.cadr, 0, 1500) ?? 0,
    sources: Array.isArray(p.sources) ? p.sources.filter((s) => Object.hasOwn(SOURCES, s)).slice(0, 5) : [],
  };
}

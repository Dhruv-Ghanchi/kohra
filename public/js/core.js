// Shared browser helpers and state for Kohra's vanilla ES-module frontend (no build step).

export const $ = (s) => document.querySelector(s);
export const WHO_24H = 15;
export const STORE = 'kohra:v1';
export const state = {
  loc: null,
  cond: null,
  analysis: null,
  chartHours: 24,
  chartMetric: 'pm25',
  selectedIdx: 0,
  commKind: 'rwa',
  lang: 'en',
  aiAvailable: null,
  aiProvider: 'gemini',
  aiMessage: '',
};

export const aiLabel = (provider = state.aiProvider) => (provider === 'groq' ? 'Groq' : 'Gemini');
export const hhmm = (ts) => ts.slice(11, 16);
export const fmt = (n, d = 0) => (n == null ? '–' : Number(n).toFixed(d));
export const status = (msg) => { $('#status').textContent = msg; };
export const pmBand = (pm) => (pm <= 9 ? 'good' : pm <= 35.4 ? 'moderate' : pm <= 55.4 ? 'usg' : pm <= 125.4 ? 'unhealthy' : pm <= 225.4 ? 'very' : 'hazardous');

/** Safe element builder: text only ever goes through textContent. */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}


export async function api(path, body, signal) {
  let res;
  try {
    res = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal } : { signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error('Could not reach Kohra. Check your internet connection and try again.');
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

export const store = {
  get() { try { return JSON.parse(localStorage.getItem(STORE)) ?? {}; } catch { return {}; } },
  set(v) { try { localStorage.setItem(STORE, JSON.stringify({ ...store.get(), ...v })); } catch { /* storage off */ } },
};

/** Reads the household + indoor forms into the profile shape the server whitelists. */
export function readProfile() {
  const f = new FormData($('#profile'));
  const indoor = new FormData($('#indoor'));
  const hour = f.get('usualHour');
  return {
    kids: f.has('kids'), elderly: f.has('elderly'), respiratory: f.has('respiratory'),
    commute: f.get('commute'), commuteKm: Number(f.get('commuteKm')) || null,
    usualHour: hour === '' ? null : Number(hour), activityHours: Number(f.get('activityHours')),
    heating: f.get('heating'),
    volume: Number(indoor.get('volume')) || 35,
    cadr: Number(indoor.get('cadr')) || 0,
    sources: indoor.getAll('src'),
  };
}

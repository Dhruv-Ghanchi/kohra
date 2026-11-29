// Compares Kohra's modelled PM2.5 (Open-Meteo / CAMS, current hour) with fresh OpenAQ ground
// monitors near each city. Prints one JSON line per city per run plus a summary; append the output
// to a file over several days to build an evidence base (see docs/COMMUNITY_PILOT.md).
//
//   OPENAQ_API_KEY=... node test/validate-estimates.mjs >> validation.jsonl
//   node test/validate-estimates.mjs --summarize validation.jsonl
//
// Uses live public APIs. It reports what it measured and makes no accuracy claim by itself.
import { readFileSync } from 'node:fs';
import { nowIndex } from '../public/js/engine.js';
import { createDataSource } from '../server/data.js';

const CITIES = [
  ['Delhi', 28.6139, 77.209], ['Mumbai', 19.076, 72.8777], ['Kolkata', 22.5726, 88.3639],
  ['Lucknow', 26.8467, 80.9462], ['Patna', 25.5941, 85.1376], ['Bengaluru', 12.9716, 77.5946],
  ['Lahore', 31.5204, 74.3587], ['Dhaka', 23.8103, 90.4125], ['Kathmandu', 27.7172, 85.324],
];

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function summarize(rows) {
  const ok = rows.filter((r) => r.model != null && r.ground != null);
  if (!ok.length) return { pairs: 0 };
  const err = ok.map((r) => r.model - r.ground);
  const within = (pct) => ok.filter((r) => Math.abs(r.model - r.ground) <= (pct / 100) * r.ground).length / ok.length;
  const band = (pm) => (pm <= 35.4 ? 0 : pm <= 55.4 ? 1 : 2); // the precaution thresholds Kohra uses
  return {
    pairs: ok.length,
    cities: new Set(ok.map((r) => r.city)).size,
    meanBias: +(err.reduce((a, b) => a + b, 0) / ok.length).toFixed(1),
    mae: +(err.reduce((a, b) => a + Math.abs(b), 0) / ok.length).toFixed(1),
    within25pct: +within(25).toFixed(2),
    within50pct: +within(50).toFixed(2),
    sameBand: +(ok.filter((r) => band(r.model) === band(r.ground)).length / ok.length).toFixed(2),
  };
}

if (process.argv[2] === '--summarize') {
  const rows = readFileSync(process.argv[3], 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.city);
  console.log(JSON.stringify(summarize(rows), null, 2));
  process.exit(0);
}

if (!process.env.OPENAQ_API_KEY) {
  console.error('Set OPENAQ_API_KEY: ground-monitor comparison needs OpenAQ v3.');
  process.exit(2);
}

const data = createDataSource(fetch, { openaqKey: process.env.OPENAQ_API_KEY, stationTimeoutMs: 8000 });
const rows = [];
// Each city costs ~7 OpenAQ calls; OpenAQ's free tier allows 60/min, so space cities out to avoid 429s.
const PAUSE_MS = Number(process.env.VALIDATE_PAUSE_MS ?? 8000);
for (const [i, [city, lat, lon]] of CITIES.entries()) {
  if (i) await new Promise((r) => setTimeout(r, PAUSE_MS));
  const at = new Date().toISOString();
  try {
    const c = await data.conditions(lat, lon, city);
    const idx = nowIndex(c.hours.map((h) => h.t), c.offsetSec);
    const fresh = c.stations.items.map((s) => s.pm25).filter((v) => Number.isFinite(v));
    const row = {
      at, city, model: idx >= 0 ? c.hours[idx].pm25 : null,
      ground: fresh.length ? +median(fresh).toFixed(1) : null,
      monitors: fresh.length, coverage: c.stations.coverage,
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  } catch (err) {
    console.log(JSON.stringify({ at, city, error: err.message }));
  }
}
console.error(`summary (this run only): ${JSON.stringify(summarize(rows))}`);

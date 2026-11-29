import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as e from '../public/js/engine.js';
import { normalize } from '../server/data.js';
import { upstream } from './helpers.js';

test('band maps US AQI to the right category', () => {
  assert.equal(e.band(0).key, 'good');
  assert.equal(e.band(101).key, 'usg');
  assert.equal(e.band(301).key, 'hazardous');
});

test('cigarette equivalence uses 22 µg/m³ per cigarette', () => {
  assert.equal(e.cigarettes(22), 1);
  assert.equal(e.cigarettes(185), 8.4);
});

test('dose scales with breathing rate', () => {
  assert.equal(e.dose(100, 1, 'rest'), 40);
  assert.ok(e.dose(100, 1, 'vigorous') > e.dose(100, 1, 'light'));
});

test('nowIndex finds the local hour using the UTC offset', () => {
  const times = ['2026-11-29T10:00', '2026-11-29T11:00'];
  const now = Date.UTC(2026, 10, 29, 5, 40); // 05:40 UTC = 11:10 IST
  assert.equal(e.nowIndex(times, 19800, now), 1);
  assert.equal(e.nowIndex(times, 0, now), -1);
});

test('windows picks the cleanest and dirtiest contiguous stretch', () => {
  const hours = [50, 40, 10, 12, 90, 80].map((pm25, i) => ({ t: `2026-11-29T${String(i).padStart(2, '0')}:00`, pm25 }));
  const w = e.windows(hours, { from: 0, to: 6, len: 2 });
  assert.equal(w.best.start, 2);
  assert.equal(w.best.avg, 11);
  assert.equal(w.worst.start, 4);
  assert.equal(e.windows(hours, { from: 0, to: 6, len: 2, allow: () => false }), null);
});

test('lidRanges groups calm, shallow-mixing hours', () => {
  const hours = [
    { blh: 100, wind: 1 }, { blh: 200, wind: 1.5 }, { blh: 900, wind: 3 }, { blh: 300, wind: 0.5 },
  ];
  assert.deepEqual(e.lidRanges(hours, 0, 4).map((r) => [r.start, r.end]), [[0, 2], [3, 4]]);
});

test('indoor model: purifier and closed windows lower PM, sources raise it', () => {
  const open = e.indoorPM({ outdoor: 200, ach: 4 });
  const shut = e.indoorPM({ outdoor: 200, ach: 0.7 });
  const purifier = e.indoorPM({ outdoor: 200, ach: 0.7, cadr: 300 });
  const coal = e.indoorPM({ outdoor: 200, ach: 0.7, sourceMgph: 60 });
  assert.ok(open > shut && shut > purifier);
  assert.ok(coal > shut);
  assert.ok(open < 200, 'indoor never exceeds outdoor without indoor sources');
});

test('commute swap from car to metro saves CO2 and PM', () => {
  const s = e.commuteSwap({ km: 10, from: 'car', to: 'metro', ambientPm: 150 });
  assert.equal(s.co2SavedKg, 59.4); // (150-15) g × 10 km × 44 trips
  assert.ok(s.pmSavedG > 0);
  assert.ok(s.doseChangePct < 0);
});

test('analyze builds a grounded, prioritised plan', () => {
  const { aq, wx } = upstream();
  const cond = normalize(aq, wx, 'Delhi');
  cond.nowIdx = 30; // 06:00 local on day two
  const a = e.analyze(cond, { kids: true, heating: 'coal', commute: 'car', commuteKm: 8, usualHour: 7 });
  assert.equal(a.place, 'Delhi');
  assert.ok(a.outdoor.best.avg <= a.outdoor.worst.avg);
  assert.ok(a.lids.length >= 1, 'early-morning inversion is detected');
  assert.equal(a.walkSaving.against, 'usual');
  const texts = a.actions.map((x) => x.text).join(' ');
  assert.match(texts, /N95/);
  assert.match(texts, /heater/);
  assert.match(texts, /metro/);
  assert.ok(a.actions.every((x, i, arr) => i === 0 || arr[i - 1].priority <= x.priority));
});

test('an unhealthy best window is not presented as a good time to go out', () => {
  const { aq, wx } = upstream({ pm: () => 65 });
  const cond = normalize(aq, wx, 'Delhi');
  cond.nowIdx = 30;
  const a = e.analyze(cond, { kids: true });
  assert.equal(a.outdoorUnhealthy, true);
  assert.match(a.actions[0].text, /^Avoid outdoor exercise/);
  assert.ok(!a.actions.some((x) => x.text.startsWith('Do outdoor time')));
  const clean = normalize(...Object.values(upstream({ pm: () => 8 })), 'Clean');
  clean.nowIdx = 30;
  assert.ok(e.analyze(clean, {}).actions.some((x) => x.text.startsWith('Do outdoor time')));
});

test('transport factors are limited to South Asia', () => {
  assert.equal(e.factorsCover(28.6, 77.2), true); // Delhi
  assert.equal(e.factorsCover(31.5, 74.3), true); // Lahore
  assert.equal(e.factorsCover(50.06, 19.94), false); // Kraków
});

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

test('pmBand follows the EPA 2024 PM2.5 breakpoints, inclusive at each upper bound', () => {
  const cases = [[0, 'good'], [9, 'good'], [9.1, 'moderate'], [35.4, 'moderate'], [35.5, 'usg'], [55.4, 'usg'],
    [55.5, 'unhealthy'], [125.4, 'unhealthy'], [125.5, 'very'], [225.4, 'very'], [225.5, 'hazardous'], [900, 'hazardous']];
  for (const [pm, key] of cases) assert.equal(e.pmBand(pm), key, `${pm} µg/m³`);
  assert.equal(e.pmBand(e.MODERATE_UPPER_PM), 'moderate');
  assert.equal(e.pmBand(e.USG_UPPER_PM), 'usg');
});

test('smog lids only matter above WHO for sensitive households and above Moderate otherwise', () => {
  assert.equal(e.lidPmFloor(true), e.WHO_24H_PM25);
  assert.equal(e.lidPmFloor(false), e.MODERATE_UPPER_PM);
  assert.equal(e.isLid({ blh: e.LID_MAX_BLH_M - 1, wind: e.LID_MAX_WIND_MS - 0.1 }), true);
  assert.equal(e.isLid({ blh: e.LID_MAX_BLH_M, wind: 0 }), false);
  assert.equal(e.isLid({ blh: 100, wind: e.LID_MAX_WIND_MS }), false);
  assert.equal(e.isLid({ blh: null, wind: 0 }), false);
});

test('compass labels wrap degrees and reject missing directions', () => {
  assert.equal(e.compassLabel(0), 'N');
  assert.equal(e.compassLabel(360), 'N');
  assert.equal(e.compassLabel(-45), 'NW');
  assert.equal(e.compassLabel(null), '');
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
  cond.countryCode = 'IN';
  const a = e.analyze(cond, { kids: true, heating: 'coal', commute: 'car', commuteKm: 8, usualHour: 7 });
  assert.equal(a.place, 'Delhi');
  assert.ok(a.outdoor.best.avg <= a.outdoor.worst.avg);
  assert.ok(a.lids.length >= 1, 'early-morning inversion is detected');
  if (a.outdoorUnhealthy) assert.equal(a.walkSaving, null);
  else assert.equal(a.walkSaving.against, 'usual');
  const texts = a.actions.map((x) => x.text).join(' ');
  assert.match(texts, /N95/);
  assert.match(texts, /heater/);
  assert.match(texts, /metro/);
  assert.ok(a.actions.every((x, i, arr) => i === 0 || arr[i - 1].priority <= x.priority));
});

test('an unhealthy best window is not presented as a good or safe time to go out', () => {
  const { aq, wx } = upstream({ pm: () => 65 });
  const cond = normalize(aq, wx, 'Delhi');
  cond.nowIdx = 30;
  const a = e.analyze(cond, { kids: true });
  assert.equal(a.outdoorUnhealthy, true);
  assert.equal(a.walkSaving, null);
  assert.match(a.actions[0].text, /^Skip outdoor exercise/);
  assert.ok(!a.actions.some((x) => x.text.startsWith('Best time to go out')));
  const clean = normalize(...Object.values(upstream({ pm: () => 8 })), 'Clean');
  clean.nowIdx = 30;
  assert.ok(e.analyze(clean, {}).actions.some((x) => x.text.startsWith('Best time to go out')));
});

test('transport factors are limited to South Asia', () => {
  for (const country of ['AF', 'BD', 'BT', 'IN', 'LK', 'MV', 'NP', 'PK']) {
    assert.equal(e.factorsCover(country), true);
  }
  assert.equal(e.factorsCover('CN'), false);
  assert.equal(e.factorsCover('PL'), false);
  assert.equal(e.factorsCover(''), false);
  assert.equal(e.countryFromTimezone('Asia/Kolkata'), 'IN');
  assert.equal(e.countryFromTimezone('Europe/London'), '');
});

test('share text never calls an unhealthy outdoor window clean or safe', () => {
  const analysis = {
    nowT: '2026-11-29T08:00',
    outdoor: { best: { t: '2026-11-29T14:00' } },
    outdoorUnhealthy: true,
  };
  assert.equal(e.outdoorShareText(analysis), ' Least bad time to go out (still unhealthy): 14:00 today.');
  analysis.outdoorUnhealthy = false;
  assert.equal(e.outdoorShareText(analysis), ' Best time to go out: 14:00 today.');
  analysis.outdoor = null;
  assert.equal(e.outdoorShareText(analysis), '');
});

test('formatPm and formatWhoMultiple preserve precision for low nonzero readings', () => {
  assert.equal(e.formatPm(1.24), '1.2');
  assert.equal(e.formatPm(0.04), '<0.1');
  assert.equal(e.formatPm(0), '0');
  assert.equal(e.formatPm(42.6), '43');
  assert.equal(e.formatWhoMultiple(1.2), '<0.1');
  assert.equal(e.formatWhoMultiple(15), '1.0');
  assert.equal(e.formatWhoMultiple(0), '0.0');
});

test('clean-air inversions do not trigger stay-in smog alerts, and tomorrow window is computed', () => {
  const { aq, wx } = upstream({ pm: () => 8 });
  const cond = normalize(aq, wx, 'London');
  cond.nowIdx = 30;
  cond.countryCode = 'GB';
  const a = e.analyze(cond, { volume: 60 });
  assert.equal(a.lids.length, 0);
  assert.ok(!a.actions.some((x) => x.text.startsWith('Stay in from')));
  assert.ok(a.tomorrowOutdoor && a.tomorrowOutdoor.best.avg <= 8);
});

test('coal heater plan matches selected room volume and transport copy notes approximations', () => {
  const { aq, wx } = upstream();
  const cond = normalize(aq, wx, 'Delhi');
  cond.nowIdx = 30;
  cond.countryCode = 'IN';
  const a = e.analyze(cond, { heating: 'coal', volume: 60, commute: 'car', commuteKm: 8 });
  assert.match(a.actions.find((x) => x.cat === 'home').why, /60 m³/);
  assert.match(a.actions.find((x) => x.cat === 'travel').why, /typical Indian-city vehicles/i);
  assert.match(a.actions.find((x) => x.cat === 'travel').why, /per month/i);
});

test('indoorComponents separates outdoor infiltration from indoor smoke sources', () => {
  const c = e.indoorComponents({ outdoor: 100, volume: 35, ach: 0.7, cadr: 0, sourceMgph: 15 });
  assert.ok(c.fromOutdoor > 0 && c.fromIndoor > c.fromOutdoor);
  assert.equal(Math.round((c.fromOutdoor + c.fromIndoor) * 10) / 10, c.total);
});

test('communityPulse computes median and spread only with >=2 stations and preserves empty states', () => {
  const empty = e.communityPulse({ available: true, coverage: 'stale_only', staleCount: 3, items: [] }, 120);
  assert.equal(empty.count, 0);
  assert.equal(empty.medianPm25, null);
  assert.equal(empty.coverage, 'stale_only');

  const one = e.communityPulse({
    available: true,
    coverage: 'live',
    items: [{ name: 'A', pm25: 80, distanceKm: 2, updatedAt: '2026-11-29T12:00:00Z' }],
  }, 120);
  assert.equal(one.count, 1);
  assert.equal(one.medianPm25, null);
  assert.equal(one.camsDelta, 40);

  const many = e.communityPulse({
    available: true,
    coverage: 'live',
    items: [
      { name: 'A', pm25: 70, distanceKm: 1.5, updatedAt: '2026-11-29T12:00:00Z' },
      { name: 'B', pm25: 110, distanceKm: 3.1, updatedAt: '2026-11-29T12:00:00Z' },
      { name: 'C', pm25: 90, distanceKm: 4.0, updatedAt: '2026-11-29T12:00:00Z' },
    ],
  }, 120);
  assert.equal(many.medianPm25, 90);
  assert.equal(many.minPm25, 70);
  assert.equal(many.maxPm25, 110);
  assert.equal(many.camsDelta, 30);
});

test('communityAdvisory builds RWA/School notices and scaled household commute pledge', () => {
  const { aq, wx } = upstream();
  const cond = normalize(aq, wx, 'Delhi');
  cond.nowIdx = 30;
  cond.countryCode = 'IN';
  const a = e.analyze(cond, { commute: 'car', commuteKm: 8 });
  const school = e.communityAdvisory(a, { kind: 'school', households: 10, profile: { commute: 'car', commuteKm: 8 } });
  assert.match(school.title, /School air advisory/);
  assert.equal(school.pledge.households, 10);
  assert.ok(school.pledge.co2SavedKg > 100);
});

test('fresh ground monitors above the limit override a low regional model (Bengaluru case)', () => {
  const { aq, wx } = upstream({ pm: () => 30 });
  const cond = normalize(aq, wx, 'Bengaluru');
  cond.nowIdx = 30;
  const items = [85, 93.5, 102].map((pm25, i) => ({ name: `S${i}`, pm25, distanceKm: 2 + i, updatedAt: '2026-11-29T12:00:00Z' }));
  cond.stations = { available: true, coverage: 'live', items };
  const a = e.analyze(cond, {});
  assert.equal(a.outdoorUnhealthy, true);
  assert.equal(a.groundOverride.medianPm25, 93.5);
  assert.match(a.actions[0].why, /nearby air monitors read .* worse than the forecast/);

  cond.stations = { available: true, coverage: 'live', items: items.slice(0, 1) };
  const single = e.analyze(cond, {});
  assert.equal(single.groundOverride, null);
  assert.equal(single.outdoorUnhealthy, false);
});

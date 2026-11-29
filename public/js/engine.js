// Kohra decision engine. Pure functions only (no network, no DOM) so the
// browser and the server run the exact same logic and it is easy to test.

// Reference values shared with the server's grounding check (server/grounding.js),
// so a model answer is validated against exactly the numbers the engine used.
export const WHO_24H_PM25 = 15;
// US EPA 2024 24-hour PM2.5 AQI breakpoints:
// 0.0-9.0 Good (0-50), 9.1-35.4 Moderate (51-100; 35.5 starts USG), 35.5-55.4 USG (101-150; 55.5 starts Unhealthy).
// Used only as reference concentrations alongside hourly US AQI for 1-3h estimated windows.
export const MODERATE_UPPER_PM = 35.4;
export const USG_UPPER_PM = 55.4;
// Single-room model inputs (see indoorPM): air changes per hour with windows open or
// shut, particle deposition per hour, and the clean-air delivery rates (m³/h) assumed
// for a home-made box-fan filter and a typical purifier when the user gives none.
export const ACH_WINDOW_OPEN = 4;
export const ACH_WINDOW_SHUT = 0.7;
export const DEPOSITION_PER_HOUR = 0.2;
export const DIY_FILTER_CADR = 250;
export const TYPICAL_PURIFIER_CADR = 300;

export const BANDS = [
  { max: 50, key: 'good', label: 'Good' },
  { max: 100, key: 'moderate', label: 'Moderate' },
  { max: 150, key: 'usg', label: 'Unhealthy for sensitive groups' },
  { max: 200, key: 'unhealthy', label: 'Unhealthy' },
  { max: 300, key: 'very', label: 'Very unhealthy' },
  { max: Infinity, key: 'hazardous', label: 'Hazardous' },
];

/** US AQI -> band object. */
export const band = (aqi) => BANDS.find((b) => aqi <= b.max) ?? BANDS[0];

// EPA 2024 PM2.5 breakpoints (24 h, µg/m³): the upper bound of each band and its CSS colour key.
const PM_BREAKPOINTS = [[9, 'good'], [MODERATE_UPPER_PM, 'moderate'], [USG_UPPER_PM, 'usg'], [125.4, 'unhealthy'], [225.4, 'very']];
export const pmBand = (pm) => PM_BREAKPOINTS.find(([upper]) => pm <= upper)?.[1] ?? 'hazardous';

/** Formats PM2.5 with 1 decimal for small nonzero values so low readings stay accurate. */
export function formatPm(n) {
  if (n == null || !Number.isFinite(Number(n))) return '–';
  const v = Number(n);
  if (v === 0) return '0';
  if (v > 0 && v < 0.1) return '<0.1';
  if (v < 10) return v.toFixed(1);
  return String(Math.round(v));
}

/** Formats multiple of the WHO 24-hour PM2.5 guideline (15 µg/m³), avoiding 0.0 for nonzero readings. */
export function formatWhoMultiple(pm, limit = WHO_24H_PM25) {
  if (pm == null || !Number.isFinite(Number(pm))) return '–';
  const v = Number(pm);
  if (v <= 0) return '0.0';
  const ratio = v / limit;
  if (ratio < 0.1) return '<0.1';
  return ratio.toFixed(1);
}

const COMPASS_POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export function compassLabel(deg) {
  if (deg == null || !Number.isFinite(Number(deg))) return '';
  return COMPASS_POINTS[Math.round((((Number(deg) % 360) + 360) % 360) / 45) % 8];
}

// Berkeley Earth rule of thumb: 22 µg/m³ of PM2.5 breathed for 24 h ≈ 1 cigarette.
export const PM_PER_CIGARETTE = 22;
export const cigarettes = (pm24) => Math.round((pm24 / PM_PER_CIGARETTE) * 10) / 10;

// Adult inhalation rates in m³/h (rounded from US EPA Exposure Factors Handbook, ch. 6).
export const BREATHING = { rest: 0.4, light: 0.8, moderate: 1.6, vigorous: 3.0 };

/** Micrograms of PM2.5 inhaled. */
export const dose = (pm, hours, activity = 'rest') => pm * (BREATHING[activity] ?? BREATHING.rest) * hours;

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const round = (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d;
const hourOf = (t) => Number(t.slice(11, 13));
const nextHourIso = (t) => {
  const dt = new Date(`${t}:00Z`);
  dt.setUTCHours(dt.getUTCHours() + 1);
  return dt.toISOString().slice(0, 16);
};
/** "07:00 today" / "02:00 tomorrow", relative to the current local hour. */
export const when = (t, nowT) => `${t.slice(11, 16)} ${t.slice(0, 10) === nowT.slice(0, 10) ? 'today' : 'tomorrow'}`;

export function outdoorShareText(analysis) {
  if (!analysis.outdoor) return '';
  return analysis.outdoorUnhealthy
    ? ` Least bad time to go out (still unhealthy): ${when(analysis.outdoor.best.t, analysis.nowT)}.`
    : ` Best time to go out: ${when(analysis.outdoor.best.t, analysis.nowT)}.`;
}

/** Index of the current local hour in Open-Meteo's local-time hour list (-1 if absent). */
export function nowIndex(times, offsetSec, nowMs = Date.now()) {
  const stamp = new Date(nowMs + offsetSec * 1000).toISOString().slice(0, 13);
  return times.findIndex((t) => t.startsWith(stamp));
}

/**
 * Cleanest and dirtiest contiguous window of `len` hours inside [from, to),
 * optionally restricted by `allow(hour)`. Returns null if nothing fits.
 */
export function windows(hours, { from, to, len = 1, allow = () => true }) {
  let best = null;
  let worst = null;
  for (let i = from; i + len <= Math.min(to, hours.length); i++) {
    const slice = hours.slice(i, i + len);
    if (slice.some((h) => h.pm25 == null || !allow(h))) continue;
    const avg = mean(slice.map((h) => h.pm25));
    const w = { start: i, t: hours[i].t, len, avg: round(avg, 1) };
    if (!best || avg < best.avg) best = w;
    if (!worst || avg > worst.avg) worst = w;
  }
  return best ? { best, worst } : null;
}

/** Hours where a shallow mixing layer (m) and calm wind (m/s) trap smog near the ground. */
export const LID_MAX_BLH_M = 400;
export const LID_MAX_WIND_MS = 2;
export const isLid = (h) => h.blh != null && h.wind != null && h.blh < LID_MAX_BLH_M && h.wind < LID_MAX_WIND_MS;
/** A lid only matters when the trapped air is already dirty: above WHO for sensitive households, else above Moderate. */
export const lidPmFloor = (sensitive) => (sensitive ? WHO_24H_PM25 : MODERATE_UPPER_PM);

/** Groups consecutive lid hours into ranges [{start, end}] (end exclusive). */
export function lidRanges(hours, from, to) {
  const out = [];
  for (let i = from; i < Math.min(to, hours.length); i++) {
    if (!isLid(hours[i])) continue;
    const last = out[out.length - 1];
    if (last && last.end === i) last.end = i + 1;
    else out.push({ start: i, end: i + 1, t: hours[i].t });
  }
  return out;
}

// Rough indoor emission rates of PM2.5 in mg/h (order-of-magnitude values from
// indoor-air studies; see README "Assumptions").
export const SOURCES = {
  incense: { label: 'Incense / agarbatti', mgph: 10 },
  coil: { label: 'Mosquito coil', mgph: 15 },
  frying: { label: 'Frying without an exhaust fan', mgph: 5 },
  coal: { label: 'Coal or wood heater (angithi)', mgph: 60 },
  candle: { label: 'Candles / diya', mgph: 1 },
};

/**
 * Steady-state single-room mass balance:
 *   C_in = (P·a·C_out + S/V) / (a + k + CADR/V)
 * P penetration, a air changes/h, k deposition/h, CADR m³/h, S µg/h, V m³.
 */
export function indoorPM({ outdoor, volume = 30, ach = ACH_WINDOW_SHUT, cadr = 0, sourceMgph = 0, p = 0.8, k = DEPOSITION_PER_HOUR }) {
  const loss = ach + k + cadr / volume;
  return round((p * ach * outdoor + (sourceMgph * 1000) / volume) / loss, 1);
}

/** Splits steady-state indoor PM2.5 into outdoor-leak vs. indoor-source components. */
export function indoorComponents({ outdoor, volume = 30, ach = ACH_WINDOW_SHUT, cadr = 0, sourceMgph = 0, p = 0.8, k = DEPOSITION_PER_HOUR }) {
  const loss = ach + k + cadr / volume;
  const fromOutdoor = round((p * ach * outdoor) / loss, 1);
  const fromIndoor = round(((sourceMgph * 1000) / volume) / loss, 1);
  return { fromOutdoor, fromIndoor, total: round(fromOutdoor + fromIndoor, 1) };
}

/** Indoor PM2.5 for the four setups people actually choose between. */
export function indoorScenarios({ outdoor, volume, cadr, sources = [] }) {
  const sourceMgph = sources.reduce((s, k) => s + (SOURCES[k]?.mgph ?? 0), 0);
  const base = { outdoor, volume, sourceMgph };
  const row = (key, label, ach, c = 0) => {
    const parts = indoorComponents({ ...base, ach, cadr: c });
    return { key, label, pm: indoorPM({ ...base, ach, cadr: c }), ...parts };
  };
  return [
    row('open', 'Windows open', ACH_WINDOW_OPEN),
    row('closed', 'Windows shut', ACH_WINDOW_SHUT),
    row('diy', 'Windows shut + home-made fan filter', ACH_WINDOW_SHUT, DIY_FILTER_CADR),
    cadr
      ? row('purifier', 'Windows shut + your purifier', ACH_WINDOW_SHUT, cadr)
      : row('purifier', 'Windows shut + a typical air purifier', ACH_WINDOW_SHUT, TYPICAL_PURIFIER_CADR),
  ];
}

// Per passenger-km: CO2 grams, PM2.5 milligrams (exhaust + brake/tyre/road dust),
// door-to-door speed km/h, how hard you breathe, and in-transit exposure vs ambient.
export const MODES = {
  car: { label: 'Car (petrol, alone)', co2: 150, pm: 30, kmh: 22, act: 'rest', exp: 0.8 },
  bike: { label: 'Motorbike / scooter', co2: 50, pm: 20, kmh: 25, act: 'rest', exp: 1.3 },
  auto: { label: 'Auto-rickshaw (CNG)', co2: 60, pm: 15, kmh: 20, act: 'rest', exp: 1.3 },
  bus: { label: 'Bus', co2: 30, pm: 6, kmh: 15, act: 'rest', exp: 1.1 },
  metro: { label: 'Metro / suburban train', co2: 15, pm: 1, kmh: 32, act: 'rest', exp: 0.7 },
  cycle: { label: 'Bicycle', co2: 0, pm: 2, kmh: 12, act: 'moderate', exp: 1.2 },
  walk: { label: 'Walking', co2: 0, pm: 0, kmh: 4.5, act: 'light', exp: 1.2 },
};

/** One-way trip numbers for a mode. */
export function trip(mode, km, ambientPm) {
  const m = MODES[mode];
  const hours = km / m.kmh;
  return {
    co2g: m.co2 * km,
    pmMg: m.pm * km,
    minutes: Math.round(hours * 60),
    doseUg: round(dose(ambientPm * m.exp, hours, m.act), 1),
  };
}

/** Monthly effect of switching modes (2 trips/day). Positive saved = good. */
export function commuteSwap({ km, from, to, days = 22, ambientPm }) {
  const a = trip(from, km, ambientPm);
  const b = trip(to, km, ambientPm);
  const n = days * 2;
  return {
    co2SavedKg: round(((a.co2g - b.co2g) * n) / 1000, 1),
    pmSavedG: round(((a.pmMg - b.pmMg) * n) / 1000, 1),
    doseChangePct: a.doseUg ? round(((b.doseUg - a.doseUg) / a.doseUg) * 100) : 0,
    minutesChange: b.minutes - a.minutes,
    from: a,
    to: b,
  };
}

/** Station coverage state: the caller's own label wins, else derived from availability and count. */
function stationCoverage(s, count) {
  if (s.coverage != null) return s.coverage;
  if (!s.available) return s.reason === 'not_configured' ? 'not_configured' : 'error';
  if (!count) return 'no_stations';
  return s.partial ? 'partial' : 'live';
}

/**
 * Nearby-air Community Pulse from actual recent OpenAQ ground stations.
 * Computes median and spread only when >= 2 fresh stations exist; keeps CAMS separate.
 */
export function communityPulse(stations, camsPm25) {
  const s = stations ?? {};
  const items = Array.isArray(s.items) ? s.items : [];
  const count = items.length;
  const coverage = stationCoverage(s, count);

  if (!count) {
    return {
      count: 0,
      coverage,
      reason: s.reason ?? coverage,
      totalFound: s.totalFound ?? 0,
      staleCount: s.staleCount ?? 0,
      partial: Boolean(s.partial),
      nearest: null,
      medianPm25: null,
      minPm25: null,
      maxPm25: null,
      camsPm25: camsPm25 == null ? null : round(camsPm25, 1),
      camsDelta: null,
    };
  }

  const sorted = [...items].sort((a, b) => a.pm25 - b.pm25);
  const nearest = items[0];
  let medianPm25 = null;
  let minPm25 = null;
  let maxPm25 = null;
  if (count >= 2) {
    const mid = Math.floor(sorted.length / 2);
    medianPm25 = sorted.length % 2
      ? sorted[mid].pm25
      : round((sorted[mid - 1].pm25 + sorted[mid].pm25) / 2, 1);
    minPm25 = sorted[0].pm25;
    maxPm25 = sorted[sorted.length - 1].pm25;
  }
  const refPm = medianPm25 ?? nearest.pm25;
  const camsDelta = camsPm25 == null ? null : round(camsPm25 - refPm, 1);

  return {
    count,
    coverage,
    reason: s.reason ?? 'ok',
    totalFound: s.totalFound ?? count,
    staleCount: s.staleCount ?? 0,
    partial: Boolean(s.partial),
    nearest: {
      name: nearest.name,
      pm25: nearest.pm25,
      distanceKm: nearest.distanceKm,
      updatedAt: nearest.updatedAt,
    },
    medianPm25,
    minPm25,
    maxPm25,
    camsPm25: camsPm25 == null ? null : round(camsPm25, 1),
    camsDelta,
  };
}

const SENSITIVE = (p) => p.kids || p.elderly || p.respiratory;

/** Transport factors are Indian-city estimates; require a geocoded South Asian country. */
const TRANSPORT_COUNTRIES = new Set(['AF', 'BD', 'BT', 'IN', 'LK', 'MV', 'NP', 'PK']);
export const factorsCover = (countryCode) => TRANSPORT_COUNTRIES.has(countryCode);

/** Single-country South Asian IANA timezones returned by Open-Meteo, for browser geolocation fallback. */
const SA_TIMEZONES = {
  'Asia/Kabul': 'AF',
  'Asia/Dhaka': 'BD',
  'Asia/Thimphu': 'BT',
  'Asia/Kolkata': 'IN',
  'Asia/Calcutta': 'IN',
  'Asia/Colombo': 'LK',
  'Indian/Maldives': 'MV',
  'Asia/Kathmandu': 'NP',
  'Asia/Katmandu': 'NP',
  'Asia/Karachi': 'PK',
};
export const countryFromTimezone = (tz) => SA_TIMEZONES[tz] ?? '';

// Inputs and conditions shared by analyze() and buildClaims(), so both always agree.
const ROOM_VOLUME_DEFAULT = 35;
const SOLID_FUELS = new Set(['coal', 'wood']);
const PRIVATE_VEHICLES = ['car', 'bike', 'auto'];
const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

/** Room volume (m³) and purifier CADR (m³/h) from the profile, clamped to the ranges the form allows. */
const roomInputs = (profile) => ({
  volume: clamp(Number(profile.volume) || ROOM_VOLUME_DEFAULT, 10, 200),
  cadr: clamp(Number(profile.cadr) || 0, 0, 1500),
});
const needsMask = (b, sensitive) => b.max > 100 || (sensitive && b.max > 50);
const burnsSolidFuel = (profile) => SOLID_FUELS.has(profile.heating);
/** Percentage reduction from scenario `from` to scenario `to` (0 when either is missing). */
const dropPct = (from, to) => (from && to && from.pm > 0 ? round((1 - to.pm / from.pm) * 100) : 0);
const present = (values) => values.filter((x) => x != null);

function summaryClaim(a) {
  const bestWin = a.outdoor ?? a.tomorrowOutdoor;
  return {
    pm25: a.pm25,
    pm24: a.pm24,
    usAqi: a.aqi,
    cigarettes: a.cigarettes,
    whoMultiple: a.whoMultiple,
    bestWindowPm25: bestWin?.best?.avg ?? null,
    lidHours: a.lids?.[0]?.hours ?? null,
    nums: present([a.pm25, a.pm24, a.aqi, a.cigarettes, a.whoMultiple, bestWin?.best?.avg, a.lids?.[0]?.hours, WHO_24H_PM25, MODERATE_UPPER_PM, USG_UPPER_PM]),
    pcts: [],
  };
}

function outdoorWindowClaim(a) {
  if (a.outdoor) {
    const nums = present([a.pm25, a.outdoor.best.avg, a.outdoor.worst.avg, a.outdoorThresholdPm25]);
    const pcts = [];
    if (a.walkSaving && a.walkSaving.pct > 0) {
      nums.push(a.walkSaving.pct, a.walkSaving.ugSaved);
      pcts.push(a.walkSaving.pct);
    }
    return {
      label: a.outdoorUnhealthy ? 'Least bad time to go out today (still above the safety limit)' : 'Best time to go out today',
      time: when(a.outdoor.best.t, a.nowT),
      pm25: a.outdoor.best.avg,
      unhealthy: a.outdoorUnhealthy,
      precautionaryThresholdPm25: a.outdoorThresholdPm25,
      walkSavingPct: a.walkSaving?.pct ?? null,
      inhaledDoseSavedUg: a.walkSaving?.ugSaved ?? null,
      nums,
      pcts,
    };
  }
  if (!a.tomorrowOutdoor) return null;
  return {
    label: a.tomorrowOutdoorUnhealthy ? 'Least bad time to go out tomorrow (still above the safety limit)' : 'Best time to go out tomorrow',
    time: when(a.tomorrowOutdoor.best.t, a.nowT),
    pm25: a.tomorrowOutdoor.best.avg,
    unhealthy: a.tomorrowOutdoorUnhealthy,
    nums: [a.tomorrowOutdoor.best.avg, MODERATE_UPPER_PM, USG_UPPER_PM],
    pcts: [],
  };
}

function inversionLidClaim(a) {
  if (!a.lids.length) return null;
  const l = a.lids[0];
  return {
    from: when(l.from, a.nowT),
    to: when(l.to, a.nowT),
    hours: l.hours,
    blh: a.blh,
    wind: a.wind,
    nums: present([l.hours, a.blh, a.wind, LID_MAX_BLH_M, LID_MAX_WIND_MS, MODERATE_UPPER_PM, WHO_24H_PM25]),
    pcts: [],
  };
}

function ventilationClaim(a) {
  if (!a.vent) return null;
  return {
    time: when(a.vent.best.t, a.nowT),
    pm25: a.vent.best.avg,
    stillUnhealthy: a.vent.best.avg > USG_UPPER_PM,
    nums: [a.vent.best.avg, USG_UPPER_PM, WHO_24H_PM25, 10],
    pcts: [],
  };
}

function maskClaim(a) {
  if (!needsMask(a.band, a.sensitive)) return null;
  return { usAqi: a.aqi, band: a.band.label, nums: present([a.aqi, 50, 100, 95]), pcts: [] };
}

function indoorRoomClaim(a, profile) {
  if (!a.indoor) return null;
  const [open, shut, diy, pur] = ['open', 'closed', 'diy', 'purifier'].map((key) => a.indoor.find((r) => r.key === key));
  const pcts = [dropPct(shut, diy), dropPct(shut, pur), dropPct(open, diy), dropPct(open, pur)];
  const [diyDropPct, purifierDropPct, diyDropFromOpenPct, purifierDropFromOpenPct] = pcts;
  return {
    ...roomInputs(profile),
    openPm: open?.pm ?? null,
    shutPm: shut?.pm ?? null,
    diyPm: diy?.pm ?? null,
    purifierPm: pur?.pm ?? null,
    windowOpenAch: ACH_WINDOW_OPEN,
    windowClosedAch: ACH_WINDOW_SHUT,
    depositionPerHour: DEPOSITION_PER_HOUR,
    diyDropPct,
    purifierDropPct,
    diyDropFromOpenPct,
    purifierDropFromOpenPct,
    nums: present([open?.pm, shut?.pm, diy?.pm, pur?.pm, DIY_FILTER_CADR, TYPICAL_PURIFIER_CADR, ...pcts, WHO_24H_PM25]),
    pcts: pcts.filter((x) => x > 0),
  };
}

function indoorHeatingClaim(a, profile) {
  if (!burnsSolidFuel(profile)) return null;
  const homeAct = a.actions.find((x) => x.cat === 'home');
  return {
    heating: profile.heating,
    pm25WithoutFire: homeAct?.pm25WithoutFire,
    pm25WithFire: homeAct?.pm25WithFire,
    nums: (homeAct?.why.match(/\d+(?:\.\d+)?/g) ?? []).map(Number),
    pcts: [],
  };
}

function commuteSwapClaim(a) {
  const c = a.commuteSummary;
  if (!c) return null;
  const doseChange = Math.abs(c.doseChangePct);
  return {
    from: c.fromMode,
    to: c.toMode,
    km: c.km,
    co2SavedKg: c.co2SavedKg,
    pmSavedG: c.pmSavedG,
    doseChangePct: c.doseChangePct,
    period: 'per month',
    dosePeriod: 'per trip',
    nums: [c.km, c.co2SavedKg, c.pmSavedG, doseChange],
    pcts: [doseChange],
  };
}

function communityPulseClaim(a) {
  const cp = a.communityPulse ?? {};
  const nearest = cp.nearest ?? {};
  return {
    coverage: cp.coverage ?? 'not_configured',
    stationCount: cp.count ?? 0,
    nearestName: nearest.name ?? null,
    nearestPm25: nearest.pm25 ?? null,
    medianPm25: cp.medianPm25 ?? null,
    camsPm25: cp.camsPm25 ?? a.pm25,
    nums: present([cp.count ?? 0, nearest.pm25, nearest.distanceKm, cp.medianPm25, cp.minPm25, cp.maxPm25, cp.camsPm25]),
    pcts: [],
  };
}

// Claim ids the AI must cite (factId) mapped to their builders, in the order they are presented.
const CLAIM_BUILDERS = [
  ['summary', summaryClaim],
  ['outdoor_window', outdoorWindowClaim],
  ['inversion_lid', inversionLidClaim],
  ['ventilation_window', ventilationClaim],
  ['mask_advice', maskClaim],
  ['indoor_room', indoorRoomClaim],
  ['indoor_heating', indoorHeatingClaim],
  ['commute_swap', commuteSwapClaim],
  ['community_pulse', communityPulseClaim],
];

/**
 * Builds claim-level grounded facts so AI responses can bind each step to a specific factId
 * and server validation can verify numbers against their matching metric/claim.
 */
export function buildClaims(a, profile = {}) {
  const claims = {};
  for (const [id, build] of CLAIM_BUILDERS) {
    const claim = build(a, profile);
    if (claim) claims[id] = claim;
  }
  return claims;
}

function stationSummary(pulse) {
  if (!pulse?.nearest) return 'No nearby air monitor has a fresh reading, so these numbers come from the regional forecast.';
  return pulse.count >= 2
    ? `${pulse.count} nearby air monitors read ${formatPm(pulse.medianPm25)} µg/m³ on average (from ${formatPm(pulse.minPm25)} to ${formatPm(pulse.maxPm25)}); nearest: ${pulse.nearest.name}, ${formatPm(pulse.nearest.pm25)} µg/m³.`
    : `Nearest air monitor (${pulse.nearest.name}, ${pulse.nearest.distanceKm ?? '?'} km away): ${formatPm(pulse.nearest.pm25)} µg/m³.`;
}

function schoolBullets(a, stationTxt, winTxt, winUnhealthy) {
  return [
    `Air now: US AQI ${a.aqi ?? '–'} (${a.band.label}). Fine dust (PM2.5) ${formatPm(a.pm25)} µg/m³; today’s average is ${formatWhoMultiple(a.pm24)}× the WHO safe limit.`,
    stationTxt,
    winUnhealthy || (a.aqi ?? 0) > 100
      ? 'Hold PE, morning assembly and recess indoors; no running games outside.'
      : `Plan the outdoor break for the cleanest time. ${winTxt}`,
    a.lids.length
      ? `Smog will be trapped near the ground from ${when(a.lids[0].from, a.nowT)} (${a.lids[0].hours}h): keep classroom doors and windows shut and run air filters.`
      : 'Air out classrooms only briefly, during the cleanest hour.',
  ];
}

function residentBullets(a, stationTxt, winTxt) {
  return [
    `Air now: US AQI ${a.aqi ?? '–'} (${a.band.label}). Fine dust (PM2.5) ${formatPm(a.pm25)} µg/m³, ${formatWhoMultiple(a.pm24)}× the WHO safe limit over the day.`,
    stationTxt,
    winTxt,
    (a.aqi ?? 0) > 100
      ? 'Give guards, cleaners and other outdoor staff well-fitted N95 masks, and stop leaf sweeping and burning while the air is still.'
      : 'Keep leaf and garbage burning banned: on still days the smoke stays at breathing height.',
  ];
}

/** Monthly savings if `households` each swap a private-vehicle commute (null outside covered countries). */
function commutePledge(a, profile, households) {
  const km = Number(profile.commuteKm) > 0 && factorsCover(a.countryCode) ? Number(profile.commuteKm) : null;
  if (!km) return null;
  const fromMode = PRIVATE_VEHICLES.includes(profile.commute) ? profile.commute : 'car';
  const toMode = km <= 3 ? 'walk' : 'metro';
  const single = commuteSwap({ km, from: fromMode, to: toMode, ambientPm: a.pm25 ?? a.pm24 });
  return {
    households,
    fromLabel: MODES[fromMode].label,
    toLabel: MODES[toMode].label,
    km,
    co2SavedKg: round(single.co2SavedKg * households, 1),
    pmSavedG: round(single.pmSavedG * households, 1),
  };
}

/** Builds a grounded community/RWA/school bulletin and scaled household commute pledge from live analysis. */
export function communityAdvisory(a, { kind = 'rwa', households = 10, profile = {} } = {}) {
  const n = clamp(Math.round(Number(households) || 10), 2, 100);
  const winObj = a.outdoor ?? a.tomorrowOutdoor;
  const winUnhealthy = a.outdoor ? a.outdoorUnhealthy : a.tomorrowOutdoorUnhealthy;
  const winTxt = winObj
    ? `${winUnhealthy ? 'Least bad time outdoors (still unhealthy)' : 'Best time outdoors'}: ${when(winObj.best.t, a.nowT)} (about ${formatPm(winObj.best.avg)} µg/m³).`
    : 'No daylight hours left in today’s forecast.';
  const stationTxt = stationSummary(a.communityPulse);
  const school = kind === 'school';
  return {
    title: school ? `School air advisory · ${a.place}` : `Air notice for residents · ${a.place}`,
    bullets: school ? schoolBullets(a, stationTxt, winTxt, winUnhealthy) : residentBullets(a, stationTxt, winTxt),
    pledge: commutePledge(a, profile, n),
  };
}

/** Today's daylight window, tomorrow's daylight window, and the best single hour to air the house. */
function forecastWindows(cond, i0, actLen) {
  const { hours } = cond;
  const sunrise = hourOf(cond.sunrise ?? 'T06');
  const sunset = hourOf(cond.sunset ?? 'T18');
  const daylight = (h) => hourOf(h.t) >= sunrise && hourOf(h.t) < sunset;
  const nowDate = hours[i0].t.slice(0, 10);
  return {
    outdoor: windows(hours, { from: i0, to: i0 + 24, len: actLen, allow: daylight }),
    tomorrowOutdoor: windows(hours, {
      from: i0,
      to: Math.min(i0 + 48, hours.length),
      len: actLen,
      allow: (h) => h.t.slice(0, 10) > nowDate && daylight(h),
    }),
    vent: windows(hours, { from: i0, to: i0 + 24, len: 1 }),
  };
}

/** How much less smog the best window means versus the usual (or worst) time, for a moderate walk. */
function walkSavingFor(hours, i0, outdoor, profile, actLen) {
  const ref = Number.isInteger(profile.usualHour)
    ? hours.slice(i0, i0 + 24).find((h) => hourOf(h.t) === profile.usualHour)
    : null;
  const compareAvg = ref?.pm25 ?? outdoor.worst.avg;
  return {
    against: ref ? 'usual' : 'worst',
    againstT: ref?.t ?? outdoor.worst.t,
    pct: round((1 - outdoor.best.avg / compareAvg) * 100),
    ugSaved: round(dose(compareAvg - outdoor.best.avg, actLen, 'moderate')),
  };
}

/**
 * Safety floor: when >= 2 fresh ground monitors (median) read above the precaution limit while the
 * regional model reads below it, trust the higher reading (validation: Bengaluru model 34 vs monitors 93.5).
 */
function groundOverrideFor(pulse, modelPm25, limit) {
  if (pulse?.medianPm25 == null || !(pulse.medianPm25 > limit) || !((modelPm25 ?? 0) <= limit)) return null;
  return { medianPm25: pulse.medianPm25, modelPm25, count: pulse.count, limit };
}

function commuteSummaryFor(profile, countryCode, ambientPm) {
  const km = Number(profile.commuteKm);
  if (!PRIVATE_VEHICLES.includes(profile.commute) || !(km > 0) || !factorsCover(countryCode)) return null;
  const alt = km <= 3 ? 'walk' : 'metro';
  return { fromMode: profile.commute, toMode: alt, km, ...commuteSwap({ km, from: profile.commute, to: alt, ambientPm }) };
}

const action = (cat, priority, text, why, details = {}) => ({ cat, priority, text, why, ...details });

function todayOutdoorAction({ now, outdoor, outdoorUnhealthy, walkSaving, groundOverride, sensitive, limit }) {
  const saving = walkSaving && walkSaving.pct > 0
    ? ` Going then means breathing in about ${walkSaving.pct}% less smog than ${walkSaving.against === 'usual' ? 'at your usual time' : 'at the worst time of day'}.`
    : '';
  const at = when(outdoor.best.t, now.t);
  if (!outdoorUnhealthy) {
    return action('outdoor', 1, `Best time to go out: ${at} (about ${outdoor.best.avg} µg/m³).`,
      `That is the cleanest daylight stretch in the forecast and below the ${limit} µg/m³ safety limit. Air on your street can still differ.${saving}`);
  }
  const who = sensitive ? ', especially children, older people and anyone with asthma or a heart or lung condition' : '';
  const why = groundOverride
    ? `${groundOverride.count} nearby air monitors read ${formatPm(groundOverride.medianPm25)} µg/m³ on average, worse than the forecast’s ${formatPm(groundOverride.modelPm25)} µg/m³. Kohra goes by the worse number, which is above the ${limit} µg/m³ safety limit, so keep trips short.`
    : `Even the cleanest part of the day is above the ${limit} µg/m³ safety limit${sensitive ? ' for sensitive people' : ''}, so keep trips short.${saving}`;
  return action('outdoor', 1, `Skip outdoor exercise today${who}. If you must go out, go around ${at}, when the air is least bad (about ${outdoor.best.avg} µg/m³).`,
    why, groundOverride ? { groundOverride } : {});
}

function tomorrowOutdoorAction({ now, tomorrowOutdoor, tomorrowOutdoorUnhealthy, limit }) {
  const at = `${when(tomorrowOutdoor.best.t, now.t)} (about ${tomorrowOutdoor.best.avg} µg/m³)`;
  return tomorrowOutdoorUnhealthy
    ? action('outdoor', 1, `No daylight left today. Tomorrow, the least bad time to go out is ${at}.`,
      `That is still above the ${limit} µg/m³ safety limit, so keep trips short and easy.`)
    : action('outdoor', 1, `No daylight left today. Tomorrow, the best time to go out is ${at}.`,
      'That is the cleanest daylight stretch in tomorrow’s forecast.');
}

function outdoorAction(ctx) {
  if (ctx.outdoor) return todayOutdoorAction(ctx);
  return ctx.tomorrowOutdoor ? tomorrowOutdoorAction(ctx) : null;
}

function lidAction({ now, lids }) {
  if (!lids.length) return null;
  return action('outdoor', 1, `Stay in from ${when(lids[0].from, now.t)} until about ${when(lids[0].to, now.t)} if you can.`,
    'The wind drops and a low layer of air acts like a lid, holding smoke near the ground where you breathe.');
}

function ventAction({ now, vent, limit }) {
  if (!vent) return null;
  return action('indoor', 2, `If you need to air the house, do it for 10–15 minutes around ${when(vent.best.t, now.t)}.`,
    vent.best.avg > limit
      ? `That is the cleanest hour (about ${vent.best.avg} µg/m³), but still above the ${limit} µg/m³ safety limit, so only air out to clear cooking smoke, then shut the windows and run a filter.`
      : `Outdoor air is cleanest then (about ${vent.best.avg} µg/m³), so you clear cooking smoke without letting in the worst smog.`);
}

function maskAction({ band: b, sensitive }) {
  if (!needsMask(b, sensitive)) return null;
  return action('outdoor', sensitive ? 1 : 2, 'Wear a well-fitted N95/FFP2 outside, not a cloth or surgical mask.',
    'A tight-fitting N95 blocks most fine smoke particles; cloth and loose masks leak at the edges.');
}

function heatingAction({ profile, room, ambientPm }) {
  if (!burnsSolidFuel(profile)) return null;
  const base = { outdoor: ambientPm, volume: room.volume, cadr: room.cadr };
  const withFire = Math.round(indoorPM({ ...base, sourceMgph: SOURCES.coal.mgph }) / 10) * 10;
  const without = Math.round(indoorPM(base));
  return action('home', 1, 'Swap the coal/wood heater for an electric heater or extra layers.',
    `In a closed ${room.volume} m³ room it could push indoor PM2.5 from about ${without} to roughly ${withFire} µg/m³, and its smoke adds to the smog outside.`,
    { pm25WithoutFire: without, pm25WithFire: withFire });
}

function travelAction({ commuteSummary: c }) {
  if (!c) return null;
  return action('travel', 2, `Try the ${MODES[c.toMode].label.toLowerCase()} instead of the ${MODES[c.fromMode].label.toLowerCase()}.`,
    `Roughly, this keeps ${c.pmSavedG} g of PM2.5 out of your city’s air and saves ${c.co2SavedKg} kg of CO₂ per month (typical Indian-city vehicles, not your exact route).`);
}

const COMMUNITY_ACTION = 'Share today’s air notice (below) with your building or school group, and report open garbage or leaf burning to your local authority.';

function communityAction({ pulse }) {
  if (!pulse.nearest) {
    return action('community', 3, COMMUNITY_ACTION,
      'Kohra’s numbers are a regional forecast, not a sensor on your street. Open burning causes sudden local spikes on still days.');
  }
  const summary = pulse.count >= 2
    ? `${pulse.count} nearby air monitors read ${formatPm(pulse.medianPm25)} µg/m³ on average (from ${formatPm(pulse.minPm25)} to ${formatPm(pulse.maxPm25)}); the forecast says ${formatPm(pulse.camsPm25)} µg/m³.`
    : `The nearest air monitor (${pulse.nearest.name}) reads ${formatPm(pulse.nearest.pm25)} µg/m³; the forecast says ${formatPm(pulse.camsPm25)} µg/m³.`;
  return action('community', 3, COMMUNITY_ACTION, `${summary} Open burning causes sudden local spikes on still days.`);
}

// Candidate actions in presentation order; the stable sort by priority keeps this order within a priority.
const ACTION_BUILDERS = [outdoorAction, lidAction, ventAction, maskAction, heatingAction, travelAction, communityAction];

/** Inversion lids in the next 24 h that coincide with PM above the household's floor. */
function harmfulLids(hours, i0, pmFloor) {
  return lidRanges(hours, i0, i0 + 24)
    .filter((l) => hours.slice(l.start, l.end).some((h) => (h.pm25 ?? 0) > pmFloor))
    .map((l) => ({ from: hours[l.start].t, to: hours[l.end]?.t ?? nextHourIso(hours[l.end - 1].t), hours: l.end - l.start }));
}

/** Whether today's and tomorrow's best outdoor windows are still above the household's limit. */
function outdoorRisk({ outdoor, tomorrowOutdoor, now, sensitive, limit, groundOverride }) {
  const aqiLimit = sensitive ? 100 : 150;
  return {
    outdoorUnhealthy: Boolean(outdoor && (outdoor.best.avg > limit || (now.aqi ?? 0) > aqiLimit || groundOverride)),
    tomorrowOutdoorUnhealthy: Boolean(tomorrowOutdoor && tomorrowOutdoor.best.avg > limit),
  };
}

/**
 * The core reasoning step: turns live conditions + household profile into
 * facts and prioritised actions. Everything the AI says is grounded in this.
 */
export function analyze(cond, profile = {}) {
  const { hours, nowIdx } = cond;
  const i0 = Math.max(nowIdx, 0);
  const now = hours[i0];
  const past = hours.slice(Math.max(0, i0 - 23), i0 + 1).map((h) => h.pm25).filter((x) => x != null);
  const pm24 = round(mean(past), 1);
  const ambientPm = now.pm25 ?? pm24;
  const peak = hours.slice(i0, i0 + 24).reduce((m, h) => (h.pm25 > m.pm25 ? h : m), now);
  const actLen = clamp(Number(profile.activityHours) || 1, 1, 3);
  const { outdoor, tomorrowOutdoor, vent } = forecastWindows(cond, i0, actLen);
  const sensitive = SENSITIVE(profile);
  const lids = harmfulLids(hours, i0, lidPmFloor(sensitive));
  const b = band(now.aqi ?? 0);

  // Use 24-hour EPA references only as precautionary comparisons for short forecast windows.
  const limit = sensitive ? MODERATE_UPPER_PM : USG_UPPER_PM;
  const pulse = communityPulse(cond.stations, ambientPm);
  const groundOverride = groundOverrideFor(pulse, ambientPm, limit);
  const { outdoorUnhealthy, tomorrowOutdoorUnhealthy } = outdoorRisk({ outdoor, tomorrowOutdoor, now, sensitive, limit, groundOverride });
  const walkSaving = outdoor && !outdoorUnhealthy && outdoor.worst.avg > 0
    ? walkSavingFor(hours, i0, outdoor, profile, actLen)
    : null;

  const room = roomInputs(profile);
  const indoor = indoorScenarios({
    outdoor: ambientPm,
    volume: room.volume,
    cadr: room.cadr,
    sources: Array.isArray(profile.sources) ? profile.sources : [],
  });
  const commuteSummary = commuteSummaryFor(profile, cond.countryCode, ambientPm);

  const context = {
    now, outdoor, tomorrowOutdoor, outdoorUnhealthy, tomorrowOutdoorUnhealthy, walkSaving, groundOverride,
    sensitive, limit, lids, vent, band: b, profile, room, ambientPm, commuteSummary, pulse,
  };
  const actions = ACTION_BUILDERS.map((build) => build(context)).filter(Boolean);
  actions.sort((x, y) => x.priority - y.priority);

  return {
    place: cond.place,
    countryCode: cond.countryCode ?? '',
    fetchedAt: cond.fetchedAt ?? null,
    source: cond.source ?? 'Open-Meteo / Copernicus CAMS (hourly API series; global CAMS ~40–45 km, 3-hourly native)',
    nowT: now.t,
    aqi: now.aqi,
    band: b,
    pm25: now.pm25,
    pm10: now.pm10,
    no2: now.no2,
    wind: now.wind,
    windDir: now.windDir ?? null,
    blh: now.blh,
    temp: now.temp,
    rh: now.rh ?? null,
    pm24,
    whoMultiple: round(pm24 / WHO_24H_PM25, 1),
    cigarettes: cigarettes(pm24),
    outdoorUnhealthy,
    groundOverride,
    outdoorThresholdPm25: limit,
    tomorrowOutdoor,
    tomorrowOutdoorUnhealthy,
    peak: { t: peak.t, pm25: peak.pm25 },
    outdoor,
    walkSaving,
    vent,
    lids,
    indoor,
    commuteSummary,
    communityPulse: pulse,
    sensitive,
    actions,
  };
}

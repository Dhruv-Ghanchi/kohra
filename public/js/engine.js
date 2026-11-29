// Kohra decision engine. Pure functions only (no network, no DOM) so the
// browser and the server run the exact same logic and it is easy to test.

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
export function formatWhoMultiple(pm, limit = 15) {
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
    ? ` Least bad estimated daylight window (above EPA 24h reference level): ${when(analysis.outdoor.best.t, analysis.nowT)}.`
    : ` Best estimated daylight window: ${when(analysis.outdoor.best.t, analysis.nowT)}.`;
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

/** Hours where a shallow mixing layer and calm wind trap smog near the ground. */
export const isLid = (h) => h.blh != null && h.wind != null && h.blh < 400 && h.wind < 2;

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
export function indoorPM({ outdoor, volume = 30, ach = 0.7, cadr = 0, sourceMgph = 0, p = 0.8, k = 0.2 }) {
  const loss = ach + k + cadr / volume;
  return round((p * ach * outdoor + (sourceMgph * 1000) / volume) / loss, 1);
}

/** Splits steady-state indoor PM2.5 into outdoor-leak vs. indoor-source components. */
export function indoorComponents({ outdoor, volume = 30, ach = 0.7, cadr = 0, sourceMgph = 0, p = 0.8, k = 0.2 }) {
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
    row('open', 'Windows open', 4),
    row('closed', 'Windows shut', 0.7),
    row('diy', 'Shut + DIY box-fan filter', 0.7, 250),
    cadr
      ? row('purifier', `Shut + your purifier (${cadr} m³/h)`, 0.7, cadr)
      : row('purifier', 'Shut + a typical purifier (300 m³/h, assumed)', 0.7, 300),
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

/**
 * Nearby-air Community Pulse from actual recent OpenAQ ground stations.
 * Computes median and spread only when >= 2 fresh stations exist; keeps CAMS separate.
 */
export function communityPulse(stations, camsPm25) {
  const s = stations ?? {};
  const items = Array.isArray(s.items) ? s.items : [];
  const count = items.length;
  const coverage = s.coverage ?? (s.available ? (count ? (s.partial ? 'partial' : 'live') : 'no_stations') : (s.reason === 'not_configured' ? 'not_configured' : 'error'));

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

// US EPA 2024 24-hour PM2.5 AQI breakpoints:
// 0.0-9.0 Good (0-50), 9.1-35.4 Moderate (51-100; 35.5 starts USG), 35.5-55.4 USG (101-150; 55.5 starts Unhealthy).
// Used below only as reference concentrations alongside hourly US AQI for 1-3h estimated windows.
const MODERATE_UPPER_PM = 35.4;
const USG_UPPER_PM = 55.4;

/**
 * Builds claim-level grounded facts so AI responses can bind each step to a specific factId
 * and server validation can verify numbers against their matching metric/claim.
 */
export function buildClaims(a, profile = {}) {
  const claims = {};
  const bestWin = a.outdoor ?? a.tomorrowOutdoor;
  claims.summary = {
    pm25: a.pm25,
    pm24: a.pm24,
    usAqi: a.aqi,
    cigarettes: a.cigarettes,
    whoMultiple: a.whoMultiple,
    bestWindowPm25: bestWin?.best?.avg ?? null,
    lidHours: a.lids?.[0]?.hours ?? null,
    nums: [a.pm25, a.pm24, a.aqi, a.cigarettes, a.whoMultiple, bestWin?.best?.avg, a.lids?.[0]?.hours, 15, MODERATE_UPPER_PM, USG_UPPER_PM].filter((x) => x != null),
    pcts: [],
  };

  if (a.outdoor) {
    const nums = [a.pm25, a.outdoor.best.avg, a.outdoor.worst.avg, a.outdoorThresholdPm25].filter((x) => x != null);
    const pcts = [];
    if (a.walkSaving && a.walkSaving.pct > 0) {
      nums.push(a.walkSaving.pct, a.walkSaving.ugSaved);
      pcts.push(a.walkSaving.pct);
    }
    claims.outdoor_window = {
      label: a.outdoorUnhealthy ? 'Least bad estimated daylight window (above EPA 24h reference level)' : 'Best estimated daylight window',
      time: when(a.outdoor.best.t, a.nowT),
      pm25: a.outdoor.best.avg,
      unhealthy: a.outdoorUnhealthy,
      precautionaryThresholdPm25: a.outdoorThresholdPm25,
      walkSavingPct: a.walkSaving?.pct ?? null,
      inhaledDoseSavedUg: a.walkSaving?.ugSaved ?? null,
      nums,
      pcts,
    };
  } else if (a.tomorrowOutdoor) {
    claims.outdoor_window = {
      label: a.tomorrowOutdoorUnhealthy ? 'Tomorrow least bad estimated daylight window (above EPA 24h reference level)' : 'Tomorrow best estimated daylight window',
      time: when(a.tomorrowOutdoor.best.t, a.nowT),
      pm25: a.tomorrowOutdoor.best.avg,
      unhealthy: a.tomorrowOutdoorUnhealthy,
      nums: [a.tomorrowOutdoor.best.avg, MODERATE_UPPER_PM, USG_UPPER_PM],
      pcts: [],
    };
  }

  if (a.lids.length) {
    const l = a.lids[0];
    claims.inversion_lid = {
      from: when(l.from, a.nowT),
      to: when(l.to, a.nowT),
      hours: l.hours,
      blh: a.blh,
      wind: a.wind,
      nums: [l.hours, a.blh, a.wind, 400, 2, MODERATE_UPPER_PM, 15].filter((x) => x != null),
      pcts: [],
    };
  }

  if (a.vent) {
    claims.ventilation_window = {
      time: when(a.vent.best.t, a.nowT),
      pm25: a.vent.best.avg,
      stillUnhealthy: a.vent.best.avg > USG_UPPER_PM,
      nums: [a.vent.best.avg, USG_UPPER_PM, 15, 10],
      pcts: [],
    };
  }

  if (a.band.max > 100 || (a.sensitive && a.band.max > 50)) {
    claims.mask_advice = {
      usAqi: a.aqi,
      band: a.band.label,
      nums: [a.aqi, 50, 100, 95].filter((x) => x != null),
      pcts: [],
    };
  }

  if (a.indoor) {
    const open = a.indoor.find((r) => r.key === 'open');
    const shut = a.indoor.find((r) => r.key === 'closed');
    const diy = a.indoor.find((r) => r.key === 'diy');
    const pur = a.indoor.find((r) => r.key === 'purifier');
    const dropPct = shut && diy && shut.pm > 0 ? round((1 - diy.pm / shut.pm) * 100) : 0;
    const purPct = shut && pur && shut.pm > 0 ? round((1 - pur.pm / shut.pm) * 100) : 0;
    claims.indoor_room = {
      volume: Math.min(Math.max(Number(profile.volume) || 35, 10), 200),
      cadr: Math.min(Math.max(Number(profile.cadr) || 0, 0), 1500),
      openPm: open?.pm ?? null,
      shutPm: shut?.pm ?? null,
      diyPm: diy?.pm ?? null,
      purifierPm: pur?.pm ?? null,
      diyDropPct: dropPct,
      purifierDropPct: purPct,
      nums: [open?.pm, shut?.pm, diy?.pm, pur?.pm, 250, 300, dropPct, purPct, 15].filter((x) => x != null),
      pcts: [dropPct, purPct].filter((x) => x > 0),
    };
  }

  if (profile.heating === 'coal' || profile.heating === 'wood') {
    const homeAct = a.actions.find((x) => x.cat === 'home');
    const nums = (homeAct?.why.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
    claims.indoor_heating = {
      heating: profile.heating,
      pm25WithoutFire: homeAct?.pm25WithoutFire,
      pm25WithFire: homeAct?.pm25WithFire,
      nums,
      pcts: [],
    };
  }

  if (a.commuteSummary) {
    claims.commute_swap = {
      from: a.commuteSummary.fromMode,
      to: a.commuteSummary.toMode,
      km: a.commuteSummary.km,
      co2SavedKg: a.commuteSummary.co2SavedKg,
      pmSavedG: a.commuteSummary.pmSavedG,
      doseChangePct: a.commuteSummary.doseChangePct,
      period: 'per month',
      dosePeriod: 'per trip',
      nums: [a.commuteSummary.km, a.commuteSummary.co2SavedKg, a.commuteSummary.pmSavedG, Math.abs(a.commuteSummary.doseChangePct)],
      pcts: [Math.abs(a.commuteSummary.doseChangePct)],
    };
  }

  const cp = a.communityPulse;
  const communityNums = [cp?.count ?? 0, cp?.nearest?.pm25, cp?.nearest?.distanceKm, cp?.medianPm25, cp?.minPm25, cp?.maxPm25, cp?.camsPm25].filter((x) => x != null);
  claims.community_pulse = {
    coverage: cp?.coverage ?? 'not_configured',
    stationCount: cp?.count ?? 0,
    nearestName: cp?.nearest?.name ?? null,
    nearestPm25: cp?.nearest?.pm25 ?? null,
    medianPm25: cp?.medianPm25 ?? null,
    camsPm25: cp?.camsPm25 ?? a.pm25,
    nums: communityNums,
    pcts: [],
  };

  return claims;
}

/** Builds a grounded community/RWA/school bulletin and scaled household commute pledge from live analysis. */
export function communityAdvisory(a, { kind = 'rwa', households = 10, profile = {} } = {}) {
  const n = Math.min(Math.max(Math.round(Number(households) || 10), 2), 100);
  const pulse = a.communityPulse;
  const winObj = a.outdoor ?? a.tomorrowOutdoor;
  const winUnhealthy = a.outdoor ? a.outdoorUnhealthy : a.tomorrowOutdoorUnhealthy;
  const winTxt = winObj
    ? `${winUnhealthy ? 'Least bad estimated daylight window (above EPA 24h reference level)' : 'Best estimated daylight window'}: ${when(winObj.best.t, a.nowT)} (~${formatPm(winObj.best.avg)} µg/m³).`
    : 'No daylight window available in today’s forecast.';
  const stationTxt = pulse?.nearest
    ? (pulse.count >= 2
      ? `Nearby OpenAQ monitors (${pulse.count} active): median ${formatPm(pulse.medianPm25)} µg/m³ (range ${formatPm(pulse.minPm25)}–${formatPm(pulse.maxPm25)}), nearest ${pulse.nearest.name} at ${formatPm(pulse.nearest.pm25)} µg/m³.`
      : `Nearest OpenAQ monitor (${pulse.nearest.name}, ${pulse.nearest.distanceKm ?? '?'} km): ${formatPm(pulse.nearest.pm25)} µg/m³ PM2.5.`)
    : 'No fresh OpenAQ ground-station reading in range; using regional CAMS estimate only.';

  const title = kind === 'school'
    ? `School air advisory · ${a.place}`
    : `Neighbourhood / RWA air bulletin · ${a.place}`;

  const bullets = kind === 'school'
    ? [
      `Regional CAMS model: US AQI ${a.aqi ?? '–'} (${a.band.label}), PM2.5 ${formatPm(a.pm25)} µg/m³, 24h mean ${formatPm(a.pm24)} µg/m³ (${formatWhoMultiple(a.pm24)}× WHO 24h guideline).`,
      stationTxt,
      winUnhealthy || (a.aqi ?? 0) > 100
        ? 'Move PE, morning assembly and recess indoors; avoid vigorous outdoor play.'
        : `Schedule outdoor break during ${winTxt}`,
      a.lids.length
        ? `Smog-trapping lid forecast ${when(a.lids[0].from, a.nowT)} (${a.lids[0].hours}h): keep classroom doors closed and filter indoor air.`
        : 'Ventilate classrooms briefly only during the cleanest forecast hour.',
    ]
    : [
      `Regional CAMS model: US AQI ${a.aqi ?? '–'} (${a.band.label}), PM2.5 ${formatPm(a.pm25)} µg/m³ (${formatWhoMultiple(a.pm24)}× WHO 24h guideline).`,
      stationTxt,
      winTxt,
      (a.aqi ?? 0) > 100
        ? 'Provide well-fitted N95/FFP2 masks for security, sanitation and outdoor staff; pause leaf sweeping/burning on calm hours.'
        : 'Keep open leaf or waste burning banned—calm-wind hours trap local smoke at breathing height.',
    ];

  const km = Number(profile.commuteKm) > 0 && factorsCover(a.countryCode) ? Number(profile.commuteKm) : null;
  const fromMode = ['car', 'bike', 'auto'].includes(profile.commute) ? profile.commute : 'car';
  const toMode = km && km <= 3 ? 'walk' : 'metro';
  const pledge = km
    ? (() => {
      const single = commuteSwap({ km, from: fromMode, to: toMode, ambientPm: a.pm25 ?? a.pm24 });
      return {
        households: n,
        fromLabel: MODES[fromMode].label,
        toLabel: MODES[toMode].label,
        km,
        co2SavedKg: round(single.co2SavedKg * n, 1),
        pmSavedG: round(single.pmSavedG * n, 1),
      };
    })()
    : null;

  return { title, bullets, pledge };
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
  const next = hours.slice(i0, i0 + 24);
  const peak = next.reduce((m, h) => (h.pm25 > m.pm25 ? h : m), now);
  const sunrise = hourOf(cond.sunrise ?? 'T06');
  const sunset = hourOf(cond.sunset ?? 'T18');
  const daylight = (h) => hourOf(h.t) >= sunrise && hourOf(h.t) < sunset;
  const actLen = Math.min(Math.max(Number(profile.activityHours) || 1, 1), 3);
  const outdoor = windows(hours, { from: i0, to: i0 + 24, len: actLen, allow: daylight });
  const nowDate = now.t.slice(0, 10);
  const tomorrowOutdoor = windows(hours, {
    from: i0,
    to: Math.min(i0 + 48, hours.length),
    len: actLen,
    allow: (h) => h.t.slice(0, 10) > nowDate && daylight(h),
  });
  const vent = windows(hours, { from: i0, to: i0 + 24, len: 1 });
  const sensitive = SENSITIVE(profile);
  const lidPmFloor = sensitive ? 15 : MODERATE_UPPER_PM;
  const lids = lidRanges(hours, i0, i0 + 24).filter((l) =>
    hours.slice(l.start, l.end).some((h) => (h.pm25 ?? 0) > lidPmFloor),
  );
  const b = band(now.aqi ?? 0);

  // Use 24-hour EPA references only as precautionary comparisons for short forecast windows.
  const limit = sensitive ? MODERATE_UPPER_PM : USG_UPPER_PM;
  // Safety floor: when >= 2 fresh ground monitors (median) read above the precaution limit while the
  // regional model reads below it, trust the higher reading (validation: Bengaluru model 34 vs monitors 93.5).
  const pulse = communityPulse(cond.stations, now.pm25 ?? pm24);
  const groundOverride = pulse?.medianPm25 != null && pulse.medianPm25 > limit && (now.pm25 ?? pm24 ?? 0) <= limit
    ? { medianPm25: pulse.medianPm25, modelPm25: now.pm25 ?? pm24, count: pulse.count, limit }
    : null;
  const outdoorUnhealthy = Boolean(outdoor && (outdoor.best.avg > limit || (now.aqi ?? 0) > (sensitive ? 100 : 150) || groundOverride));
  const tomorrowOutdoorUnhealthy = Boolean(tomorrowOutdoor && tomorrowOutdoor.best.avg > limit);

  let walkSaving = null;
  if (outdoor && !outdoorUnhealthy && outdoor.worst.avg > 0) {
    const ref = Number.isInteger(profile.usualHour)
      ? hours.slice(i0, i0 + 24).find((h) => hourOf(h.t) === profile.usualHour)
      : null;
    const compareAvg = ref?.pm25 ?? outdoor.worst.avg;
    walkSaving = {
      against: ref ? 'usual' : 'worst',
      againstT: ref?.t ?? outdoor.worst.t,
      pct: round((1 - outdoor.best.avg / compareAvg) * 100),
      ugSaved: round(dose(compareAvg - outdoor.best.avg, actLen, 'moderate')),
    };
  }

  const roomVol = Math.min(Math.max(Number(profile.volume) || 35, 10), 200);
  const roomCadr = Math.min(Math.max(Number(profile.cadr) || 0, 0), 1500);
  const indoor = indoorScenarios({
    outdoor: now.pm25 ?? pm24,
    volume: roomVol,
    cadr: roomCadr,
    sources: Array.isArray(profile.sources) ? profile.sources : [],
  });

  let commuteSummary = null;
  if (['car', 'bike', 'auto'].includes(profile.commute) && Number(profile.commuteKm) > 0 && factorsCover(cond.countryCode)) {
    const alt = Number(profile.commuteKm) <= 3 ? 'walk' : 'metro';
    const s = commuteSwap({ km: Number(profile.commuteKm), from: profile.commute, to: alt, ambientPm: now.pm25 ?? pm24 });
    commuteSummary = {
      fromMode: profile.commute,
      toMode: alt,
      km: Number(profile.commuteKm),
      ...s,
    };
  }

  const actions = [];
  const add = (cat, priority, text, why, details = {}) => actions.push({ cat, priority, text, why, ...details });

  if (outdoor) {
    const saving = walkSaving && walkSaving.pct > 0
      ? ` That cuts estimated inhaled PM2.5 by ${walkSaving.pct}% versus ${walkSaving.against === 'usual' ? 'your usual time' : 'the dirtiest estimated daylight slot'}.`
      : '';
    if (outdoorUnhealthy) {
      add('outdoor', 1, `Avoid outdoor exercise today${sensitive ? ', especially for children, older adults or anyone with a breathing condition' : ''}. If you must go out, ${when(outdoor.best.t, now.t)} is the least bad estimated window (≈${outdoor.best.avg} µg/m³).`,
        groundOverride
          ? `Local monitors read higher than the regional model: ${groundOverride.count} nearby OpenAQ monitors have a median of ${formatPm(groundOverride.medianPm25)} µg/m³ versus the model's ${formatPm(groundOverride.modelPm25)} µg/m³. Kohra uses the higher reading, which is above the ${limit} µg/m³ precautionary reference—keep trips brief.`
          : `This ${actLen}h forecast estimate exceeds the EPA 24-hour ${sensitive ? 'Moderate upper bound (35.4' : 'USG upper bound (55.4'} µg/m³), used here as a precautionary reference—keep trips brief.${saving}`, groundOverride ? { groundOverride } : {});
    } else {
      add('outdoor', 1, `Best estimated daylight window: ${when(outdoor.best.t, now.t)} (≈${outdoor.best.avg} µg/m³).`,
        `Lowest-forecast daylight stretch in the regional CAMS model (below the ${limit} µg/m³ 24h reference level), not a guarantee of street-level air.${saving}`);
    }
  } else if (tomorrowOutdoor) {
    if (tomorrowOutdoorUnhealthy) {
      add('outdoor', 1, `No daylight left today; tomorrow’s least bad estimated outdoor window is ${when(tomorrowOutdoor.best.t, now.t)} (≈${tomorrowOutdoor.best.avg} µg/m³), above the EPA 24h reference level.`,
        `This forecast daylight estimate exceeds the EPA 24-hour reference level (${limit} µg/m³), so plan brief, low-effort trips.`);
    } else {
      add('outdoor', 1, `No daylight left today; best estimated outdoor window tomorrow is ${when(tomorrowOutdoor.best.t, now.t)} (≈${tomorrowOutdoor.best.avg} µg/m³).`,
        'Lowest-forecast daylight stretch in tomorrow’s regional CAMS model.');
    }
  }
  if (lids.length) {
    const l = lids[0];
    const endIso = hours[l.end]?.t ?? nextHourIso(hours[l.end - 1].t);
    add('outdoor', 1, `Stay in from ${when(hours[l.start].t, now.t)} until about ${when(endIso, now.t)} if you can.`,
      'The mixing layer drops under 400 m with near-calm wind (<2 m/s), trapping elevated PM2.5 at breathing height.');
  }
  if (vent) {
    add('indoor', 2, `If you need to air the house, do it for 10–15 minutes around ${when(vent.best.t, now.t)}.`,
      vent.best.avg > limit
        ? `That is the lowest-forecast hour (≈${vent.best.avg} µg/m³) but still exceeds the EPA 24h ${sensitive ? 'Moderate upper bound' : 'USG upper bound'} (${limit} µg/m³), so only air out to clear cooking fumes, then shut windows and run a filter.`
        : `Outdoor PM2.5 is forecast lowest then (≈${vent.best.avg} µg/m³), so you clear indoor fumes without pulling in peak smog.`);
  }
  if (b.max > 100 || (sensitive && b.max > 50)) {
    add('outdoor', sensitive ? 1 : 2, 'Wear a well-fitted N95/FFP2 outside, not a cloth or surgical mask.',
      'A sealed N95 filters most fine particles; loose masks leak around the edges.');
  }
  if (profile.heating === 'coal' || profile.heating === 'wood') {
    const out = now.pm25 ?? pm24;
    const withFire = Math.round(indoorPM({ outdoor: out, volume: roomVol, cadr: roomCadr, sourceMgph: SOURCES.coal.mgph }) / 10) * 10;
    const without = Math.round(indoorPM({ outdoor: out, volume: roomVol, cadr: roomCadr }));
    add('home', 1, 'Swap the coal/wood heater for an electric heater or extra layers.',
      `Modelled for a closed ${roomVol} m³ room, it could lift indoor PM2.5 from about ${without} to roughly ${withFire} µg/m³, and its smoke adds to the smog outside.`,
      { pm25WithoutFire: without, pm25WithFire: withFire });
  }
  if (commuteSummary) {
    add('travel', 2, `Try the ${MODES[commuteSummary.toMode].label.toLowerCase()} instead of the ${MODES[commuteSummary.fromMode].label.toLowerCase()}.`,
      `Using approximate Indian-city emission factors (not city-specific measurements), this avoids ${commuteSummary.pmSavedG} g of PM2.5 in your city's air and ${commuteSummary.co2SavedKg} kg of climate-warming CO₂ per month.`);
  }
  if (pulse.nearest) {
    const summary = pulse.count >= 2
      ? `Nearby OpenAQ monitors (${pulse.count} stations, median ${formatPm(pulse.medianPm25)} µg/m³, range ${formatPm(pulse.minPm25)}–${formatPm(pulse.maxPm25)}) vs CAMS model (${formatPm(pulse.camsPm25)} µg/m³).`
      : `Nearest OpenAQ monitor (${pulse.nearest.name}): ${formatPm(pulse.nearest.pm25)} µg/m³ vs CAMS model (${formatPm(pulse.camsPm25)} µg/m³).`;
    add('community', 3, 'Share the Community Pulse and RWA/School advisory with your building or school group, and report open garbage or leaf burning locally.',
      `${summary} Open burning adds sharp local PM2.5 spikes on calm days.`);
  } else {
    add('community', 3, 'Share today’s estimated air window and RWA/School bulletin with your building or school group, and report open garbage or leaf burning locally.',
      'Kohra shows Open-Meteo / Copernicus CAMS model estimates (~40–45 km global, 3-hourly native interpolated to hourly) rather than street-level sensors; open burning adds sharp local PM2.5 spikes at breathing height on calm days.');
  }

  actions.sort((a, b2) => a.priority - b2.priority);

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
    whoMultiple: round(pm24 / 15, 1),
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
    lids: lids.map((l) => ({
      from: hours[l.start].t,
      to: hours[l.end]?.t ?? nextHourIso(hours[l.end - 1].t),
      hours: l.end - l.start,
    })),
    indoor,
    commuteSummary,
    communityPulse: pulse,
    sensitive,
    actions,
  };
}

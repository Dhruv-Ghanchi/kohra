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
/** "07:00 today" / "02:00 tomorrow", relative to the current local hour. */
export const when = (t, nowT) => `${t.slice(11, 16)} ${t.slice(0, 10) === nowT.slice(0, 10) ? 'today' : 'tomorrow'}`;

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

/** Indoor PM2.5 for the four setups people actually choose between. */
export function indoorScenarios({ outdoor, volume, cadr, sources = [] }) {
  const sourceMgph = sources.reduce((s, k) => s + (SOURCES[k]?.mgph ?? 0), 0);
  const base = { outdoor, volume, sourceMgph };
  return [
    { key: 'open', label: 'Windows open', pm: indoorPM({ ...base, ach: 4 }) },
    { key: 'closed', label: 'Windows shut', pm: indoorPM({ ...base, ach: 0.7 }) },
    { key: 'diy', label: 'Shut + DIY box-fan filter', pm: indoorPM({ ...base, ach: 0.7, cadr: 250 }) },
    cadr
      ? { key: 'purifier', label: `Shut + your purifier (${cadr} m³/h)`, pm: indoorPM({ ...base, ach: 0.7, cadr }) }
      : { key: 'purifier', label: 'Shut + a typical purifier (300 m³/h, assumed)', pm: indoorPM({ ...base, ach: 0.7, cadr: 300 }) },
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

const SENSITIVE = (p) => p.kids || p.elderly || p.respiratory;

/** Transport factors are South Asian city estimates; only use them there. */
export const factorsCover = (lat, lon) => lat >= 5 && lat <= 38 && lon >= 60 && lon <= 98;

// US EPA 2024: PM2.5 above 35.4 is unhealthy for sensitive groups, above 55.4 unhealthy for all.
const SENSITIVE_PM = 35.4;
const UNHEALTHY_PM = 55.4;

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
  const vent = windows(hours, { from: i0, to: i0 + 24, len: 1 });
  const lids = lidRanges(hours, i0, i0 + 24);
  const b = band(now.aqi ?? 0);
  const sensitive = SENSITIVE(profile);

  let walkSaving = null;
  if (outdoor && outdoor.worst.avg > 0) {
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

  const actions = [];
  const add = (cat, priority, text, why) => actions.push({ cat, priority, text, why });

  const limit = sensitive ? SENSITIVE_PM : UNHEALTHY_PM;
  const outdoorUnhealthy = Boolean(outdoor && outdoor.best.avg > limit);
  if (outdoor) {
    const saving = walkSaving && walkSaving.pct > 0
      ? ` It cuts what you breathe in by ${walkSaving.pct}% versus ${walkSaving.against === 'usual' ? 'your usual time' : 'the dirtiest daylight slot'}.`
      : '';
    if (outdoorUnhealthy) {
      add('outdoor', 1, `Avoid outdoor exercise today${sensitive ? ', especially for children, older adults or anyone with a breathing condition' : ''}. If you must go out, ${when(outdoor.best.t, now.t)} is the least bad time (≈${outdoor.best.avg} µg/m³).`,
        `Even the cleanest daylight hour is above the ${sensitive ? 'sensitive-group' : 'unhealthy'} level of ${limit} µg/m³, so keep trips short and easy.${saving}`);
    } else {
      add('outdoor', 1, `Do outdoor time at ${when(outdoor.best.t, now.t)} (≈${outdoor.best.avg} µg/m³).`,
        `It is the cleanest daylight slot in the next 24 hours.${saving}`);
    }
  }
  if (lids.length) {
    const l = lids[0];
    add('outdoor', 1, `Stay in from ${when(hours[l.start].t, now.t)} until about ${when((hours[l.end] ?? hours[l.end - 1]).t, now.t)} if you can.`,
      'The mixing layer drops under 400 m with near-calm wind, so smog is trapped at breathing height.');
  }
  if (vent) {
    add('indoor', 2, `If you need to air the house, do it for 10–15 minutes around ${when(vent.best.t, now.t)}.`,
      vent.best.avg > 55
        ? `That is the cleanest forecast hour (≈${vent.best.avg} µg/m³) but still unhealthy, so only air out to clear cooking fumes, then shut windows and run any filter you have.`
        : `Outdoor PM2.5 is lowest then (≈${vent.best.avg} µg/m³), so you clear cooking fumes without pulling in peak smog.`);
  }
  if (b.max > 100 || (sensitive && b.max > 50)) {
    add('outdoor', sensitive ? 1 : 2, 'Wear a well-fitted N95/FFP2 outside, not a cloth or surgical mask.',
      'A sealed N95 filters most fine particles; loose masks leak around the edges.');
  }
  if (profile.heating === 'coal' || profile.heating === 'wood') {
    const out = now.pm25 ?? pm24;
    const withFire = Math.round(indoorPM({ outdoor: out, sourceMgph: SOURCES.coal.mgph }) / 10) * 10;
    const without = Math.round(indoorPM({ outdoor: out }));
    add('home', 1, 'Swap the coal/wood heater for an electric heater or extra layers.',
      `Modelled for a closed 30 m³ room, it could lift indoor PM2.5 from about ${without} to roughly ${withFire} µg/m³, and its smoke adds to the smog outside.`);
  }
  if (['car', 'bike', 'auto'].includes(profile.commute) && Number(profile.commuteKm) > 0 && factorsCover(cond.lat, cond.lon)) {
    const alt = Number(profile.commuteKm) <= 3 ? 'walk' : 'metro';
    const s = commuteSwap({ km: Number(profile.commuteKm), from: profile.commute, to: alt, ambientPm: now.pm25 ?? pm24 });
    add('travel', 2, `Try the ${MODES[alt].label.toLowerCase()} instead of the ${MODES[profile.commute].label.toLowerCase()}.`,
      `Estimated with Indian-city factors, over a month that avoids ${s.pmSavedG} g of PM2.5 in your city's air and ${s.co2SavedKg} kg of climate-warming CO₂.`);
  }
  add('community', 3, 'If you see garbage or leaf burning, report it through your local authority’s complaint channel.',
    'Open burning is a large winter source of PM2.5 and its smoke stays at street level on calm days.');

  actions.sort((a, b2) => a.priority - b2.priority);

  return {
    place: cond.place,
    nowT: now.t,
    aqi: now.aqi,
    band: b,
    pm25: now.pm25,
    pm10: now.pm10,
    no2: now.no2,
    wind: now.wind,
    blh: now.blh,
    temp: now.temp,
    pm24,
    whoMultiple: round(pm24 / 15, 1),
    cigarettes: cigarettes(pm24),
    outdoorUnhealthy,
    peak: { t: peak.t, pm25: peak.pm25 },
    outdoor,
    walkSaving,
    vent,
    lids: lids.map((l) => ({ from: hours[l.start].t, to: hours[l.end - 1].t, hours: l.end - l.start })),
    sensitive,
    actions,
  };
}

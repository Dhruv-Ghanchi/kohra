// Numeric grounding & health-safety text checks. Pure functions, no I/O.
import {
  ACH_WINDOW_OPEN, ACH_WINDOW_SHUT, DEPOSITION_PER_HOUR, DIY_FILTER_CADR,
  MODERATE_UPPER_PM, TYPICAL_PURIFIER_CADR, USG_UPPER_PM, WHO_24H_PM25,
} from '../public/js/engine.js';

// Names, local clock times, and bounded duration phrases stripped before numeric grounding.
const NAMES = /\b(?:K?N95|FFP2|MERV-?13|PM2\.5|PM10|PM1|NO₂|NO2|CO₂|CO2)\b/gi;
const CLOCK = /\b\d{1,2}:\d{2}\b/g;
// Fixed disclosure of the CAMS model grid ("~40–45 km global, 3-hourly"); not a forecast number.
const CAMS_RESOLUTION = /~?\s*40\s*[-–—]\s*45\s*km(?:\s+global)?(?:,\s*3-hourly)?/gi;
const MIN_DURATION = /\b(\d+(?:\.\d+)?)(?:\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?))?\s*(?:-?(?:minutes?|mins?))\b/gi;
const HR_DURATION = /\b(\d+(?:\.\d+)?)(?:\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?))?\s*(?:-?(?:hours?|hrs?|h))\b/gi;
const N95_PCT = /\b(?:K?N95|FFP2|mask|filter)[^.\n]{0,35}?\b95\s*%|\b95\s*%[^.\n]{0,35}?(?:K?N95|FFP2|mask|filter)\b/gi;
const CIG_22 = /\b22\s*(?:µg\/m³|ug\/m3)?[^.\n]{0,30}?(?:cigarette|smok)/gi;

// Number tokens. Global regexes here are only used with matchAll()/match(), which never
// share lastIndex state between calls.
const NUMBER_STRING = /-?\d+(?:\.\d+)?/g;
const NUMBER_TOKEN = /(\d+(?:\.\d+)?)\s*(%|percent)?/gi;
const PERCENT_TOKEN = /(\d+(?:\.\d+)?)\s*(%|percent)/gi;
const PM_TOKEN = /(\d+(?:\.\d+)?)\s*(?:µg\/m³|ug\/m3)(?!\w)/gi;
const CADR_TOKEN = /(\d+(?:\.\d+)?)\s*(?:m³\/h|m3\/h|m\^3\/h)\b/gi;
const ACH_TOKEN = /(\d+(?:\.\d+)?)\s*(?:h\s*(?:\^\s*)?-1|h⁻¹|h-¹|air changes? per hour|ACH\b)/gi;
const AQI_TOKEN = /\b(?:US\s+)?AQI\s*(?:of|is|:|threshold|limit|level)?\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:US\s+)?AQI\b/gi;
const AQI_WORD = /\bAQI\b/gi;
const PERCENT_PATH = /(?:pct|percent|percentage)/i;

// Commute wording: emission totals must say "per month", dose changes "per trip".
const EMISSION_UNIT = String.raw`(?:(?:kg|kilograms?)\s*(?:of\s+)?(?:CO2|CO₂)|(?:g|grams?)\s*(?:of\s+)?(?:PM2\.5|PM|particulate))`;
const EMISSION_MENTION = new RegExp(String.raw`\b${EMISSION_UNIT}\b`, 'i');
const EMISSION_AMOUNT = new RegExp(String.raw`\b\d+(?:\.\d+)?\s*${EMISSION_UNIT}\b`, 'i');
const MONTHLY = /\b(?:per\s+month|monthly|each\s+month)\b/i;
const PER_TRIP = /\b(?:per\s+trip|each\s+trip|per\s+commute|each\s+commute)\b/i;
const DOSE_PERCENT = /\b(?:dose|exposure)\b[^.!?;]{0,50}\b\d+(?:\.\d+)?\s*(?:%|percent)|\b\d+(?:\.\d+)?\s*(?:%|percent)[^.!?;]{0,50}\b(?:dose|exposure)\b/i;
const COMMUTE_WORD = /\b(?:commute|car|metro|bus|bike|auto|trip)\b/i;

// Indoor-room wording.
const INDOOR_WORD = /\b(?:indoor|indoors|room|purifier|box-fan|diy|ventilation|cadr|air[- ]changes?)\b/i;
const FROM_OPEN = /\b(?:from|compared\s+(?:with|to)|relative\s+to|versus|vs\.?)\s+(?:the\s+)?(?:open(?:[-\s]+windows?)?|windows?\s+open)\b/i;
const FROM_SHUT = /\b(?:from|compared\s+(?:with|to)|relative\s+to|versus|vs\.?)\s+(?:the\s+)?(?:closed|shut|windows?\s+(?:shut|closed))\b/i;
const DIY_WORD = /\b(?:diy|home[- ]made|box[- ]fan|fan filter)\b/i;
const PURIFIER_WORD = /\b(?:purifier|air cleaner)\b/i;
const OUTDOOR_BEFORE = /\b(?:outdoor|outside|ambient|forecast|street)\b[^,;]{0,30}$/i;
const MEASURED = /\bmeasured\s+(?:effect|output|performance|concentration|PM2\.5)\b/i;
const NOT_MEASURED = /\b(?:not|no|never|isn't|aren't|wasn't|weren't)\b[^.!?;]{0,24}\b(?:measured|measurement|sensor|reading)\b/i;

// Health-advice wording (contradictoryHealthAdvice).
const TOMORROW = /\b(?:tomorrow|the\s+next\s+day)\b/i;
const CLAUSE_SPLIT = /[.!?\n;]+|\b(?:and|but|however|though|although|yet)\b/gi;
const LOW_LABEL = /\b(?:low[- ]pollution|clean\s+(?:air|daylight|window|hour)|safe\s+(?:window|hour|time\s+to\s+go))\b/i;
const LOW_LABEL_NEGATED = /\b(?:not|no|never|isn't|is\s+not)\s+(?:a\s+)?(?:low[- ]pollution|clean|safe)\b/i;
const OUTDOOR_ACTIVITY = /\b(?:outdoor\s+(?:play|exercise|walk(?:s|ing)?|activit(?:y|ies)|outing|time)|play(?:ing)?\s+(?:outside|outdoors)|(?:walk|run|jog|exercise|play)(?:ing)?\s+(?:outside|outdoors)|(?:spend|have)\s+time\s+(?:outside|outdoors)|(?:go|head|step|take)\s+outside|(?:take|bring|send)\s+(?:the\s+)?(?:children|kids|family)\s+(?:outside|outdoors)|(?:walk|play|exercise|run|jog)\s+in\s+(?:the\s+)?(?:park|garden|playground))\b/i;
const REVERSED_PROHIBITION = /\b(?:do\s+not|don't|never|cannot|can't)\s+avoid\b/i;
const DISCOURAGING = [
  /\b(?:avoid|cancel|postpone|skip|forgo|do\s+not|don't|cannot|can't|should\s+not|shouldn't|must\s+not|never|no)\b.{0,20}\b(?:outdoor\s+(?:play|exercise|walk(?:s|ing)?|activit(?:y|ies)|outing)|play(?:ing)?\s+(?:outside|outdoors)|(?:walk|run|jog|exercise|play)(?:ing)?\s+(?:outside|outdoors)|go\s+outside)\b/i,
  /\b(?:outdoor\s+(?:play|exercise|walk(?:s|ing)?|activit(?:y|ies)|outing)|play(?:ing)?\s+(?:outside|outdoors)|(?:walk|run|jog|exercise|play)(?:ing)?\s+(?:outside|outdoors)|go\s+outside)\b.{0,35}\b(?:not\s+(?:safe|recommended|advised|okay|ok)|isn't\s+(?:safe|recommended|advised|okay|ok)|should\s+not\s+be|must\s+not\s+be|unsafe|discouraged|should\s+be\s+avoided)\b/i,
  /\b(?:not\s+safe|unsafe|not\s+recommended|not\s+advised|discouraged)\b.{0,35}\b(?:outdoor|outside|outdoors|walk|play|exercise)\b/i,
];

const PM_CLAIM_FIELDS = [
  'pm25', 'pm24', 'bestWindowPm25', 'openPm', 'shutPm', 'diyPm',
  'purifierPm', 'pm25WithFire', 'pm25WithoutFire', 'nearestPm25',
  'medianPm25', 'minPm25', 'maxPm25', 'camsPm25',
];
const PROFILE_NUMBER_FIELDS = ['commuteKm', 'usualHour', 'volume', 'cadr', 'activityHours'];

function allowedDurationSets(facts, profile) {
  const hrs = new Set([1, 2, 3, 24, 48]);
  if (typeof profile?.activityHours === 'number') hrs.add(profile.activityHours);
  if (Array.isArray(facts?.lids)) {
    for (const l of facts.lids) if (typeof l?.hours === 'number') hrs.add(l.hours);
  }
  if (typeof facts?.claims?.inversion_lid?.hours === 'number') hrs.add(facts.claims.inversion_lid.hours);
  const mins = new Set([5, 10, 15, 20, 30]);
  return { hrs, mins };
}

function stripValidDurations(text, facts, profile) {
  const { hrs, mins } = allowedDurationSets(facts, profile);
  const stripIfAllowed = (allowed) => (full, a, b) => {
    const nums = [Number(a), ...(b ? [Number(b)] : [])];
    return nums.every((n) => allowed.has(n)) ? ' ' : full;
  };
  return text.replace(MIN_DURATION, stripIfAllowed(mins)).replace(HR_DURATION, stripIfAllowed(hrs));
}

/** Removes names, clock times, fixed disclosures and allowed durations so only claim numbers remain. */
function scrubForGrounding(text, facts, profile) {
  const scrubbed = normalizeChars(text)
    .replace(N95_PCT, ' ')
    .replace(CIG_22, ' ')
    .replace(NAMES, ' ')
    .replace(CLOCK, ' ')
    .replace(CAMS_RESOLUTION, ' ');
  return stripValidDurations(scrubbed, facts, profile);
}

/** Detects contradictory affirmative OR imperative discretionary outdoor walk/play/exercise advice when air is unhealthy. */
export function contradictoryHealthAdvice(text, facts) {
  const aqi = facts?.usAqi ?? facts?.aqi ?? 0;
  const normalized = normalizeChars(text);
  const tomorrowUnhealthy = facts?.tomorrowOutdoorUnhealthy && TOMORROW.test(normalized);
  if (!facts?.outdoorUnhealthy && !tomorrowUnhealthy && aqi <= 150) return false;
  for (const clause of normalized.split(CLAUSE_SPLIT)) {
    if (LOW_LABEL.test(clause) && !LOW_LABEL_NEGATED.test(clause)) return true;
    if (!OUTDOOR_ACTIVITY.test(clause)) continue;
    const reversesProhibition = REVERSED_PROHIBITION.test(clause);
    const discouraged = !reversesProhibition && DISCOURAGING.some((re) => re.test(clause));
    if (!discouraged) return true;
  }
  return false;
}

function addTo(set, n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return;
  set.add(n);
  set.add(Math.round(n));
  set.add(Math.round(n * 10) / 10);
  set.add(Math.abs(n));
}

function numberSet(values) {
  const set = new Set();
  for (const v of values) addTo(set, v);
  return set;
}

const isAllowed = (set, n) => set.has(n) || set.has(Math.round(n));

/** Numbers in `text` (optionally %-suffixed) that are not in the matching allowed set. */
function ungroundedTokens(text, plain, percents) {
  const out = [];
  for (const m of text.matchAll(NUMBER_TOKEN)) {
    const n = Number(m[1]);
    if (!isAllowed(m[2] ? percents : plain, n)) out.push(n);
  }
  return out;
}

export function normalizeChars(text) {
  return String(text)
    .replace(/\u202f|\u00a0/g, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-');
}

export function stripMarkdown(text) {
  return normalizeChars(text)
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/^\s*#{1,4}\s+/gm, '')
    .trim();
}

/** Every number found anywhere in FACTS/PROFILE, plus the subset found under percentage fields. */
function factNumbers(facts, profile) {
  const ok = new Set();
  const percentages = new Set();
  const take = (n, path) => {
    addTo(ok, n);
    if (PERCENT_PATH.test(path)) addTo(percentages, n);
  };
  const walk = (v, path = []) => {
    const joined = path.join('.');
    if (joined.endsWith('cigarette24hPm25')) return; // 22 is only allowed in cigarette context
    if (typeof v === 'number') take(v, joined);
    else if (typeof v === 'string') for (const x of v.match(NUMBER_STRING) ?? []) take(Number(x), joined);
    else if (v && typeof v === 'object') for (const [key, value] of Object.entries(v)) walk(value, [...path, key]);
  };
  walk(facts);
  if (profile && typeof profile === 'object') walk(profile, ['profile']);
  return { ok, percentages };
}

// Fact paths holding PM2.5-like concentrations (µg/m³) the answer may quote.
const PM_FACT_PATHS = [
  'pm25', 'pm10', 'no2', 'pm24',
  'outdoor.best.avg', 'outdoor.worst.avg', 'tomorrowOutdoor.best.avg', 'tomorrowOutdoor.worst.avg',
  'vent.best.avg', 'vent.worst.avg', 'peak.pm25', 'walkSaving.ugSaved',
  'communityPulse.nearest.pm25', 'communityPulse.medianPm25', 'communityPulse.minPm25', 'communityPulse.maxPm25',
  'claims.indoor_room.openPm', 'claims.indoor_room.shutPm', 'claims.indoor_room.diyPm', 'claims.indoor_room.purifierPm',
  'referenceLimits.who24hPm25',
].map((path) => path.split('.'));

const factAt = (facts, path) => path.reduce((value, key) => value?.[key], facts);

/** PM2.5-like concentrations (µg/m³) the answer may quote. */
function pmValues(facts) {
  const set = numberSet([
    ...PM_FACT_PATHS.map((path) => factAt(facts, path)),
    MODERATE_UPPER_PM, USG_UPPER_PM, WHO_24H_PM25,
  ]);
  for (const claim of Object.values(facts.claims ?? {})) {
    for (const field of PM_CLAIM_FIELDS) addTo(set, claim?.[field]);
  }
  for (const s of facts.engineSuggestions ?? []) {
    for (const x of String(s).match(NUMBER_STRING) ?? []) addTo(set, Number(x));
  }
  return set;
}

/** Unit-specific checks: a number next to a unit must match a fact of that same unit. */
function unitChecksFor(facts, profile) {
  if (!facts || typeof facts !== 'object') return [];
  const checks = [];
  const aqi = facts.usAqi ?? facts.aqi;
  if (aqi != null) checks.push({ re: AQI_TOKEN, set: numberSet([aqi, 50, 100, 150, 200, 300]) });
  if (facts.cigarettes != null) checks.push({ re: /(\d+(?:\.\d+)?)\s*cigarettes?\b/gi, set: numberSet([facts.cigarettes, 1]) });
  if (facts.wind != null) checks.push({ re: /(\d+(?:\.\d+)?)\s*m\s*\/\s*s\b/gi, set: numberSet([facts.wind, 2]) });
  const cs = facts.claims?.commute_swap;
  if (cs) {
    if (cs.co2SavedKg != null) checks.push({ re: /(\d+(?:\.\d+)?)\s*(?:kg|kilograms?)\s*(?:of\s+)?(?:CO2|CO₂)\b/gi, set: numberSet([cs.co2SavedKg]) });
    if (cs.pmSavedG != null) checks.push({ re: /(\d+(?:\.\d+)?)\s*(?:g|grams?)\s*(?:of\s+)?(?:PM2\.5|PM|particulate)\b/gi, set: numberSet([cs.pmSavedG]) });
    if (cs.km != null) checks.push({ re: /(\d+(?:\.\d+)?)\s*(?:km|kilometers?|kilometres?)\b/gi, set: numberSet([cs.km, profile?.commuteKm, facts.communityPulse?.nearest?.distanceKm]) });
  }
  if (facts.pm25 != null || facts.pm24 != null) checks.push({ re: PM_TOKEN, set: pmValues(facts) });
  return checks;
}

/** Period and label rules: monthly emission totals, per-trip dose changes, "US AQI". */
function labellingIssues(normalized, facts) {
  const issues = [];
  if (facts?.claims?.commute_swap) {
    if (EMISSION_AMOUNT.test(normalized) && !MONTHLY.test(normalized)) {
      issues.push('commute emission totals must be labelled per month');
    }
    const mentionsCommuteImpact = COMMUTE_WORD.test(normalized) || EMISSION_AMOUNT.test(normalized);
    if (mentionsCommuteImpact && DOSE_PERCENT.test(normalized) && !PER_TRIP.test(normalized)) {
      issues.push('commute dose changes must be labelled per trip');
    }
  }
  const hasUnlabelledAqi = [...normalized.matchAll(AQI_WORD)].some((m) =>
    !/\bUS\s$/i.test(normalized.slice(Math.max(0, m.index - 3), m.index)));
  if (hasUnlabelledAqi) issues.push('AQI must be labelled US AQI');
  return issues;
}

/** The modelled indoor values for a sentence that names a DIY filter, a purifier, or neither. */
function indoorTargets(sentence, room) {
  if (DIY_WORD.test(sentence)) return [room.diyPm];
  if (PURIFIER_WORD.test(sentence)) return [room.purifierPm];
  return [room.diyPm, room.purifierPm];
}

/** A "% lower than open/shut windows" claim must equal the reduction the room model computed. */
function baselineIssues(sentence, room) {
  const fromOpen = FROM_OPEN.test(sentence);
  if (!fromOpen && !FROM_SHUT.test(sentence)) return [];
  const baseline = fromOpen ? room.openPm : room.shutPm;
  const expected = new Set(indoorTargets(sentence, room)
    .filter((target) => Number.isFinite(baseline) && Number.isFinite(target) && baseline > 0)
    .map((target) => Math.round((1 - target / baseline) * 100)));
  return [...sentence.matchAll(PERCENT_TOKEN)]
    .filter((m) => !expected.has(Number(m[1])))
    .map(() => 'indoor percentage baseline mismatch');
}

function indoorSentenceIssues(sentence, room, allowed) {
  const issues = baselineIssues(sentence, room);
  for (const m of sentence.matchAll(PM_TOKEN)) {
    const n = Number(m[1]);
    const explicitlyOutdoor = OUTDOOR_BEFORE.test(sentence.slice(Math.max(0, m.index - 40), m.index));
    if (!explicitlyOutdoor && !isAllowed(allowed.pm, n)) issues.push(`indoor PM2.5 value ${n} is not in indoor_room claims`);
  }
  for (const m of sentence.matchAll(CADR_TOKEN)) {
    const n = Number(m[1]);
    if (!isAllowed(allowed.cadr, n)) issues.push(`indoor CADR ${n} is not in indoor_room claims`);
  }
  for (const m of sentence.matchAll(ACH_TOKEN)) {
    const n = Number(m[1]);
    if (!isAllowed(allowed.ach, n)) issues.push(`indoor air-change rate ${n} is not in indoor_room claims`);
  }
  if (MEASURED.test(sentence) && !NOT_MEASURED.test(sentence)) issues.push('indoor model estimate described as measured');
  return issues;
}

/**
 * Indoor sentences must quote the indoor model, not outdoor figures: percentages must be
 * indoor reductions (not the outdoor walk saving), and PM/CADR/ACH values must be the room's.
 */
function indoorIssues(cleaned, normalized, facts) {
  const room = facts?.claims?.indoor_room;
  if (!room) return [];
  const heating = facts.claims.indoor_heating;
  const allowed = {
    percents: numberSet(room.pcts ?? []),
    pm: numberSet([room.openPm, room.shutPm, room.diyPm, room.purifierPm, heating?.pm25WithoutFire, heating?.pm25WithFire]),
    cadr: numberSet([room.cadr, DIY_FILTER_CADR, TYPICAL_PURIFIER_CADR]),
    ach: numberSet([room.windowOpenAch ?? ACH_WINDOW_OPEN, room.windowClosedAch ?? ACH_WINDOW_SHUT, room.depositionPerHour ?? DEPOSITION_PER_HOUR]),
  };
  const issues = [];
  for (const sentence of cleaned.split(/[.!?\n;]+/)) {
    if (!INDOOR_WORD.test(sentence)) continue;
    for (const m of sentence.matchAll(PERCENT_TOKEN)) {
      const pct = Number(m[1]);
      if (!isAllowed(allowed.percents, pct)) issues.push(pct);
    }
  }
  for (const sentence of normalized.split(/(?<=[.!?])\s+|\n+|;/)) {
    if (INDOOR_WORD.test(sentence)) issues.push(...indoorSentenceIssues(sentence, room, allowed));
  }
  return issues;
}

/**
 * Figures in `text` that FACTS/PROFILE do not contain, plus cross-metric unit & context checks
 * (for example, catching an AQI value presented as µg/m³ or a walk-% applied to indoor air).
 */
export function unsupportedNumbers(text, facts, profile = null) {
  const { ok, percentages } = factNumbers(facts, profile);
  const normalized = normalizeChars(text);
  const cleaned = scrubForGrounding(normalized, facts, profile);
  const bad = ungroundedTokens(cleaned, ok, percentages);
  for (const { re, set } of unitChecksFor(facts, profile)) {
    for (const m of cleaned.matchAll(re)) {
      const n = Number(m[1] ?? m[2]);
      if (!isAllowed(set, n)) bad.push(n);
    }
  }
  bad.push(...labellingIssues(normalized, facts), ...indoorIssues(cleaned, normalized, facts));
  return [...new Set(bad)];
}

/** Allowed plain numbers and percentages for one claim, including the user's own profile numbers. */
function claimNumbers(claim, profileNums) {
  const plain = new Set(profileNums);
  for (const n of claim.nums ?? []) addTo(plain, n);
  return { plain, percents: numberSet(claim.pcts ?? []) };
}

/** Validates the summary and each structured plan step strictly against FACTS.claims. */
export function unsupportedStepClaims(parsedPlan, facts, profile) {
  const claims = facts?.claims;
  if (!claims || !Object.keys(claims).length) return [];
  const profileNums = numberSet(PROFILE_NUMBER_FIELDS
    .map((k) => profile?.[k])
    .filter((v) => typeof v === 'number'));
  const check = (text, claim, label) => {
    const { plain, percents } = claimNumbers(claim, profileNums);
    return ungroundedTokens(scrubForGrounding(text, facts, profile), plain, percents).map((n) => `${label}:${n}`);
  };

  const issues = claims.summary ? check(parsedPlan.summary, claims.summary, 'summary') : [];
  for (const step of parsedPlan.steps) {
    if (!step.factId || !Object.hasOwn(claims, step.factId) || step.factId === 'summary') {
      issues.push(`unknown factId:${step.factId ?? 'missing'}`);
      continue;
    }
    const stepText = `${step.action} ${step.impact}`;
    issues.push(...check(stepText, claims[step.factId], step.factId));
    if (step.factId !== 'commute_swap') continue;
    if (EMISSION_MENTION.test(stepText) && !MONTHLY.test(stepText)) issues.push('commute_swap:missing monthly period');
    if (DOSE_PERCENT.test(stepText) && !PER_TRIP.test(stepText)) issues.push('commute_swap:missing per-trip dose period');
  }
  return [...new Set(issues)];
}

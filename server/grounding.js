// Numeric grounding & health-safety text checks. Pure functions, no I/O.

// Names, local clock times, and bounded duration phrases stripped before numeric grounding.
const NAMES = /\b(?:K?N95|FFP2|MERV-?13|PM2\.5|PM10|PM1|NO₂|NO2|CO₂|CO2)\b/gi;
const CLOCK = /\b\d{1,2}:\d{2}\b/g;
// Fixed disclosure of the CAMS model grid ("~40–45 km global, 3-hourly"); not a forecast number.
const CAMS_RESOLUTION = /~?\s*40\s*[-–—]\s*45\s*km(?:\s+global)?(?:,\s*3-hourly)?/gi;
const MIN_DURATION = /\b(\d+(?:\.\d+)?)(?:\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?))?\s*(?:-?(?:minutes?|mins?))\b/gi;
const HR_DURATION = /\b(\d+(?:\.\d+)?)(?:\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?))?\s*(?:-?(?:hours?|hrs?|h))\b/gi;
const N95_PCT = /\b(?:K?N95|FFP2|mask|filter)[^.\n]{0,35}?\b95\s*%|\b95\s*%[^.\n]{0,35}?(?:K?N95|FFP2|mask|filter)\b/gi;
const CIG_22 = /\b22\s*(?:µg\/m³|ug\/m3)?[^.\n]{0,30}?(?:cigarette|smok)/gi;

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
  return text
    .replace(MIN_DURATION, (full, a, b) => {
      const nums = [Number(a), ...(b ? [Number(b)] : [])];
      return nums.every((n) => mins.has(n)) ? ' ' : full;
    })
    .replace(HR_DURATION, (full, a, b) => {
      const nums = [Number(a), ...(b ? [Number(b)] : [])];
      return nums.every((n) => hrs.has(n)) ? ' ' : full;
    });
}

/** Detects contradictory affirmative OR imperative discretionary outdoor walk/play/exercise advice when air is unhealthy. */
export function contradictoryHealthAdvice(text, facts) {
  const aqi = facts?.usAqi ?? facts?.aqi ?? 0;
  const normalized = normalizeChars(text);
  const tomorrowUnhealthy = facts?.tomorrowOutdoorUnhealthy
    && /\b(?:tomorrow|the\s+next\s+day)\b/i.test(normalized);
  if (!facts?.outdoorUnhealthy && !tomorrowUnhealthy && aqi <= 150) return false;
  const clauses = normalized.split(/[.!?\n;]+|\b(?:and|but|however|though|although|yet)\b/gi);
  for (const clause of clauses) {
    const lowLabel = /\b(?:low[- ]pollution|clean\s+(?:air|daylight|window|hour)|safe\s+(?:window|hour|time\s+to\s+go))\b/i;
    if (lowLabel.test(clause) && !/\b(?:not|no|never|isn't|is\s+not)\s+(?:a\s+)?(?:low[- ]pollution|clean|safe)\b/i.test(clause)) return true;

    const activity = /\b(?:outdoor\s+(?:play|exercise|walk(?:s|ing)?|activit(?:y|ies)|outing|time)|play(?:ing)?\s+(?:outside|outdoors)|(?:walk|run|jog|exercise|play)(?:ing)?\s+(?:outside|outdoors)|(?:spend|have)\s+time\s+(?:outside|outdoors)|(?:go|head|step|take)\s+outside|(?:take|bring|send)\s+(?:the\s+)?(?:children|kids|family)\s+(?:outside|outdoors)|(?:walk|play|exercise|run|jog)\s+in\s+(?:the\s+)?(?:park|garden|playground))\b/i;
    if (!activity.test(clause)) continue;

    const reversesProhibition = /\b(?:do\s+not|don't|never|cannot|can't)\s+avoid\b/i.test(clause);
    const discouraged = !reversesProhibition && (
      /\b(?:avoid|cancel|postpone|skip|forgo|do\s+not|don't|cannot|can't|should\s+not|shouldn't|must\s+not|never|no)\b.{0,20}\b(?:outdoor\s+(?:play|exercise|walk(?:s|ing)?|activit(?:y|ies)|outing)|play(?:ing)?\s+(?:outside|outdoors)|(?:walk|run|jog|exercise|play)(?:ing)?\s+(?:outside|outdoors)|go\s+outside)\b/i.test(clause)
      || /\b(?:outdoor\s+(?:play|exercise|walk(?:s|ing)?|activit(?:y|ies)|outing)|play(?:ing)?\s+(?:outside|outdoors)|(?:walk|run|jog|exercise|play)(?:ing)?\s+(?:outside|outdoors)|go\s+outside)\b.{0,35}\b(?:not\s+(?:safe|recommended|advised|okay|ok)|isn't\s+(?:safe|recommended|advised|okay|ok)|should\s+not\s+be|must\s+not\s+be|unsafe|discouraged|should\s+be\s+avoided)\b/i.test(clause)
      || /\b(?:not\s+safe|unsafe|not\s+recommended|not\s+advised|discouraged)\b.{0,35}\b(?:outdoor|outside|outdoors|walk|play|exercise)\b/i.test(clause)
    );
    if (reversesProhibition || !discouraged) return true;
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

/**
 * Figures in `text` that FACTS/PROFILE do not contain, plus cross-metric unit & context checks
 * (for example, catching an AQI value presented as µg/m³ or a walk-% applied to indoor air).
 */
export function unsupportedNumbers(text, facts, profile = null) {
  const ok = new Set();
  const percentages = new Set();
  const walk = (v, path = []) => {
    const joined = path.join('.');
    if (joined.endsWith('cigarette24hPm25')) return; // 22 is only allowed in cigarette context
    if (typeof v === 'number') {
      addTo(ok, v);
      if (/(?:pct|percent|percentage)/i.test(joined)) addTo(percentages, v);
    } else if (typeof v === 'string') {
      (v.match(/-?\d+(?:\.\d+)?/g) ?? []).forEach((x) => {
        const n = Number(x);
        addTo(ok, n);
        if (/(?:pct|percent|percentage)/i.test(joined)) addTo(percentages, n);
      });
    } else if (v && typeof v === 'object') {
      Object.entries(v).forEach(([key, value]) => walk(value, [...path, key]));
    }
  };
  walk(facts);
  if (profile && typeof profile === 'object') walk(profile, ['profile']);

  // Build unit-specific sets when those structured fields exist in facts.
  const unitChecks = [];
  const collectNums = (vals) => {
    const s = new Set();
    for (const v of vals) addTo(s, v);
    return s;
  };
  if (facts && typeof facts === 'object') {
    const aqiVal = facts.usAqi ?? facts.aqi;
    if (aqiVal != null) {
      unitChecks.push({
        re: /\b(?:US\s+)?AQI\s*(?:of|is|:|threshold|limit|level)?\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:US\s+)?AQI\b/gi,
        set: collectNums([aqiVal, 50, 100, 150, 200, 300]),
      });
    }
    if (facts.cigarettes != null) {
      unitChecks.push({ re: /(\d+(?:\.\d+)?)\s*cigarettes?\b/gi, set: collectNums([facts.cigarettes, 1]) });
    }
    if (facts.wind != null) {
      unitChecks.push({ re: /(\d+(?:\.\d+)?)\s*m\s*\/\s*s\b/gi, set: collectNums([facts.wind, 2]) });
    }
    if (facts.claims?.commute_swap) {
      const cs = facts.claims.commute_swap;
      if (cs.co2SavedKg != null) unitChecks.push({ re: /(\d+(?:\.\d+)?)\s*(?:kg|kilograms?)\s*(?:of\s+)?(?:CO2|CO₂)\b/gi, set: collectNums([cs.co2SavedKg]) });
      if (cs.pmSavedG != null) unitChecks.push({ re: /(\d+(?:\.\d+)?)\s*(?:g|grams?)\s*(?:of\s+)?(?:PM2\.5|PM|particulate)\b/gi, set: collectNums([cs.pmSavedG]) });
      if (cs.km != null) unitChecks.push({ re: /(\d+(?:\.\d+)?)\s*(?:km|kilometers?|kilometres?)\b/gi, set: collectNums([cs.km, profile?.commuteKm, facts.communityPulse?.nearest?.distanceKm]) });
    }
    if (facts.pm25 != null || facts.pm24 != null) {
      const pmSet = collectNums([
        facts.pm25, facts.pm10, facts.no2, facts.pm24,
        facts.outdoor?.best?.avg, facts.outdoor?.worst?.avg,
        facts.tomorrowOutdoor?.best?.avg, facts.tomorrowOutdoor?.worst?.avg,
        facts.vent?.best?.avg, facts.vent?.worst?.avg,
        facts.peak?.pm25, facts.walkSaving?.ugSaved,
        facts.communityPulse?.nearest?.pm25, facts.communityPulse?.medianPm25,
        facts.communityPulse?.minPm25, facts.communityPulse?.maxPm25,
        facts.claims?.indoor_room?.openPm, facts.claims?.indoor_room?.shutPm,
        facts.claims?.indoor_room?.diyPm, facts.claims?.indoor_room?.purifierPm,
        facts.referenceLimits?.who24hPm25,
        35.4, 55.4, 15,
      ]);
      const pmClaimFields = [
        'pm25', 'pm24', 'bestWindowPm25', 'openPm', 'shutPm', 'diyPm',
        'purifierPm', 'pm25WithFire', 'pm25WithoutFire', 'nearestPm25',
        'medianPm25', 'minPm25', 'maxPm25', 'camsPm25',
      ];
      for (const claim of Object.values(facts.claims ?? {})) {
        for (const field of pmClaimFields) addTo(pmSet, claim?.[field]);
      }
      for (const s of facts.engineSuggestions ?? []) {
        for (const x of String(s).match(/-?\d+(?:\.\d+)?/g) ?? []) addTo(pmSet, Number(x));
      }
      unitChecks.push({ re: /(\d+(?:\.\d+)?)\s*(?:µg\/m³|ug\/m3)(?!\w)/gi, set: pmSet });
    }
  }

  const bad = [];
  const normalized = normalizeChars(text);
  const cleaned = stripValidDurations(
    normalized
      .replace(N95_PCT, ' ')
      .replace(CIG_22, ' ')
      .replace(NAMES, ' ')
      .replace(CLOCK, ' ')
      .replace(CAMS_RESOLUTION, ' '),
    facts,
    profile,
  );

  for (const m of cleaned.matchAll(/(\d+(?:\.\d+)?)\s*(%|percent)?/gi)) {
    const n = Number(m[1]);
    const allowed = m[2] ? percentages : ok;
    if (!allowed.has(n) && !allowed.has(Math.round(n))) bad.push(n);
  }
  for (const { re, set } of unitChecks) {
    for (const m of cleaned.matchAll(re)) {
      const n = Number(m[1] ?? m[2]);
      if (!set.has(n) && !set.has(Math.round(n))) bad.push(n);
    }
  }
  if (facts?.claims?.commute_swap
    && /\b\d+(?:\.\d+)?\s*(?:(?:kg|kilograms?)\s*(?:of\s+)?(?:CO2|CO₂)|(?:g|grams?)\s*(?:of\s+)?(?:PM2\.5|PM|particulate))\b/i.test(normalized)
    && !/\b(?:per\s+month|monthly|each\s+month)\b/i.test(normalized)) {
    bad.push('commute emission totals must be labelled per month');
  }
  const mentionsCommuteImpact = /\b(?:commute|car|metro|bus|bike|auto|trip)\b/i.test(normalized)
    || /\b\d+(?:\.\d+)?\s*(?:(?:kg|kilograms?)\s*(?:of\s+)?(?:CO2|CO₂)|(?:g|grams?)\s*(?:of\s+)?(?:PM2\.5|PM|particulate))\b/i.test(normalized);
  if (facts?.claims?.commute_swap && mentionsCommuteImpact
    && /\b(?:dose|exposure)\b[^.!?;]{0,50}\b\d+(?:\.\d+)?\s*(?:%|percent)|\b\d+(?:\.\d+)?\s*(?:%|percent)[^.!?;]{0,50}\b(?:dose|exposure)\b/i.test(normalized)
    && !/\b(?:per\s+trip|each\s+trip|per\s+commute|each\s+commute)\b/i.test(normalized)) {
    bad.push('commute dose changes must be labelled per trip');
  }
  const hasUnlabelledAqi = [...normalized.matchAll(/\bAQI\b/gi)].some((m) =>
    !/\bUS\s$/i.test(normalized.slice(Math.max(0, m.index - 3), m.index)));
  if (hasUnlabelledAqi) {
    bad.push('AQI must be labelled US AQI');
  }

  // Context check: indoor sentences with a % must match indoor reduction %, not outdoor walkSaving %.
  const room = facts?.claims?.indoor_room;
  if (room) {
    const indoorAllowed = collectNums(room.pcts ?? []);
    const indoorPm = collectNums([
      room.openPm, room.shutPm, room.diyPm, room.purifierPm,
      facts.claims.indoor_heating?.pm25WithoutFire, facts.claims.indoor_heating?.pm25WithFire,
    ]);
    const cadr = collectNums([room.cadr, 250, 300]);
    const ach = collectNums([room.windowOpenAch ?? 4, room.windowClosedAch ?? 0.7, room.depositionPerHour ?? 0.2]);
    for (const sentence of cleaned.split(/[.!?\n;]+/)) {
      if (/\b(?:indoor|indoors|room|purifier|box-fan|diy|ventilation|cadr|air[- ]changes?)\b/i.test(sentence)) {
        for (const m of sentence.matchAll(/(\d+(?:\.\d+)?)\s*(%|percent)/gi)) {
          const pct = Number(m[1]);
          if (!indoorAllowed.has(pct) && !indoorAllowed.has(Math.round(pct))) bad.push(pct);
        }
      }
    }

    for (const sentence of normalized.split(/(?<=[.!?])\s+|\n+|;/)) {
      if (/\b(?:indoor|indoors|room|purifier|box-fan|diy|ventilation|cadr|air[- ]changes?)\b/i.test(sentence)) {
        const openBaseline = /\b(?:from|compared\s+(?:with|to)|relative\s+to|versus|vs\.?)\s+(?:the\s+)?(?:open(?:[-\s]+windows?)?|windows?\s+open)\b/i.test(sentence);
        const shutBaseline = /\b(?:from|compared\s+(?:with|to)|relative\s+to|versus|vs\.?)\s+(?:the\s+)?(?:closed|shut|windows?\s+(?:shut|closed))\b/i.test(sentence);
        if (openBaseline || shutBaseline) {
          const baseline = openBaseline ? room.openPm : room.shutPm;
          const targets = /\b(?:diy|home[- ]made|box[- ]fan|fan filter)\b/i.test(sentence)
            ? [room.diyPm]
            : /\b(?:purifier|air cleaner)\b/i.test(sentence)
              ? [room.purifierPm]
              : [room.diyPm, room.purifierPm];
          const expected = new Set(targets
            .filter((target) => Number.isFinite(baseline) && Number.isFinite(target) && baseline > 0)
            .map((target) => Math.round((1 - target / baseline) * 100)));
          for (const m of sentence.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|percent)/gi)) {
            if (!expected.has(Number(m[1]))) bad.push('indoor percentage baseline mismatch');
          }
        }

        for (const m of sentence.matchAll(/(\d+(?:\.\d+)?)\s*(?:µg\/m³|ug\/m3)(?!\w)/gi)) {
          const n = Number(m[1]);
          const before = sentence.slice(Math.max(0, m.index - 40), m.index);
          const explicitlyOutdoor = /\b(?:outdoor|outside|ambient|forecast|street)\b[^,;]{0,30}$/i.test(before);
          if (!explicitlyOutdoor && !indoorPm.has(n) && !indoorPm.has(Math.round(n))) {
            bad.push(`indoor PM2.5 value ${n} is not in indoor_room claims`);
          }
        }

        for (const m of sentence.matchAll(/(\d+(?:\.\d+)?)\s*(?:m³\/h|m3\/h|m\^3\/h)\b/gi)) {
          const n = Number(m[1]);
          if (!cadr.has(n) && !cadr.has(Math.round(n))) bad.push(`indoor CADR ${n} is not in indoor_room claims`);
        }
        for (const m of sentence.matchAll(/(\d+(?:\.\d+)?)\s*(?:h\s*(?:\^\s*)?-1|h⁻¹|h-¹|air changes? per hour|ACH\b)/gi)) {
          const n = Number(m[1]);
          if (!ach.has(n) && !ach.has(Math.round(n))) bad.push(`indoor air-change rate ${n} is not in indoor_room claims`);
        }

        const measuredEffect = /\bmeasured\s+(?:effect|output|performance|concentration|PM2\.5)\b/i.test(sentence);
        const explicitlyDenied = /\b(?:not|no|never|isn't|aren't|wasn't|weren't)\b[^.!?;]{0,24}\b(?:measured|measurement|sensor|reading)\b/i.test(sentence);
        if (measuredEffect && !explicitlyDenied) bad.push('indoor model estimate described as measured');
      }
    }
  }

  return [...new Set(bad)];
}

/** Validates the summary and each structured plan step strictly against FACTS.claims. */
export function unsupportedStepClaims(parsedPlan, facts, profile) {
  const claims = facts?.claims;
  if (!claims || !Object.keys(claims).length) return [];
  const profileNums = new Set();
  if (profile) {
    for (const k of ['commuteKm', 'usualHour', 'volume', 'cadr', 'activityHours']) {
      if (typeof profile[k] === 'number') addTo(profileNums, profile[k]);
    }
  }
  const cleanPiece = (txt) => stripValidDurations(
    normalizeChars(txt)
      .replace(N95_PCT, ' ')
      .replace(CIG_22, ' ')
      .replace(NAMES, ' ')
      .replace(CLOCK, ' ')
      .replace(CAMS_RESOLUTION, ' '),
    facts,
    profile,
  );

  const issues = [];
  if (claims.summary) {
    const sumAllowed = new Set(profileNums);
    for (const n of claims.summary.nums ?? []) addTo(sumAllowed, n);
    const sumPcts = new Set();
    for (const p of claims.summary.pcts ?? []) addTo(sumPcts, p);
    for (const m of cleanPiece(parsedPlan.summary).matchAll(/(\d+(?:\.\d+)?)\s*(%|percent)?/gi)) {
      const n = Number(m[1]);
      const set = m[2] ? sumPcts : sumAllowed;
      if (!set.has(n) && !set.has(Math.round(n))) issues.push(`summary:${n}`);
    }
  }

  for (const step of parsedPlan.steps) {
    if (!step.factId || !Object.hasOwn(claims, step.factId) || step.factId === 'summary') {
      issues.push(`unknown factId:${step.factId ?? 'missing'}`);
      continue;
    }
    const claim = claims[step.factId];
    const allowed = new Set(profileNums);
    for (const n of claim.nums ?? []) addTo(allowed, n);
    const allowedPcts = new Set();
    for (const p of claim.pcts ?? []) addTo(allowedPcts, p);

    const stepText = `${step.action} ${step.impact}`;
    for (const m of cleanPiece(stepText).matchAll(/(\d+(?:\.\d+)?)\s*(%|percent)?/gi)) {
      const n = Number(m[1]);
      const set = m[2] ? allowedPcts : allowed;
      if (!set.has(n) && !set.has(Math.round(n))) issues.push(`${step.factId}:${n}`);
    }
    if (step.factId === 'commute_swap'
      && /\b(?:(?:kg|kilograms?)\s*(?:of\s+)?(?:CO2|CO₂)|(?:g|grams?)\s*(?:of\s+)?(?:PM2\.5|PM|particulate))\b/i.test(stepText)
      && !/\b(?:per\s+month|monthly|each\s+month)\b/i.test(stepText)) {
      issues.push('commute_swap:missing monthly period');
    }
    if (step.factId === 'commute_swap'
      && /\b(?:dose|exposure)\b[^.!?;]{0,50}\b\d+(?:\.\d+)?\s*(?:%|percent)|\b\d+(?:\.\d+)?\s*(?:%|percent)[^.!?;]{0,50}\b(?:dose|exposure)\b/i.test(stepText)
      && !/\b(?:per\s+trip|each\s+trip|per\s+commute|each\s+commute)\b/i.test(stepText)) {
      issues.push('commute_swap:missing per-trip dose period');
    }
  }
  return [...new Set(issues)];
}

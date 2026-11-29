import { when } from '../public/js/engine.js';

const OUTDOOR_TOPIC = /\b(?:outdoor|outside|outdoors|walk(?:s|ing)?|run(?:s|ning)?|jog(?:s|ging)?|exercise|play(?:s|ing)?|recess|sports?|school\s+break|go\s+out|park)\b/i;
const TOMORROW_TOPIC = /\b(?:tomorrow|the\s+next\s+day|next\s+morning)\b/i;

export function hasOutdoorTopic(question) {
  return OUTDOOR_TOPIC.test(String(question));
}

/** "7am tomorrow at 41.0 µg/m³" (or the Hindi equivalent) for a forecast window's best hour. */
function windowText(window, nowT, lang) {
  const estimateTime = when(window.best.t, nowT);
  const pm = `${Number(window.best.avg).toFixed(1)} µg/m³`;
  if (lang !== 'hi') return `${estimateTime} at ${pm}`;
  const [clock, day] = estimateTime.split(' ');
  return `${day === 'tomorrow' ? 'कल' : 'आज'} ${clock} बजे, ${pm}`;
}

export function ruleBasedOutdoorAnswer(question, analysis, lang = 'en') {
  if (!analysis || !hasOutdoorTopic(question)) return null;

  const asksTomorrow = TOMORROW_TOPIC.test(String(question));
  const useTomorrow = Boolean(analysis.tomorrowOutdoorUnhealthy
    && (asksTomorrow || !analysis.outdoor));
  const unsafe = useTomorrow || (!asksTomorrow && analysis.outdoorUnhealthy);
  if (!unsafe) return null;

  const window = useTomorrow ? analysis.tomorrowOutdoor : analysis.outdoor;
  const estimatedWindow = window ? windowText(window, analysis.nowT, lang) : null;
  const aboveThreshold = window && analysis.outdoorThresholdPm25 != null
    && window.best.avg > analysis.outdoorThresholdPm25;

  if (lang === 'hi') {
    const estimated = estimatedWindow
      ? `सबसे कम प्रदूषण वाला समय ${estimatedWindow} है${aboveThreshold ? `, फिर भी यह ${analysis.outdoorThresholdPm25} µg/m³ की सुरक्षा सीमा से ऊपर है` : ''}।`
      : '';
    return `अभी बाहर की हवा सेहत के लिए ठीक नहीं है। ${estimated} बाहर खेलना, टहलना या व्यायाम करना तय न करें। बाहर जाना ज़रूरी हो तो कम समय के लिए जाएँ, और स्थानीय चेतावनी व अपने डॉक्टर की सलाह मानें।`;
  }

  const estimated = estimatedWindow
    ? `The least bad time is ${estimatedWindow}, ${aboveThreshold ? `still above the ${analysis.outdoorThresholdPm25} µg/m³ safety limit` : 'but still not clean air'}.`
    : '';
  return `The air is not healthy for time outside right now. ${estimated} Do not schedule outdoor play, walks, or exercise. Keep trips short and necessary, and follow local alerts and your doctor's advice.`;
}

export function shouldUseRuleBasedPlan(analysis) {
  return Boolean(analysis?.outdoorUnhealthy || analysis?.tomorrowOutdoorUnhealthy);
}

import { when } from '../public/js/engine.js';

const OUTDOOR_TOPIC = /\b(?:outdoor|outside|outdoors|walk(?:s|ing)?|run(?:s|ning)?|jog(?:s|ging)?|exercise|play(?:s|ing)?|recess|sports?|school\s+break|go\s+out|park)\b/i;
const TOMORROW_TOPIC = /\b(?:tomorrow|the\s+next\s+day|next\s+morning)\b/i;

export function hasOutdoorTopic(question) {
  return OUTDOOR_TOPIC.test(String(question));
}

export function ruleBasedOutdoorAnswer(question, analysis, lang = 'en') {
  if (!analysis || !hasOutdoorTopic(question)) return null;

  const asksTomorrow = TOMORROW_TOPIC.test(String(question));
  const useTomorrow = Boolean(analysis.tomorrowOutdoorUnhealthy
    && (asksTomorrow || !analysis.outdoor));
  const unsafe = useTomorrow || (!asksTomorrow && analysis.outdoorUnhealthy);
  if (!unsafe) return null;

  const window = useTomorrow ? analysis.tomorrowOutdoor : analysis.outdoor;
  const estimateTime = window ? when(window.best.t, analysis.nowT) : '';
  const [clock, day] = estimateTime.split(' ');
  const pm = window ? `${Number(window.best.avg).toFixed(1)} µg/m³` : '';
  const estimatedWindow = window
    ? lang === 'hi'
      ? `${day === 'tomorrow' ? 'कल' : 'आज'} ${clock} बजे, ${pm}`
      : `${estimateTime} at ${pm}`
    : null;
  const aboveThreshold = window && analysis.outdoorThresholdPm25 != null
    && window.best.avg > analysis.outdoorThresholdPm25;

  if (lang === 'hi') {
    const estimated = estimatedWindow
      ? `सबसे कम अनुमानित PM2.5 वाला दिन का समय ${estimatedWindow} है${aboveThreshold ? `, जो ${analysis.outdoorThresholdPm25} µg/m³ के सावधानी-संदर्भ से ऊपर है` : ''}।`
      : '';
    return `नियम-आधारित बाहरी गतिविधि सलाह: Kohra का सावधानी नियम सक्रिय है। ${estimated} बाहर खेलना, टहलना या व्यायाम करना तय न करें। पूर्वानुमान क्षेत्रीय अनुमान है, सुरक्षित हवा की गारंटी नहीं। बाहर जाना ज़रूरी हो तो समय कम रखें और स्थानीय आधिकारिक सलाह व अपने डॉक्टर की सलाह मानें।`;
  }

  const estimated = estimatedWindow
    ? `The least-polluted estimated daylight window is ${estimatedWindow}${aboveThreshold ? `, still above the ${analysis.outdoorThresholdPm25} µg/m³ precautionary reference` : ''}.`
    : '';
  return `Rule-based outdoor guidance: Kohra's household precaution rule is active. ${estimated} Do not schedule outdoor play, walks, or exercise. This regional forecast is not a street-level measurement or a guarantee of safe air. Keep trips essential and brief, and follow official local alerts and your clinician's advice.`;
}

export function shouldUseRuleBasedPlan(analysis) {
  return Boolean(analysis?.outdoorUnhealthy || analysis?.tomorrowOutdoorUnhealthy);
}

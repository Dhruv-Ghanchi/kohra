import test from 'node:test';
import assert from 'node:assert/strict';
import { contradictoryHealthAdvice } from '../server/gemini.js';
import { hasOutdoorTopic, ruleBasedOutdoorAnswer, shouldUseRuleBasedPlan } from '../server/safety.js';

const analysis = {
  nowT: '2026-11-29T08:00',
  outdoorUnhealthy: true,
  outdoorThresholdPm25: 35.4,
  outdoor: { best: { t: '2026-11-29T15:00', avg: 63.1 } },
  tomorrowOutdoorUnhealthy: true,
  tomorrowOutdoor: { best: { t: '2026-11-30T15:00', avg: 61.2 } },
};

test('outdoor safety questions use fixed rule-based guidance when forecast precautions are active', () => {
  const answer = ruleBasedOutdoorAnswer('Can my children go for a walk and play outdoors today?', analysis);
  assert.match(answer, /not healthy for time outside/);
  assert.match(answer, /15:00 today at 63\.1 µg\/m³, still above the 35\.4 µg\/m³/);
  assert.match(answer, /Do not schedule outdoor play, walks, or exercise/);
  assert.equal(contradictoryHealthAdvice(answer, { outdoorUnhealthy: true, usAqi: 180 }), false);
  assert.equal(ruleBasedOutdoorAnswer('How much PM2.5 does the metro avoid?', analysis), null);
});

test('tomorrow-specific questions use tomorrow facts and Hindi gets a localized safe answer', () => {
  const tomorrow = ruleBasedOutdoorAnswer('Can children play outside tomorrow?', analysis, 'hi');
  assert.match(tomorrow, /कल 15:00 बजे, 61\.2 µg\/m³/);
  assert.match(tomorrow, /बाहर खेलना, टहलना या व्यायाम करना तय न करें/);
});

test('uses the next-day risk when there is no current daylight window', () => {
  const nightAnalysis = {
    ...analysis,
    outdoor: null,
    outdoorUnhealthy: false,
  };
  const answer = ruleBasedOutdoorAnswer('Can my family go for a walk?', nightAnalysis);
  assert.match(answer, /15:00 tomorrow at 61\.2 µg\/m³/);
  assert.match(answer, /Do not schedule outdoor play, walks, or exercise/);
});

test('outdoor topic classifier and plan fallback follow explicit risk flags', () => {
  assert.equal(hasOutdoorTopic('Can the school hold recess outside?'), true);
  assert.equal(hasOutdoorTopic('How does a purifier work?'), false);
  assert.equal(hasOutdoorTopic('Is the indoor air safe for children?'), false);
  assert.equal(shouldUseRuleBasedPlan(analysis), true);
  assert.equal(shouldUseRuleBasedPlan({ outdoorUnhealthy: false, tomorrowOutdoorUnhealthy: false }), false);
});

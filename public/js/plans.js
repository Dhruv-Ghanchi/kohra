// Household plan (rules or AI), indoor room calculator and commute comparison.
import {
  analyze, commuteSwap, factorsCover, formatPm, formatWhoMultiple, indoorScenarios,
} from './engine.js';
import { t } from './i18n.js';
import { $, aiLabel, api, fmt, h, pmBand, readProfile, state, store, WHO_24H } from './core.js';

function stepList(steps) {
  return h('ol', { class: 'steps' }, steps.map((s, i) => h('li', { 'data-cat': s.category, style: `--i:${i}` },
    h('div', { class: 'step-meta' },
      s.when ? h('span', { class: 'when' }, s.when) : null,
      h('span', { class: 'cat' }, s.category)),
    h('p', { class: 'act' }, s.action),
    h('p', { class: 'why' }, s.impact))));
}

export function renderRulePlan(bannerMsg = null) {
  if (!state.cond) return;
  state.analysis = analyze(state.cond, readProfile());
  const label = { 1: 'Do first', 2: 'Then', 3: 'This week' };
  const steps = state.analysis.actions.map((x, i, arr) => ({
    when: i && arr[i - 1].priority === x.priority ? '' : label[x.priority], category: x.cat, action: x.text, impact: x.why,
  }));
  const intro = bannerMsg
    || (state.aiAvailable === false
      ? state.aiMessage || 'Built from the live forecast and your answers above using Kohra’s rules engine.'
      : `Worked out from the live forecast and your answers above. Press "${t(state.lang, 'writePlan')}" for a version explained by ${aiLabel()}.`);
  $('#plan-out').replaceChildren(h('p', { class: bannerMsg ? 'ai-tag' : null }, intro), stepList(steps));
}

export async function writePlan() {
  const btn = $('#plan-btn');
  btn.disabled = true;
  btn.textContent = t(state.lang, 'writingPlan');
  try {
    const r = await api('/api/plan', { ...state.loc, name: state.loc.name, lang: state.lang, profile: readProfile() });
    if (!r.ai) {
      // Per-request grounding/rate failures keep Q&A enabled; only show single clean banner on rule plan.
      renderRulePlan(r.aiError ?? `${aiLabel()} is not set up on this server, so this plan comes from the built-in rules only.`);
    } else {
      $('#plan-out').replaceChildren(
        h('p', {}, r.plan.summary),
        stepList(r.plan.steps),
        h('p', { class: 'ai-tag' }, `Written by ${aiLabel(r.provider)} from live numbers & claim-verified facts.`),
      );
    }
  } catch (e) {
    $('#plan-out').prepend(h('p', { class: 'msg err' }, e.message));
  } finally {
    btn.disabled = false;
    btn.textContent = t(state.lang, 'writePlan');
  }
}

export function renderIndoor() {
  if (!state.cond) return;
  const f = new FormData($('#indoor'));
  const outdoor = state.analysis.pm25 ?? state.analysis.pm24;
  const scenarios = indoorScenarios({
    outdoor, volume: Number(f.get('volume')), cadr: Number(f.get('cadr')) || 0, sources: f.getAll('src'),
  });
  const rows = [
    { label: 'Outside right now (CAMS)', pm: outdoor, fromOutdoor: outdoor, fromIndoor: 0 },
    ...scenarios,
  ];
  const max = Math.max(...rows.map((r) => r.pm), WHO_24H, 1);
  const whoPct = (WHO_24H / max) * 100;

  $('#indoor-out').replaceChildren(...rows.map((r) => {
    const outPct = (r.fromOutdoor / max) * 100;
    const inPct = (r.fromIndoor / max) * 100;
    return h('li', {},
      h('span', {}, r.label),
      h('div', { class: 'track', role: 'img', 'aria-label': `${r.label}: ${formatPm(r.pm)} micrograms per cubic metre` },
        h('div', { class: 'fill-out', style: `width:${outPct}%;background:var(--b-${pmBand(r.pm)})` }),
        r.fromIndoor > 0 ? h('div', { class: 'fill-in', style: `width:${inPct}%` }) : null,
        h('span', { class: 'who-marker', style: `left:${whoPct}%`, title: 'WHO 24h 15 µg/m³ guideline' })),
      h('span', { class: 'val' }, `${formatPm(r.pm)} µg/m³ · ${formatWhoMultiple(r.pm, WHO_24H)}× WHO 24h${r.fromIndoor > 0 ? ` (${formatPm(r.fromIndoor)} from indoor smoke)` : ''}`));
  }));

  const open = scenarios.find((s) => s.key === 'open');
  const shut = scenarios.find((s) => s.key === 'closed');
  const note = $('#indoor-source-note');
  if (f.getAll('src').length && shut && open && shut.pm > open.pm) {
    note.hidden = false;
    note.textContent = `Because an indoor smoke source is selected, shutting windows traps it indoors (${formatPm(shut.pm)} vs ${formatPm(open.pm)} µg/m³ with windows open). Turn off the source or run a filter.`;
  } else {
    note.hidden = true;
  }
  store.set({ profile: readProfile() });
}

export function renderTravel() {
  if (!state.cond) return;
  const form = $('#travel');
  const controls = form.querySelectorAll('select, input');
  const regionNote = $('#travel-region');
  const emptyNote = $('#travel-empty');
  const outEl = $('#travel-out');
  const covered = factorsCover(state.cond.countryCode);
  for (const el of controls) el.disabled = !covered;

  if (!covered) {
    regionNote.hidden = false;
    regionNote.textContent = 'Commute impact is disabled here because Kohra’s transport model uses approximate South Asian (Indian-city) emission factors. Search a supported South Asian city to enable it.';
    emptyNote.hidden = true;
    outEl.hidden = true;
    outEl.replaceChildren();
    return;
  }
  regionNote.hidden = true;
  const f = new FormData(form);
  const from = f.get('from');
  const to = f.get('to');
  const rawKm = Number(f.get('km'));
  if (!rawKm || rawKm <= 0) {
    emptyNote.hidden = false;
    outEl.hidden = true;
    outEl.replaceChildren();
    return;
  }
  emptyNote.hidden = true;
  outEl.hidden = false;
  const km = Math.min(rawKm, 100);
  const s = commuteSwap({ km, from, to, ambientPm: state.analysis.pm25 ?? state.analysis.pm24 });
  const sign = (n) => (n > 0 ? 'good' : n < 0 ? 'bad' : '');
  const item = (dt, dd, cls) => h('div', {}, h('dt', {}, dt), h('dd', { class: cls }, dd));
  outEl.replaceChildren(
    item('CO₂ avoided each month (approx.)', `${fmt(s.co2SavedKg, 1)} kg`, sign(s.co2SavedKg)),
    item('PM2.5 kept out of local air each month (approx.)', `${fmt(s.pmSavedG, 1)} g`, sign(s.pmSavedG)),
    item('Smog you breathe per trip (approx.)', `${s.doseChangePct > 0 ? '+' : ''}${fmt(s.doseChangePct)}%`, sign(-s.doseChangePct)),
    item('Time per trip (approx.)', `${s.minutesChange > 0 ? '+' : ''}${s.minutesChange} min`, ''),
  );
}

import { renderDayChart } from './chart.js';
import {
  analyze, communityAdvisory, compassLabel, factorsCover, formatPm,
  formatWhoMultiple, MODES, SOURCES, when,
} from './engine.js';
import { createHaze } from './haze.js';
import { t } from './i18n.js';
import { createCommunityCheckinUi } from './community-ui.js';
import { createCityFeedUi } from './city-feed.js';
import {
  buildShareSummary, downloadCalendarIcs, downloadOgPng, formatStationTime,
  liveShareUrl, renderShareCard,
} from './share.js';
import { $, api, fmt, h, hhmm, readProfile, state, status, store, WHO_24H } from './core.js';
import { ask, checkAiHealth, initVoice, renderAskChips, syncAiUi } from './assistant.js';
import { renderIndoor, renderRulePlan, renderTravel, writePlan } from './plans.js';

const haze = createHaze($('#haze'));
let cityMap = null;
let mapObserver = null;
let mapLoadPromise = null;
let pendingMapArgs = null;
const communityCheckinUi = createCommunityCheckinUi({ state, h, t });
const cityFeedUi = createCityFeedUi({ state, h, t });

/* ---------- language toggle ---------- */

function applyLanguage() {
  const l = state.lang;
  document.documentElement.lang = l;
  $('#lang-toggle').textContent = t(l, 'langBtn');
  $('#lang-toggle').setAttribute('aria-label', t(l, 'langLabel'));
  $('#skip-link').textContent = t(l, 'skip');
  $('#search-label').textContent = t(l, 'searchLabel');
  $('#q').placeholder = t(l, 'searchPlaceholder');
  $('#locate').textContent = t(l, 'useLocation');
  $('#quick-label').textContent = t(l, 'tryLive');
  $('#caveat').textContent = t(l, 'caveat');
  $('#share').textContent = t(l, 'shareBtn');
  $('#h-day').textContent = state.chartHours === 48 ? t(l, 'hDay48') : t(l, 'hDay24');
  $('#h-map').textContent = t(l, 'hMap');
  $('#h-community').textContent = t(l, 'hCommunity');
  $('#community-lede').textContent = t(l, 'communityLede');
  $('#comm-rwa').textContent = t(l, 'rwaTab');
  $('#comm-school').textContent = t(l, 'schoolTab');
  $('#comm-copy').textContent = t(l, 'copyNotice');
  $('#comm-ics').textContent = t(l, 'addCalendar');
  $('#checkin-import-title').textContent = t(l, 'checkinImportTitle');
  $('#checkin-import-save').textContent = t(l, 'checkinImportSave');
  $('#checkin-import-dismiss').textContent = t(l, 'checkinDismiss');
  $('#checkin-title').textContent = t(l, 'checkinTitle');
  $('#checkin-explainer').textContent = t(l, 'checkinExplainer');
  $('#checkin-condition-label').textContent = t(l, 'checkinCondition');
  for (const [condition, key] of Object.entries({
    haze: 'conditionHaze', smoke: 'conditionSmoke', dust: 'conditionDust', clear: 'conditionClear',
  })) {
    $('#checkin-condition').querySelector(`option[value="${condition}"]`).textContent = t(l, key);
  }
  $('#checkin-consent-label').textContent = t(l, 'checkinConsent');
  $('#checkin-create').textContent = t(l, 'checkinCreate');
  $('#checkin-link-label').textContent = t(l, 'checkinLink');
  $('#checkin-share').textContent = t(l, 'checkinShare');
  $('#checkin-copy').textContent = t(l, 'checkinCopy');
  $('#checkin-feed-title').textContent = t(l, 'checkinFeedTitle');
  $('#checkin-feed-empty').textContent = t(l, 'checkinFeedEmpty');
  $('#checkin-clear').textContent = t(l, 'checkinClear');
  $('#indoor-method-title').textContent = t(l, 'indoorMethodTitle');
  $('#indoor-method-copy').textContent = t(l, 'indoorMethodCopy');
  $('#travel-method-title').textContent = t(l, 'travelMethodTitle');
  $('#travel-method-copy').textContent = t(l, 'travelMethodCopy');
  $('#ai-safety-note').textContent = t(l, 'aiSafetyNote');
  $('#h-plan').textContent = t(l, 'hPlan');
  $('#plan-btn').textContent = t(l, 'writePlan');
  $('#ai-privacy').textContent = t(l, 'aiPrivacy');
  $('#h-home').textContent = t(l, 'hHome');
  $('#home-lede').textContent = t(l, 'homeLede');
  $('#h-move').textContent = t(l, 'hMove');
  $('#h-ask').textContent = t(l, 'hAsk');
  $('#question').placeholder = t(l, 'askPlaceholder');
  $('#ask-btn').textContent = t(l, 'askBtn');
  $('#ask-mic').textContent = t(l, 'askMic');
  communityCheckinUi.render();
  $('#cityfeed-title').textContent = t(l, 'cityFeedTitle');
  $('#cityfeed-explainer').textContent = t(l, 'cityFeedExplainer');
  $('#cityfeed-condition-label').textContent = t(l, 'checkinCondition');
  for (const [condition, key] of Object.entries({ haze: 'conditionHaze', smoke: 'conditionSmoke', dust: 'conditionDust', clear: 'conditionClear' })) {
    $('#cityfeed-condition').querySelector(`option[value="${condition}"]`).textContent = t(l, key);
  }
  $('#cityfeed-consent-label').textContent = t(l, 'cityFeedConsent');
  $('#cityfeed-submit').textContent = t(l, 'cityFeedSubmit');
  $('#cityfeed-list-title').textContent = t(l, 'cityFeedListTitle');
  $('#cityfeed-empty').textContent = t(l, 'cityFeedEmpty');
  $('#cityfeed-refresh').textContent = t(l, 'cityFeedRefresh');
  if (state.cond) cityFeedUi.render();
  if (!state.cond) {
    $('#place').textContent = t(l, 'initialPlace');
    $('#headline').textContent = t(l, 'initialHeadline');
  } else {
    renderSavedPlaces();
  }
}

/* ---------- AI health status ---------- */

/* ---------- saved places ---------- */

const samePlace = (a, b) => a && b && Math.abs(a.lat - b.lat) < 0.02 && Math.abs(a.lon - b.lon) < 0.02;

function renderSavedPlaces() {
  const saved = store.get().saved ?? [];
  const bar = $('#saved-places');
  const pinBtn = $('#pin-city');
  if (state.loc) {
    pinBtn.hidden = false;
    const pinned = saved.some((p) => samePlace(p, state.loc));
    pinBtn.setAttribute('aria-pressed', String(pinned));
    pinBtn.textContent = pinned ? t(state.lang, 'pinned') : t(state.lang, 'pinCity');
  } else {
    pinBtn.hidden = true;
  }
  if (!saved.length) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  bar.hidden = false;
  bar.replaceChildren(
    ...saved.map((p) => h('button', {
      type: 'button',
      class: 'ghost saved-chip',
      ...(samePlace(p, state.loc) ? { 'aria-current': 'true' } : {}),
    }, p.name)),
  );
  [...bar.children].forEach((btn, i) => btn.addEventListener('click', () => loadPlace(saved[i])));
}

function togglePinCity() {
  if (!state.loc) return;
  const saved = [...(store.get().saved ?? [])];
  const idx = saved.findIndex((p) => samePlace(p, state.loc));
  if (idx >= 0) saved.splice(idx, 1);
  else saved.unshift({ lat: state.loc.lat, lon: state.loc.lon, name: state.cond?.place || state.loc.name, countryCode: state.cond?.countryCode || state.loc.countryCode || '' });
  store.set({ saved: saved.slice(0, 3) });
  renderSavedPlaces();
}

/* ---------- location ---------- */

let loadSeq = 0;
async function loadPlace(loc) {
  const seq = ++loadSeq;
  state.loc = loc;
  state.selectedIdx = 0;
  $('#share-panel').hidden = true;
  status(`Fetching live air and weather for ${loc.name}…`);
  try {
    const country = loc.countryCode ? `&countryCode=${encodeURIComponent(loc.countryCode)}` : '';
    const cond = await api(`/api/conditions?lat=${loc.lat}&lon=${loc.lon}&name=${encodeURIComponent(loc.name)}${country}`);
    if (seq !== loadSeq) return;
    if (cond.nowIdx < 0) throw new Error('The forecast did not include the current hour. Try again shortly.');
    state.cond = cond;
    state.loc = { ...loc, name: cond.place, countryCode: cond.countryCode || loc.countryCode || '' };
    store.set({ loc: state.loc });
    status('');
    renderAll();
  } catch (e) {
    if (seq === loadSeq) status(e.message);
  }
}

function initSearch() {
  const input = $('#q');
  const list = $('#results');
  let timer;
  let ctrl;
  let items = [];
  let active = -1;

  const close = () => {
    list.hidden = true;
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  const choose = (r) => {
    close();
    input.value = r.name;
    loadPlace({ lat: r.lat, lon: r.lon, name: r.name, countryCode: r.countryCode });
  };
  const mark = () => [...list.children].forEach((li, i) => {
    li.setAttribute('aria-selected', String(i === active));
    if (i === active) input.setAttribute('aria-activedescendant', li.id);
  });

  async function runGeocode(q, autoPickFirst = false) {
    ctrl?.abort();
    ctrl = new AbortController();
    list.replaceChildren(h('li', { role: 'option', 'aria-disabled': 'true' }, 'Searching…'));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    items = [];
    active = -1;
    try {
      items = (await api(`/api/geocode?q=${encodeURIComponent(q)}`, undefined, ctrl.signal)).results;
      if (autoPickFirst && items.length) return choose(items[0]);
      list.replaceChildren(...items.map((r, i) => {
        const li = h('li', { role: 'option', id: `opt-${i}` }, r.name, h('small', {}, r.region));
        li.addEventListener('click', () => choose(r));
        return li;
      }));
      if (!items.length) list.replaceChildren(h('li', { role: 'option', 'aria-disabled': 'true' }, 'No place by that name. Check the spelling.'));
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    } catch (e) {
      if (e.name !== 'AbortError') {
        list.replaceChildren(h('li', { role: 'option', 'aria-disabled': 'true' }, e.message));
        list.hidden = false;
        input.setAttribute('aria-expanded', 'true');
      }
    }
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    ctrl?.abort();
    const q = input.value.trim();
    if (q.length < 2) return close();
    list.replaceChildren(h('li', { role: 'option', 'aria-disabled': 'true' }, 'Searching…'));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    items = [];
    timer = setTimeout(() => runGeocode(q), 300);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return close();
    if (list.hidden || !items.length) {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(timer);
        const q = input.value.trim();
        if (q.length >= 2) runGeocode(q, true);
      }
      return;
    }
    if (e.key === 'ArrowDown') { active = (active + 1) % items.length; mark(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = (active - 1 + items.length) % items.length; mark(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(items[Math.max(active, 0)]); }
  });

  $('#search').addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(timer);
    const q = input.value.trim();
    if (items.length) choose(items[Math.max(active, 0)]);
    else if (q.length >= 2) runGeocode(q, true);
  });
  document.addEventListener('click', (e) => { if (!$('#search').contains(e.target)) close(); });

  $('#locate').addEventListener('click', () => {
    if (!navigator.geolocation) return status('This browser cannot share location. Search your city instead.');
    status('Asking your browser for your location…');
    navigator.geolocation.getCurrentPosition(
      (p) => loadPlace({ lat: +p.coords.latitude.toFixed(4), lon: +p.coords.longitude.toFixed(4), name: 'Your location' }),
      () => status('Location was blocked. Search your city instead.'),
      { timeout: 10000, maximumAge: 600000 },
    );
  });

  for (const btn of document.querySelectorAll('.quick-city')) {
    btn.addEventListener('click', () => {
      const q = btn.dataset.city;
      input.value = q;
      runGeocode(q, true);
    });
  }
}

/* ---------- profile ---------- */

function initForms() {
  const modeOpts = (sel) => Object.entries(MODES).map(([k, m]) => h('option', { value: k, ...(k === sel ? { selected: '' } : {}) }, m.label));
  $('#commute-select').replaceChildren(...modeOpts('metro'));
  $('#from-mode').replaceChildren(...modeOpts('car'));
  $('#to-mode').replaceChildren(...modeOpts('metro'));
  for (let i = 5; i <= 21; i++) $('#usual-hour').append(h('option', { value: i }, `${String(i).padStart(2, '0')}:00`));
  $('#sources').append(...Object.entries(SOURCES).map(([k, s]) => h('label', { class: 'pill' }, h('input', { type: 'checkbox', name: 'src', value: k }), h('span', {}, s.label))));

  const saved = store.get().profile;
  if (saved) {
    const f = $('#profile');
    for (const k of ['kids', 'elderly', 'respiratory']) f.elements[k].checked = !!saved[k];
    for (const k of ['commute', 'activityHours', 'heating']) if (saved[k] != null) f.elements[k].value = saved[k];
    if (saved.commuteKm > 0) f.elements.commuteKm.value = saved.commuteKm;
    f.elements.usualHour.value = saved.usualHour ?? '';
    const ind = $('#indoor');
    if (saved.volume != null && ind.elements.volume) ind.elements.volume.value = String(saved.volume);
    if (saved.cadr > 0 && ind.elements.cadr) ind.elements.cadr.value = saved.cadr;
    for (const box of ind.querySelectorAll('[name=src]')) box.checked = saved.sources?.includes(box.value);
    $('#from-mode').value = saved.commute === 'metro' ? 'car' : saved.commute;
  }

  $('#profile').addEventListener('change', () => {
    store.set({ profile: readProfile() });
    renderRulePlan();
    renderCommunityAdvisory();
    if (state.cond && state.analysis) drawDay();
  });
  $('#profile').addEventListener('submit', (e) => { e.preventDefault(); writePlan(); });
  $('#indoor').addEventListener('input', () => { renderIndoor(); renderRulePlan(); });
  $('#travel').addEventListener('input', renderTravel);
  $('#ask').addEventListener('submit', (e) => { e.preventDefault(); ask(); });

  $('#win-24').addEventListener('click', () => setWindowHours(24));
  $('#win-48').addEventListener('click', () => setWindowHours(48));
  for (const btn of document.querySelectorAll('[data-metric]')) {
    btn.addEventListener('click', () => setChartMetric(btn.dataset.metric));
  }
  $('#comm-rwa').addEventListener('click', () => setCommKind('rwa'));
  $('#comm-school').addEventListener('click', () => setCommKind('school'));
  $('#comm-households').addEventListener('change', renderCommunityAdvisory);
  $('#comm-copy').addEventListener('click', copyBulletin);
  $('#comm-ics').addEventListener('click', () => downloadCalendarIcs(state.analysis, status));
  communityCheckinUi.init();
  cityFeedUi.init();
  $('#lang-toggle').addEventListener('click', () => {
    state.lang = state.lang === 'en' ? 'hi' : 'en';
    store.set({ lang: state.lang });
    applyLanguage();
  });

  initVoice();
}

function setWindowHours(hours) {
  if (state.chartHours === hours) return;
  state.chartHours = hours;
  state.selectedIdx = 0;
  $('#win-24').setAttribute('aria-pressed', String(hours === 24));
  $('#win-48').setAttribute('aria-pressed', String(hours === 48));
  $('#h-day').textContent = hours === 48 ? t(state.lang, 'hDay48') : t(state.lang, 'hDay24');
  if (state.cond && state.analysis) drawDay();
}

function setChartMetric(metric) {
  if (state.chartMetric === metric) return;
  state.chartMetric = metric;
  for (const btn of document.querySelectorAll('[data-metric]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.metric === metric));
  }
  if (state.cond && state.analysis) drawDay();
}

function setCommKind(kind) {
  if (state.commKind === kind) return;
  state.commKind = kind;
  $('#comm-rwa').setAttribute('aria-pressed', String(kind === 'rwa'));
  $('#comm-school').setAttribute('aria-pressed', String(kind === 'school'));
  renderCommunityAdvisory();
}

function drawDay() {
  const prof = readProfile();
  renderDayChart({
    c: state.cond,
    a: state.analysis,
    chartHours: state.chartHours,
    chartMetric: state.chartMetric,
    selectedIdx: state.selectedIdx,
    usualHour: prof.usualHour,
    onSelect: (i) => { state.selectedIdx = i; },
    dom: {
      chart: $('#chart'),
      legend: $('#chart-legend'),
      readout: $('#hour-readout'),
      title: $('#chart-title'),
      dayLede: $('#day-lede'),
      tomorrowLede: $('#tomorrow-lede'),
      table: $('#hour-table'),
    },
  });
}

/* ---------- rendering ---------- */

function renderAll() {
  const c = state.cond;
  state.analysis = analyze(c, readProfile());
  const a = state.analysis;
  syncAiUi();
  $('#quick-cities').hidden = true;
  $('#sections').hidden = false;
  haze.set(a.pm25 ?? a.pm24, a.wind, a.blh);
  renderSavedPlaces();
  renderHero(c, a);
  drawDay();
  renderMap(c, a);
  renderCommunityAdvisory();
  cityFeedUi.refresh();
  renderRulePlan();
  renderIndoor();
  renderTravel();
  renderAskChips();
  $('#updated').textContent = `Data fetched ${new Date(c.fetchedAt).toLocaleString()} for ${c.place} (${c.timezone}). Source: ${c.source}.`;
}

function renderHero(c, a) {
  $('#place').textContent = `${a.place}, ${hhmm(a.nowT)} local time`;
  const n = a.cigarettes;
  $('#headline').replaceChildren(...(
    n >= 0.5
      ? ['Breathing here for a day is like smoking ', h('span', { class: 'num' }, fmt(n, 1)), ` cigarette${n === 1 ? '' : 's'}.`]
      : ['The air here is fairly clean today, under half a cigarette a day.']),
  );
  $('#caveat').hidden = false;
  $('#share').hidden = false;

  const b = a.band;
  $('#beats').hidden = false;
  $('#beat-now').replaceChildren(
    h('span', { class: 'beat-k' }, 'Right now (CAMS model)'),
    h('span', { class: 'beat-v' }, h('span', { class: 'chip', 'data-band': b.key, style: `background:var(--b-${b.key})` }, `US AQI ${fmt(a.aqi)}`), ` ${b.label}`),
    h('span', { class: 'beat-s' }, `PM2.5 ${formatPm(a.pm25)} µg/m³ · 24h mean ${formatPm(a.pm24)} (${formatWhoMultiple(a.pm24, WHO_24H)}× WHO 24h)`),
  );

  const winTitle = a.outdoor
    ? (a.outdoorUnhealthy ? 'Least bad est. daylight' : 'Best est. daylight')
    : 'Tomorrow est. daylight';
  const winObj = a.outdoor ?? a.tomorrowOutdoor;
  const winUnhealthy = a.outdoor ? a.outdoorUnhealthy : a.tomorrowOutdoorUnhealthy;
  $('#beat-window').replaceChildren(
    h('span', { class: 'beat-k' }, winTitle),
    h('span', { class: 'beat-v' }, winObj ? when(winObj.best.t, a.nowT) : 'Tomorrow morning'),
    h('span', { class: 'beat-s' }, winObj ? `≈${formatPm(winObj.best.avg)} µg/m³${winUnhealthy ? ' · exceeds 24h limit' : ' · lowest-forecast slot'}` : 'No daylight left in today’s window'),
  );

  const dir = compassLabel(a.windDir);
  const lidText = a.lids.length
    ? `Trapped ${when(a.lids[0].from, a.nowT)} (${a.lids[0].hours}h)`
    : 'Clear dispersion';
  $('#beat-lid').replaceChildren(
    h('span', { class: 'beat-k' }, 'Air & dispersion'),
    h('span', { class: 'beat-v' }, lidText),
    h('span', { class: 'beat-s' }, `Wind ${fmt(a.wind, 1)} m/s${dir ? ` ${dir}` : ''} · Mixing ${fmt(a.blh)} m${a.rh != null ? ` · RH ${fmt(a.rh)}%` : ''}`),
  );

  const pulse = a.communityPulse;
  const freshEl = $('#model-freshness');
  freshEl.hidden = false;
  freshEl.textContent = `Open-Meteo CAMS (~40–45 km global, 3-hourly native → hourly) · Fetched ${new Date(c.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

function renderCommunityPulse(a) {
  const pulse = a.communityPulse;
  const el = $('#community-pulse');
  const coverageLabels = {
    live: 'Live coverage (recent stations)',
    partial: 'Partial coverage (some stale or unreachable)',
    stale_only: 'Stale stations only (>24 h old)',
    no_stations: 'No PM2.5 stations within 15 km',
    not_configured: 'Ground-monitor key not configured',
    error: 'Monitor service unavailable',
  };
  const statusLabel = coverageLabels[pulse.coverage] ?? 'Unknown coverage';

  const cards = [
    h('div', { class: 'pulse-stat' },
      h('span', { class: 'pulse-k' }, 'Community Pulse (OpenAQ)'),
      h('span', { class: 'pulse-v' }, pulse.count ? `${pulse.count} active monitor${pulse.count === 1 ? '' : 's'}` : 'No fresh monitors'),
      h('span', { class: 'pulse-s' }, `${statusLabel}${pulse.staleCount ? ` · ${pulse.staleCount} stale skipped` : ''}`)),
  ];

  if (pulse.count >= 2) {
    cards.push(
      h('div', { class: 'pulse-stat' },
        h('span', { class: 'pulse-k' }, 'Monitor median & spread'),
        h('span', { class: 'pulse-v' }, `${formatPm(pulse.medianPm25)} µg/m³ median`),
        h('span', { class: 'pulse-s' }, `Range ${formatPm(pulse.minPm25)}–${formatPm(pulse.maxPm25)} µg/m³ across ${pulse.count} stations`)),
    );
  } else if (pulse.nearest) {
    cards.push(
      h('div', { class: 'pulse-stat' },
        h('span', { class: 'pulse-k' }, 'Nearest monitor'),
        h('span', { class: 'pulse-v' }, `${formatPm(pulse.nearest.pm25)} µg/m³ PM2.5`),
        h('span', { class: 'pulse-s' }, `${pulse.nearest.name}${pulse.nearest.distanceKm == null ? '' : ` (${fmt(pulse.nearest.distanceKm, 1)} km)`}`)),
    );
  }

  cards.push(
    h('div', { class: 'pulse-stat' },
      h('span', { class: 'pulse-k' }, 'CAMS regional model'),
      h('span', { class: 'pulse-v' }, `${formatPm(pulse.camsPm25)} µg/m³ PM2.5`),
      h('span', { class: 'pulse-s' }, pulse.camsDelta == null
        ? '~10–45 km grid estimate (kept separate from stations)'
        : `${pulse.camsDelta > 0 ? '+' : ''}${formatPm(pulse.camsDelta)} µg/m³ vs local monitor ${pulse.count >= 2 ? 'median' : 'reading'}`)),
  );
  el.replaceChildren(...cards);
}

function renderMap(c, a) {
  const dir = compassLabel(a.windDir);
  $('#wind-pill').textContent = `${fmt(a.wind, 1)} m/s${dir ? ` ${dir}` : ''} · Mixing ${fmt(a.blh)} m`;
  if (a.windDir != null) {
    $('#compass-arrow').style.transform = `rotate(${Math.round(a.windDir + 180)}deg)`;
    $('#compass-label').textContent = `Blowing from ${dir} (${fmt(a.wind, 1)} m/s)`;
  } else {
    $('#compass-label').textContent = `Wind ${fmt(a.wind, 1)} m/s`;
  }

  renderCommunityPulse(a);

  const stations = c.stations ?? {};
  const items = Array.isArray(stations.items) ? stations.items : [];
  $('#map-lede').textContent = 'Regional CAMS estimates (~10–45 km) are shown separately from OpenAQ ground monitors. Note: OpenAQ’s /latest endpoint can lag or report out-of-order, so observation timestamps are shown beside each monitor.';
  const list = $('#station-list');
  const stationStatus = $('#station-status');
  const stationNote = $('#station-note');
  if (items.length) {
    list.hidden = false;
    const nearest = items[0];
    stationNote.hidden = false;
    stationNote.textContent = `Nearest OpenAQ monitor ${nearest.name}: ${formatPm(nearest.pm25)} µg/m³ PM2.5${nearest.distanceKm == null ? '' : `, ${fmt(nearest.distanceKm, 1)} km away`} (${formatStationTime(nearest.updatedAt)}). CAMS regional model: ${formatPm(a.pm25)} µg/m³.`;
    stationStatus.textContent = stations.partial
      ? 'Partial coverage: some nearby monitors could not be refreshed or were >24 h stale. Listed readings are within 24 h.'
      : 'Nearby OpenAQ readings are within the past 24 hours, shown in your browser’s local time.';
    list.replaceChildren(...items.map((s) => h('li', {},
      h('strong', {}, s.name),
      h('span', {}, `${formatPm(s.pm25)} µg/m³ PM2.5`),
      h('span', {}, s.distanceKm == null ? 'Distance unavailable' : `${fmt(s.distanceKm, 1)} km away`),
      h('span', {}, `Observed ${formatStationTime(s.updatedAt)}`))));
  } else {
    list.hidden = true;
    list.replaceChildren();
    stationNote.hidden = true;
    const emptyStates = {
      not_configured: 'Nearby live ground-monitor readings are not enabled for this deployment. The regional CAMS model remains available.',
      no_stations: 'No OpenAQ PM2.5 stations were found within 15 km. The regional CAMS model remains available.',
      no_recent_readings: 'Nearby stations exist, but none reported a fresh reading within the past 24 hours. The regional CAMS model remains available.',
      unreachable: 'The nearby monitor service could not be reached. The regional CAMS model remains available.',
    };
    const httpFailure = /^http_(\d{3})$/.exec(stations.reason ?? '');
    stationStatus.textContent = emptyStates[stations.reason]
      ?? (httpFailure
        ? `OpenAQ returned an HTTP ${httpFailure[1]} error. Nearby monitor data is unavailable; the regional CAMS model remains available.`
        : 'Nearby monitor data is temporarily unavailable. The regional CAMS model remains available.');
  }

  pendingMapArgs = { lat: c.lat, lon: c.lon, place: c.place, stations };
  if (cityMap) cityMap.update(pendingMapArgs);
  else observeCityMap();
}

function observeCityMap() {
  if (cityMap || mapLoadPromise || mapObserver) return;
  if (!('IntersectionObserver' in window)) { void loadCityMap(); return; }
  mapObserver = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    mapObserver.disconnect();
    mapObserver = null;
    void loadCityMap();
  }, { rootMargin: '320px' });
  mapObserver.observe($('#map'));
}

function loadCityMap() {
  if (cityMap) {
    if (pendingMapArgs) cityMap.update(pendingMapArgs);
    return Promise.resolve();
  }
  if (!mapLoadPromise) {
    mapLoadPromise = import('./map.js')
      .then(async ({ createCityMap }) => {
        cityMap = await createCityMap($('#map'), $('#map-fallback'));
        if (pendingMapArgs) cityMap.update(pendingMapArgs);
      })
      .catch((error) => {
        $('#map').hidden = true;
        const fallback = $('#map-fallback');
        fallback.hidden = false;
        fallback.textContent = 'The interactive map could not load. Nearby monitor readings remain listed below.';
        console.error('[map] Could not load the map module:', error);
      });
  }
  return mapLoadPromise;
}

function renderCommunityAdvisory() {
  if (!state.analysis) return;
  const households = Number($('#comm-households').value) || 10;
  const adv = communityAdvisory(state.analysis, { kind: state.commKind, households, profile: readProfile() });
  $('#comm-bulletin').replaceChildren(
    h('h3', {}, adv.title),
    h('ul', {}, ...adv.bullets.map((b) => h('li', {}, b))),
  );
  const pledgeEl = $('#comm-pledge-out');
  if (adv.pledge) {
    pledgeEl.textContent = `Illustrative modeled scenario (${adv.pledge.households} households × ${adv.pledge.km} km ${adv.pledge.fromLabel} → ${adv.pledge.toLabel}): avoids ≈${adv.pledge.co2SavedKg} kg CO₂ and ≈${adv.pledge.pmSavedG} g PM2.5 per month (not recorded community commitments).`;
  } else {
    pledgeEl.textContent = factorsCover(state.analysis.countryCode)
      ? 'Enter a one-way commute distance in Your household plan above to preview an illustrative neighbourhood commute scenario.'
      : 'Neighbourhood commute scenario factors are enabled for South Asian cities only.';
  }
}

async function copyBulletin() {
  if (!state.analysis) return;
  const households = Number($('#comm-households').value) || 10;
  const adv = communityAdvisory(state.analysis, { kind: state.commKind, households, profile: readProfile() });
  const text = `${adv.title}\n${adv.bullets.map((b) => `• ${b}`).join('\n')}\nVia Kohra: ${liveShareUrl(state.loc, state.cond)}`;
  try {
    await navigator.clipboard.writeText(text);
    status('Copied neighbourhood/school bulletin.');
  } catch {
    status('Clipboard blocked by browser; select the bulletin text manually.');
  }
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    status(okMsg);
  } catch {
    $('#share-raw').focus();
    $('#share-raw').select();
    status('Clipboard access is blocked in this browser. Copy the highlighted summary below.');
  }
}

async function share() {
  const a = state.analysis;
  if (!a) return;
  const text = buildShareSummary(a, state.loc, state.cond);
  try {
    if (navigator.share) {
      await navigator.share({ title: 'Today’s air', text, url: liveShareUrl(state.loc, state.cond) });
      return;
    }
  } catch (e) {
    if (e.name === 'AbortError') return;
  }
  renderShareCard(a, text, $('#share-card'), $('#share-raw'), $('#share-panel'));
  await copyText(text, 'Copied today’s air summary. Paste it into your family or building group.');
}

$('#share').addEventListener('click', share);
$('#pin-city').addEventListener('click', togglePinCity);
$('#share-copy').addEventListener('click', () => copyText($('#share-raw').value, 'Copied today’s air summary.'));
$('#share-link').addEventListener('click', () => copyText(liveShareUrl(state.loc, state.cond), 'Copied live link with preview card.'));
$('#share-png').addEventListener('click', () => downloadOgPng(state.loc, state.cond, state.analysis, status));
$('#share-ics').addEventListener('click', () => downloadCalendarIcs(state.analysis, status));
$('#share-close').addEventListener('click', () => { $('#share-panel').hidden = true; $('#share').focus(); });

state.lang = store.get().lang === 'hi' ? 'hi' : 'en';
initSearch();
initForms();
applyLanguage();
renderSavedPlaces();
checkAiHealth();

const params = new URLSearchParams(location.search);
const qLat = Number(params.get('lat'));
const qLon = Number(params.get('lon'));
const initialLoc = (params.has('lat') && params.has('lon') && Number.isFinite(qLat) && Number.isFinite(qLon))
  ? { lat: qLat, lon: qLon, name: params.get('name') || 'Shared city', countryCode: params.get('cc') || '' }
  : store.get().loc;
if (initialLoc) {
  $('#quick-cities').hidden = true;
  $('#place').textContent = `${initialLoc.name} · loading live data…`;
  $('#headline').textContent = 'Fetching live air quality and forecast…';
  loadPlace(initialLoc);
}

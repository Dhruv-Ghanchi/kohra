import { analyze, commuteSwap, factorsCover, indoorScenarios, isLid, MODES, SOURCES, when } from './engine.js';
import { createHaze } from './haze.js';

const $ = (s) => document.querySelector(s);
const WHO_24H = 15; // WHO 2021 guideline, µg/m³ PM2.5, 24-hour mean
const STORE = 'kohra:v1';
const state = { loc: null, cond: null, analysis: null };
const haze = createHaze($('#haze'));

/** Safe element builder: text only ever goes through textContent. */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
const svg = (tag, attrs = {}, text) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
};
const hhmm = (t) => t.slice(11, 16);
const fmt = (n, d = 0) => (n == null ? '–' : Number(n).toFixed(d));
const status = (msg) => { $('#status').textContent = msg; };

// US EPA 2024 PM2.5 breakpoints -> band key, for colouring raw concentrations.
const pmBand = (pm) => (pm <= 9 ? 'good' : pm <= 35.4 ? 'moderate' : pm <= 55.4 ? 'usg' : pm <= 125.4 ? 'unhealthy' : pm <= 225.4 ? 'very' : 'hazardous');

async function api(path, body, signal) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal } : { signal });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

const store = {
  get() { try { return JSON.parse(localStorage.getItem(STORE)) ?? {}; } catch { return {}; } },
  set(v) { try { localStorage.setItem(STORE, JSON.stringify({ ...store.get(), ...v })); } catch { /* storage off */ } },
};

/* ---------- location ---------- */

let loadSeq = 0;
async function loadPlace(loc) {
  const seq = ++loadSeq;
  state.loc = loc;
  status(`Fetching live air and weather for ${loc.name}…`);
  try {
    const cond = await api(`/api/conditions?lat=${loc.lat}&lon=${loc.lon}&name=${encodeURIComponent(loc.name)}`);
    if (seq !== loadSeq) return; // a newer place was chosen meanwhile
    if (cond.nowIdx < 0) throw new Error('The forecast did not include the current hour. Try again shortly.');
    state.cond = cond;
    store.set({ loc });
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

  const close = () => { list.hidden = true; active = -1; input.removeAttribute('aria-activedescendant'); };
  const choose = (r) => { close(); input.value = r.name; loadPlace({ lat: r.lat, lon: r.lon, name: r.name }); };
  const mark = () => [...list.children].forEach((li, i) => {
    li.setAttribute('aria-selected', String(i === active));
    if (i === active) input.setAttribute('aria-activedescendant', li.id);
  });

  input.addEventListener('input', () => {
    clearTimeout(timer);
    ctrl?.abort();
    const q = input.value.trim();
    if (q.length < 2) return close();
    list.replaceChildren(h('li', { role: 'option', 'aria-disabled': 'true' }, 'Searching…'));
    list.hidden = false;
    items = [];
    timer = setTimeout(async () => {
      ctrl = new AbortController();
      try {
        items = (await api(`/api/geocode?q=${encodeURIComponent(q)}`, undefined, ctrl.signal)).results;
        list.replaceChildren(...items.map((r, i) => {
          const li = h('li', { role: 'option', id: `opt-${i}` }, r.name, h('small', {}, r.region));
          li.addEventListener('click', () => choose(r));
          return li;
        }));
        if (!items.length) list.replaceChildren(h('li', { role: 'option', 'aria-disabled': 'true' }, 'No place by that name. Check the spelling.'));
        list.hidden = false;
      } catch (e) { if (e.name !== 'AbortError') status(e.message); }
    }, 300);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { active = (active + 1) % items.length; mark(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = (active - 1 + items.length) % items.length; mark(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(items[Math.max(active, 0)]); }
    else if (e.key === 'Escape') close();
  });
  $('#search').addEventListener('submit', (e) => e.preventDefault());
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
}

/* ---------- profile ---------- */

function readProfile() {
  const f = new FormData($('#profile'));
  const hour = f.get('usualHour');
  return {
    kids: f.has('kids'), elderly: f.has('elderly'), respiratory: f.has('respiratory'),
    commute: f.get('commute'), commuteKm: Number(f.get('commuteKm')) || null,
    usualHour: hour === '' ? null : Number(hour), activityHours: Number(f.get('activityHours')),
    heating: f.get('heating'), sources: new FormData($('#indoor')).getAll('src'),
  };
}

function initForms() {
  const modeOpts = (sel) => Object.entries(MODES).map(([k, m]) => h('option', { value: k, ...(k === sel ? { selected: '' } : {}) }, m.label));
  $('#commute-select').replaceChildren(...modeOpts('metro'));
  $('#from-mode').replaceChildren(...modeOpts('car'));
  $('#to-mode').replaceChildren(...modeOpts('metro'));
  for (let i = 5; i <= 21; i++) $('#usual-hour').append(h('option', { value: i }, `${String(i).padStart(2, '0')}:00`));
  $('#sources').append(...Object.entries(SOURCES).map(([k, s]) => h('label', {}, h('input', { type: 'checkbox', name: 'src', value: k }), s.label)));

  const saved = store.get().profile;
  if (saved) {
    const f = $('#profile');
    for (const k of ['kids', 'elderly', 'respiratory']) f.elements[k].checked = !!saved[k];
    for (const k of ['commute', 'activityHours', 'heating']) if (saved[k] != null) f.elements[k].value = saved[k];
    if (saved.commuteKm > 0) f.elements.commuteKm.value = saved.commuteKm;
    f.elements.usualHour.value = saved.usualHour ?? '';
    for (const box of $('#indoor').querySelectorAll('[name=src]')) box.checked = saved.sources?.includes(box.value);
    $('#from-mode').value = saved.commute === 'metro' ? 'car' : saved.commute;
  }

  $('#profile').addEventListener('change', () => { store.set({ profile: readProfile() }); renderRulePlan(); });
  $('#profile').addEventListener('submit', (e) => { e.preventDefault(); writePlan(); });
  $('#indoor').addEventListener('input', renderIndoor);
  $('#travel').addEventListener('input', renderTravel);
  $('#ask').addEventListener('submit', (e) => { e.preventDefault(); ask(); });
}

/* ---------- rendering ---------- */

function renderAll() {
  const c = state.cond;
  state.analysis = analyze(c, readProfile());
  const a = state.analysis;
  $('#sections').hidden = false;
  haze.set(a.pm25 ?? a.pm24, a.wind);
  renderHero(a);
  renderDay(c, a);
  renderRulePlan();
  renderIndoor();
  renderTravel();
  $('#updated').textContent = `Data fetched ${new Date(c.fetchedAt).toLocaleString()} for ${c.place} (${c.timezone}). Source: ${c.source}.`;
}

function renderHero(a) {
  $('#place').textContent = `${a.place}, ${hhmm(a.nowT)} local time`;
  const n = a.cigarettes;
  $('#headline').replaceChildren(...(
    n >= 0.5
      ? [`Breathing here for a day is like smoking `, h('span', { class: 'num' }, fmt(n, 1)), ` cigarette${n === 1 ? '' : 's'}.`]
      : ['The air here is fairly clean today, under half a cigarette a day.']),
  );
  $('#caveat').hidden = false;
  $('#share').hidden = false;
  const b = a.band;
  $('#sub').replaceChildren(
    h('span', { class: 'chip', style: `background:var(--b-${b.key})` }, `AQI ${fmt(a.aqi)}`), ` ${b.label}. `,
    `PM2.5 is ${fmt(a.pm25)} µg/m³ now and averaged ${fmt(a.pm24)} over the last 24 hours, ${fmt(a.pm24 / WHO_24H, 1)}× the WHO daily limit. `,
    `Wind ${fmt(a.wind, 1)} m/s, mixing layer ${fmt(a.blh)} m deep.`,
  );
}

function renderDay(c, a) {
  const hrs = c.hours.slice(c.nowIdx, c.nowIdx + 24);
  const W = 720; const H = 240; const top = 24; const base = 196;
  const bw = W / hrs.length;
  const max = Math.max(...hrs.map((x) => x.pm25 ?? 0), 60);
  const y = (v) => base - (v / max) * (base - top);
  const el = $('#chart');
  el.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const nodes = [];

  if (a.outdoor) {
    const i = a.outdoor.best.start - c.nowIdx;
    nodes.push(svg('rect', { x: i * bw, y: top - 18, width: a.outdoor.best.len * bw, height: base - top + 18, fill: '#4f6b45', opacity: 0.14 }));
    nodes.push(svg('text', { x: i * bw + 4, y: top - 6, 'font-size': 13, fill: '#4f6b45', 'font-weight': 700 }, 'cleanest daylight'));
  }
  hrs.forEach((x, i) => {
    if (x.pm25 == null) return;
    nodes.push(svg('rect', { x: i * bw + 1.5, y: y(x.pm25), width: bw - 3, height: base - y(x.pm25), rx: 2, fill: `var(--b-${pmBand(x.pm25)})` },
    ));
    nodes[nodes.length - 1].append(svg('title', {}, `${hhmm(x.t)}: ${fmt(x.pm25)} µg/m³`));
    if (isLid(x)) nodes.push(svg('rect', { x: i * bw, y: base + 4, width: bw, height: 6, fill: '#23271f' }));
    if (i % 3 === 0) nodes.push(svg('text', { x: i * bw + bw / 2, y: base + 30, 'font-size': 13, 'text-anchor': 'middle', fill: '#77756a' }, hhmm(x.t)));
  });
  if (WHO_24H < max) {
    nodes.push(svg('line', { x1: 0, x2: W, y1: y(WHO_24H), y2: y(WHO_24H), stroke: '#23271f', 'stroke-dasharray': '4 4' }));
    nodes.push(svg('text', { x: W - 4, y: y(WHO_24H) - 6, 'font-size': 13, 'font-weight': 700, 'text-anchor': 'end', fill: '#23271f', stroke: '#e6e6dd', 'stroke-width': 4, 'paint-order': 'stroke' }, 'WHO daily limit'));
  }
  el.replaceChildren(...nodes);

  const lidTxt = a.lids.length
    ? `The dark strip marks ${a.lids.reduce((s, l) => s + l.hours, 0)} hours when calm wind and a shallow mixing layer trap smog near the ground.`
    : 'No trapping inversion is forecast in the next 24 hours.';
  $('#chart-title').textContent = `Hourly PM2.5 for ${c.place}, from ${when(hrs[0].t, a.nowT)}. Peak ${fmt(a.peak.pm25)} µg/m³ at ${when(a.peak.t, a.nowT)}. ${lidTxt}`;
  $('#day-lede').textContent = a.outdoor
    ? `The cleanest daylight stretch is ${when(a.outdoor.best.t, a.nowT)} at about ${a.outdoor.best.avg} µg/m³${a.outdoorUnhealthy ? ', which is still unhealthy' : ''}. The worst is ${when(a.outdoor.worst.t, a.nowT)} at ${a.outdoor.worst.avg}.`
    : 'There is no daylight left in the forecast window; plan for tomorrow morning.';

  $('#hour-table').replaceChildren(
    h('thead', {}, h('tr', {}, ['Time', 'PM2.5 µg/m³', 'US AQI', 'Wind m/s', 'Mixing layer m', 'Temp °C'].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, hrs.map((x) => h('tr', {}, h('th', { scope: 'row' }, when(x.t, a.nowT)), h('td', {}, fmt(x.pm25)), h('td', {}, fmt(x.aqi)), h('td', {}, fmt(x.wind, 1)), h('td', {}, fmt(x.blh)), h('td', {}, fmt(x.temp, 1))))),
  );
}

function stepList(steps) {
  return h('ol', { class: 'steps' }, steps.map((s, i) => h('li', { 'data-cat': s.category, style: `--i:${i}` },
    s.when ? h('span', { class: 'when' }, s.when) : null, h('span', { class: 'cat' }, s.category),
    h('p', { class: 'act' }, s.action), h('p', { class: 'why' }, s.impact))));
}

function renderRulePlan() {
  if (!state.cond) return;
  state.analysis = analyze(state.cond, readProfile());
  const label = { 1: 'Do first', 2: 'Then', 3: 'This week' };
  const steps = state.analysis.actions.map((x, i, arr) => ({
    when: i && arr[i - 1].priority === x.priority ? '' : label[x.priority], category: x.cat, action: x.text, impact: x.why,
  }));
  $('#plan-out').replaceChildren(h('p', {}, 'Worked out from the live forecast and your answers above. Press "Write my plan" for a version explained by Gemini.'), stepList(steps));
}

async function writePlan() {
  const btn = $('#plan-btn');
  btn.disabled = true; btn.textContent = 'Writing your plan…';
  try {
    const r = await api('/api/plan', { ...state.loc, name: state.loc.name, profile: readProfile() });
    if (!r.ai) {
      renderRulePlan();
      $('#plan-out').prepend(h('p', { class: 'ai-tag' }, r.aiError ?? 'Gemini is not set up on this server, so this plan comes from the built-in rules only.'));
    } else {
      $('#plan-out').replaceChildren(h('p', {}, r.plan.summary), stepList(r.plan.steps), h('p', { class: 'ai-tag' }, 'Written by Gemini from the live numbers above.'));
    }
  } catch (e) {
    $('#plan-out').prepend(h('p', { class: 'msg err' }, e.message));
  } finally {
    btn.disabled = false; btn.textContent = 'Write my plan';
  }
}

function renderIndoor() {
  if (!state.cond) return;
  const f = new FormData($('#indoor'));
  const outdoor = state.analysis.pm25 ?? state.analysis.pm24;
  const rows = [{ label: 'Outside right now', pm: outdoor }, ...indoorScenarios({
    outdoor, volume: Number(f.get('volume')), cadr: Number(f.get('cadr')) || 0, sources: f.getAll('src'),
  })];
  const max = Math.max(...rows.map((r) => r.pm), 1);
  $('#indoor-out').replaceChildren(...rows.map((r) => h('li', {},
    h('span', {}, r.label),
    h('div', { class: 'track', role: 'img', 'aria-label': `${r.label}: ${fmt(r.pm)} micrograms per cubic metre` },
      h('div', { class: 'fill', style: `width:${(r.pm / max) * 100}%;background:var(--b-${pmBand(r.pm)})` })),
    h('span', { class: 'val' }, `${fmt(r.pm)} µg/m³ · ${fmt(r.pm / WHO_24H, 1)}× WHO limit`))));
  store.set({ profile: readProfile() });
}

function renderTravel() {
  if (!state.cond) return;
  const f = new FormData($('#travel'));
  const from = f.get('from'); const to = f.get('to');
  if (!factorsCover(state.cond.lat, state.cond.lon)) {
    $('#travel-out').replaceChildren(h('p', { class: 'lede' }, 'Commute estimates use South Asian city emission factors, so they are only shown for places in South Asia.'));
    return;
  }
  const rawKm = Number(f.get('km'));
  if (!rawKm || rawKm <= 0) {
    $('#travel-out').replaceChildren(h('p', { class: 'lede' }, 'Enter how far you travel each way to see what switching would change.'));
    return;
  }
  const km = Math.min(rawKm, 100);
  const s = commuteSwap({ km, from, to, ambientPm: state.analysis.pm25 ?? state.analysis.pm24 });
  const sign = (n) => (n > 0 ? 'good' : n < 0 ? 'bad' : '');
  const item = (dt, dd, cls) => h('div', {}, h('dt', {}, dt), h('dd', { class: cls }, dd));
  $('#travel-out').replaceChildren(
    item('CO₂ avoided each month (climate)', `${fmt(s.co2SavedKg, 1)} kg`, sign(s.co2SavedKg)),
    item('PM2.5 kept out of local air each month', `${fmt(s.pmSavedG, 1)} g`, sign(s.pmSavedG)),
    item('Smog you breathe per trip', `${s.doseChangePct > 0 ? '+' : ''}${fmt(s.doseChangePct)}%`, sign(-s.doseChangePct)),
    item('Time per trip', `${s.minutesChange > 0 ? '+' : ''}${s.minutesChange} min`, ''),
  );
}

async function ask() {
  const input = $('#question');
  const q = input.value.trim();
  if (!q || !state.loc) return;
  const chat = $('#chat');
  chat.append(h('p', { class: 'msg me' }, q));
  input.value = '';
  const pending = h('p', { class: 'msg bot' }, 'Thinking with today’s numbers…');
  chat.append(pending);
  try {
    const r = await api('/api/ask', { ...state.loc, question: q, profile: readProfile() });
    pending.textContent = r.answer;
  } catch (e) {
    pending.className = 'msg err';
    pending.textContent = e.message;
  }
}

async function share() {
  const a = state.analysis;
  if (!a) return;
  const text = `Air in ${a.place} at ${hhmm(a.nowT)}: AQI ${fmt(a.aqi)} (${a.band.label}), PM2.5 ${fmt(a.pm25)} µg/m³.`
    + (a.outdoor ? ` Cleanest time to be outside: ${hhmm(a.outdoor.best.t)}.` : '')
    + ' Model estimate from Open-Meteo/CAMS, via Kohra.';
  try {
    if (navigator.share) { await navigator.share({ title: 'Today\u2019s air', text, url: location.origin }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  try {
    await navigator.clipboard.writeText(text);
    status('Copied today\u2019s air summary. Paste it into your family or building group.');
  } catch { status('Sharing is blocked in this browser. Select the summary text above to copy it.'); }
}

$('#share').addEventListener('click', share);
initSearch();
initForms();
const last = store.get().loc;
if (last) loadPlace(last);

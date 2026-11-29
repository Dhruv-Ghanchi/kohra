// Interactive 24h / 48h forecast SVG chart (roving tabindex) + accessible hourly table.
import { fmt, h, hhmm } from './core.js';
import { band, compassLabel, formatPm, isLid, LID_MAX_BLH_M, lidPmFloor, pmBand, when, WHO_24H_PM25 } from './engine.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const INK = '#23271f';
const MUTED = '#5f5d54';
const HALO = { stroke: '#ddded4', 'stroke-width': 4, 'paint-order': 'stroke' };
const hourOf = (t) => Number(t.slice(11, 13));

const svg = (tag, attrs = {}, text) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
};

/** The hour is a smog lid worth flagging: calm, shallow air that is also dirty enough to matter. */
const isSmogLid = (x, sensitive) => isLid(x) && (x.pm25 ?? 0) > lidPmFloor(sensitive);

export function updateHourReadout(hrs, idx, a, el) {
  const x = hrs[idx];
  if (!x) return;
  const b = band(x.aqi ?? 0);
  const dir = compassLabel(x.windDir);
  const parts = [
    when(x.t, a.nowT),
    x.pm25 == null ? null : `PM2.5 ${formatPm(x.pm25)} µg/m³`,
    x.aqi == null ? null : `US AQI ${fmt(x.aqi)} (${b.label})`,
    x.pm10 == null ? null : `PM10 ${formatPm(x.pm10)}`,
    x.no2 == null ? null : `NO₂ ${formatPm(x.no2)}`,
    x.wind == null ? null : `Wind ${fmt(x.wind, 1)} m/s${dir ? ` ${dir}` : ''}`,
    x.blh == null ? null : `Air layer ${fmt(x.blh)} m`,
    x.rh == null ? null : `RH ${fmt(x.rh)}%`,
    isSmogLid(x, a.sensitive) ? 'Smog-trapping lid' : null,
  ].filter(Boolean);
  el.textContent = parts.join(' · ');
}

const swatch = (style, label, cls = 'swatch') => h('li', {}, h('span', { class: cls, style }), label);
const LID_SWATCH = (label) => swatch(undefined, label, 'swatch lid-swatch');
const LEGENDS = {
  bands: () => [
    swatch('background:var(--b-good)', 'Good'),
    swatch('background:var(--b-moderate)', 'Moderate'),
    swatch('background:var(--b-usg)', 'Sensitive'),
    swatch('background:var(--b-unhealthy)', 'Unhealthy'),
    swatch('background:var(--b-very)', 'Very unhealthy+'),
    LID_SWATCH('Smog-trapping lid'),
  ],
  gases: () => [
    swatch('background:var(--b-usg)', 'PM10 coarse dust (µg/m³)'),
    swatch('background:var(--soot)', 'NO₂ traffic/combustion (µg/m³)'),
  ],
  lid: () => [
    swatch('background:var(--lichen)', 'Air layer height (m): lower means smoke stays near the ground'),
    swatch('background:var(--sodium)', 'Wind speed (m/s line)'),
    LID_SWATCH('Smog trapped (calm, low air layer)'),
  ],
};

function renderLegend(metric, el) {
  const key = metric === 'pm25' || metric === 'aqi' ? 'bands' : metric === 'gases' ? 'gases' : 'lid';
  el.replaceChildren(...LEGENDS[key]());
}

// What each chart metric plots, how its bars are coloured, and how a bar is described.
const METRICS = {
  pm25: { value: (x) => x.pm25, fill: (v) => `var(--b-${pmBand(v)})`, label: (v) => `${fmt(v)} µg/m³` },
  aqi: { value: (x) => x.aqi, fill: (v) => `var(--b-${band(v).key})`, label: (v) => `US AQI ${fmt(v)}` },
  gases: { value: (x) => x.pm10, fill: () => 'var(--b-usg)', label: (v) => `${fmt(v)} µg/m³` },
  lid: { value: (x) => x.blh, fill: (v, x) => (x.blh < LID_MAX_BLH_M ? '#84375a' : '#4f6b45'), label: (v) => `Air layer ${fmt(v)} m` },
};

/** Fixed plot geometry plus the y-scale for the values on screen. */
function chartLayout(hrs, metric) {
  const left = 42;
  const W = hrs.length > 24 ? 1040 : 760;
  const top = 28;
  const base = 198;
  const bw = (W - left - 8) / Math.max(hrs.length, 1);
  const isLidMetric = metric === 'lid';
  const maxRaw = Math.max(...hrs.map((x) => METRICS[metric].value(x) ?? 0), isLidMetric ? 600 : 60);
  let step = 200;
  if (!isLidMetric) step = maxRaw <= 80 ? 20 : 50;
  const max = Math.ceil(maxRaw / step) * step;
  const y = (v) => base - (Math.min(v, max) / max) * (base - top);
  return { left, W, H: 250, top, base, bw, max, y };
}

function nightShading(c, hrs, { left, top, base, bw }) {
  const sunriseH = hourOf(c.sunrise ?? 'T06');
  const sunsetH = hourOf(c.sunset ?? 'T18');
  return hrs.flatMap((x, i) => {
    const hr = hourOf(x.t);
    return hr < sunriseH || hr >= sunsetH
      ? [svg('rect', { x: left + i * bw, y: top, width: bw, height: base - top, fill: INK, opacity: 0.05 })]
      : [];
  });
}

function gridLines({ left, W, max, y }) {
  return [0, Math.round(max / 2), max].flatMap((val) => [
    svg('line', { x1: left, x2: W - 4, y1: y(val), y2: y(val), stroke: '#c9c7b8', 'stroke-width': 1 }),
    svg('text', { x: left - 6, y: y(val) + 4, 'font-size': 12, 'text-anchor': 'end', fill: MUTED }, String(val)),
  ]);
}

/** Highlight band and label for a best (or least bad) outdoor window. */
function windowHighlight(win, unhealthy, dayTag, startIdx, hrs, { left, top, base, bw }) {
  if (!win) return [];
  const i = win.best.start - startIdx;
  if (i < 0 || i >= hrs.length) return [];
  const len = Math.min(win.best.len, hrs.length - i);
  const rightEdge = i > hrs.length * 0.68;
  return [
    svg('rect', { x: left + i * bw, y: top - 18, width: len * bw, height: base - top + 18, fill: unhealthy ? '#c98a1c' : '#4f6b45', opacity: 0.16 }),
    svg('text', {
      x: rightEdge ? left + (i + len) * bw - 4 : left + i * bw + 4,
      y: top - 6,
      'font-size': 13,
      'text-anchor': rightEdge ? 'end' : 'start',
      fill: unhealthy ? INK : '#35492e',
      'font-weight': 700,
    }, unhealthy ? `least bad ${dayTag}` : `best est. ${dayTag}`),
  ];
}

function usualHourMarker(usualHour, hrs, { left, top, base, bw }) {
  if (!Number.isInteger(usualHour)) return [];
  const uIdx = hrs.findIndex((x) => hourOf(x.t) === usualHour);
  if (uIdx < 0) return [];
  const ux = left + uIdx * bw + bw / 2;
  return [
    svg('line', { x1: ux, x2: ux, y1: top, y2: base, stroke: '#84375a', 'stroke-width': 2, 'stroke-dasharray': '3 3' }),
    svg('text', {
      x: ux,
      y: top + 12,
      'font-size': 11,
      'font-weight': 700,
      'text-anchor': uIdx > hrs.length * 0.72 ? 'end' : 'start',
      fill: '#84375a',
    }, `Your ${String(usualHour).padStart(2, '0')}:00`),
  ];
}

/**
 * Focusable bars with roving tabindex: arrows/Home/End move focus; focus, click, Enter or Space selects
 * the hour. `aria-pressed` tells screen readers which hour is selected (the outline is visual only).
 */
function hourBar({ x, i, val, metric, a, hrs, layout, barEls, safeSel, onSelect, readout }) {
  const { left, base, bw, y } = layout;
  const barLabel = `${when(x.t, a.nowT)}: ${METRICS[metric].label(val)} · Wind ${fmt(x.wind, 1)} m/s`;
  const bar = svg('rect', {
    x: left + i * bw + 1.5,
    y: y(val),
    width: Math.max(bw - 3, 2),
    height: Math.max(base - y(val), 1),
    rx: 2,
    fill: METRICS[metric].fill(val, x),
    tabindex: i === safeSel ? '0' : '-1',
    role: 'button',
    'aria-pressed': String(i === safeSel),
    'aria-label': barLabel,
  });
  bar.append(svg('title', {}, barLabel));
  const select = () => {
    onSelect(i);
    updateHourReadout(hrs, i, a, readout);
    for (const bEl of barEls) {
      const isThis = bEl === bar;
      bEl.setAttribute('tabindex', isThis ? '0' : '-1');
      bEl.setAttribute('aria-pressed', String(isThis));
      bEl.setAttribute('stroke', isThis ? INK : 'none');
    }
    bar.setAttribute('stroke-width', '2');
  };
  bar.addEventListener('click', select);
  bar.addEventListener('focus', select);
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      select();
      return;
    }
    const pos = barEls.indexOf(bar);
    const next = { ArrowRight: pos + 1, ArrowLeft: pos - 1, Home: 0, End: barEls.length - 1 }[e.key];
    if (next == null || next < 0 || next >= barEls.length) return;
    e.preventDefault();
    barEls[next].focus();
  });
  barEls.push(bar);
  return bar;
}

const missingBar = (i, { left, base, bw }) =>
  svg('rect', { x: left + i * bw + 1.5, y: base - 6, width: Math.max(bw - 3, 2), height: 6, fill: 'none', stroke: MUTED, 'stroke-dasharray': '2 2' });

/** Dashed reference line with a haloed label (WHO guideline or lid ceiling). */
const referenceLine = (value, text, fontSize, { left, W, y }) => [
  svg('line', { x1: left, x2: W - 4, y1: y(value), y2: y(value), stroke: INK, 'stroke-dasharray': '4 4' }),
  svg('text', { x: W - 6, y: y(value) - 6, 'font-size': fontSize, 'font-weight': 700, 'text-anchor': 'end', fill: INK, ...HALO }, text),
];

function overlays(metric, { no2Pts, windPts }, layout) {
  if (metric === 'gases' && no2Pts.length > 1) {
    return [svg('polyline', { points: no2Pts.join(' '), fill: 'none', stroke: INK, 'stroke-width': 2.5 })];
  }
  if (metric === 'lid' && windPts.length > 1) {
    const wind = svg('polyline', { points: windPts.join(' '), fill: 'none', stroke: '#e39b2d', 'stroke-width': 2.5 });
    return LID_MAX_BLH_M < layout.max
      ? [wind, ...referenceLine(LID_MAX_BLH_M, `${LID_MAX_BLH_M} m trap ceiling`, 12, layout)]
      : [wind];
  }
  if (metric === 'pm25' && WHO_24H_PM25 < layout.max) {
    return referenceLine(WHO_24H_PM25, `WHO 24h guideline (${WHO_24H_PM25})`, 13, layout);
  }
  return [];
}

function todayLede(a) {
  if (!a.outdoor) return 'No daylight hours left today.';
  const best = when(a.outdoor.best.t, a.nowT);
  const avoid = `${when(a.outdoor.worst.t, a.nowT)} (${formatPm(a.outdoor.worst.avg)})`;
  return a.outdoorUnhealthy
    ? `The air is bad all day. If you must go out, ${best} is the least bad time (about ${formatPm(a.outdoor.best.avg)} µg/m³). Avoid ${avoid}.`
    : `Best time to be outside: ${best} (about ${formatPm(a.outdoor.best.avg)} µg/m³). Worst: ${avoid}.`;
}

function tomorrowLede(a) {
  const at = `${when(a.tomorrowOutdoor.best.t, a.nowT)} (about ${formatPm(a.tomorrowOutdoor.best.avg)} µg/m³`;
  return a.tomorrowOutdoorUnhealthy ? `Tomorrow’s least bad time: ${at}, still unhealthy).` : `Tomorrow’s best time: ${at}).`;
}

function hourlyTable(hrs, a) {
  return [
    h('thead', {}, h('tr', {}, ['Time', 'PM2.5', 'US AQI', 'PM10', 'NO₂', 'Wind m/s', 'Air layer m', 'RH %', 'Temp °C'].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, hrs.map((x) => h('tr', {},
      h('th', { scope: 'row' }, when(x.t, a.nowT)),
      h('td', {}, formatPm(x.pm25)), h('td', {}, fmt(x.aqi)), h('td', {}, formatPm(x.pm10)),
      h('td', {}, formatPm(x.no2)), h('td', {}, fmt(x.wind, 1)), h('td', {}, fmt(x.blh)),
      h('td', {}, fmt(x.rh)), h('td', {}, fmt(x.temp, 1))))),
  ];
}

export function renderDayChart({ c, a, chartHours, chartMetric: requested, selectedIdx, usualHour, onSelect, dom }) {
  const chartMetric = Object.hasOwn(METRICS, requested) ? requested : 'pm25';
  const hrs = c.hours.slice(c.nowIdx, c.nowIdx + chartHours);
  const layout = chartLayout(hrs, chartMetric);
  const { left, W, H, top, base, bw, y } = layout;
  dom.chart.setAttribute('viewBox', `0 0 ${W} ${H}`);
  dom.chart.style.minWidth = hrs.length > 24 ? '880px' : '';

  const nodes = [...nightShading(c, hrs, layout), ...gridLines(layout)];
  if (chartMetric !== 'lid') {
    nodes.push(...windowHighlight(a.outdoor, a.outdoorUnhealthy, 'daylight', c.nowIdx, hrs, layout));
    if (hrs.length > 24) nodes.push(...windowHighlight(a.tomorrowOutdoor, a.tomorrowOutdoorUnhealthy, 'tomorrow', c.nowIdx, hrs, layout));
  }
  nodes.push(...usualHourMarker(usualHour, hrs, layout));

  const barEls = [];
  const lines = { no2Pts: [], windPts: [] };
  const safeSel = Math.min(Math.max(selectedIdx, 0), Math.max(hrs.length - 1, 0));
  const labelStep = hrs.length > 24 ? 6 : 3;
  hrs.forEach((x, i) => {
    const xPos = left + i * bw;
    const val = METRICS[chartMetric].value(x);
    nodes.push(val == null
      ? missingBar(i, layout)
      : hourBar({ x, i, val, metric: chartMetric, a, hrs, layout, barEls, safeSel, onSelect, readout: dom.readout }));

    if (chartMetric === 'gases' && x.no2 != null) lines.no2Pts.push(`${xPos + bw / 2},${y(x.no2)}`);
    if (chartMetric === 'lid' && x.wind != null) lines.windPts.push(`${xPos + bw / 2},${base - Math.min(x.wind / 8, 1) * (base - top)}`);

    if (chartMetric === 'lid' ? isLid(x) : isSmogLid(x, a.sensitive)) {
      nodes.push(svg('rect', { x: xPos, y: base + 4, width: bw, height: 6, fill: INK }));
    }
    if (i % labelStep === 0) {
      nodes.push(svg('text', { x: xPos + bw / 2, y: base + 29, 'font-size': 13, 'text-anchor': 'middle', fill: MUTED }, hhmm(x.t)));
    }
  });
  nodes.push(...overlays(chartMetric, lines, layout));

  dom.chart.replaceChildren(...nodes);
  renderLegend(chartMetric, dom.legend);
  updateHourReadout(hrs, safeSel, a, dom.readout);

  const lidTxt = a.lids.length
    ? `The dark strip marks ${a.lids.reduce((s, l) => s + l.hours, 0)} hours when still air traps smoke near the ground.`
    : 'No trapped-smog hours are forecast.';
  dom.title.textContent = `Hourly forecast for ${c.place} from ${when(hrs[0].t, a.nowT)}. Worst hour: ${when(a.peak.t, a.nowT)} at ${formatPm(a.peak.pm25)} µg/m³ PM2.5. ${lidTxt}`;
  dom.dayLede.textContent = todayLede(a);
  dom.tomorrowLede.hidden = !a.tomorrowOutdoor;
  if (a.tomorrowOutdoor) dom.tomorrowLede.textContent = tomorrowLede(a);
  dom.table.replaceChildren(...hourlyTable(hrs, a));
}

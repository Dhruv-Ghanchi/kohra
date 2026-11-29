// Interactive 24h / 48h forecast SVG chart (roving tabindex) + accessible hourly table.
import { band, formatPm, isLid, when } from './engine.js';

const WHO_24H = 15;
const pmBand = (pm) => (pm <= 9 ? 'good' : pm <= 35.4 ? 'moderate' : pm <= 55.4 ? 'usg' : pm <= 125.4 ? 'unhealthy' : pm <= 225.4 ? 'very' : 'hazardous');
const hhmm = (t) => t.slice(11, 16);
const fmt = (n, d = 0) => (n == null ? '–' : Number(n).toFixed(d));

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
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

function compassPoint(deg) {
  if (deg == null || !Number.isFinite(Number(deg))) return '';
  const pts = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return pts[Math.round((((Number(deg) % 360) + 360) % 360) / 45) % 8];
}

export function updateHourReadout(hrs, idx, a, el) {
  const x = hrs[idx];
  if (!x) return;
  const b = band(x.aqi ?? 0);
  const lid = isLid(x) && (x.pm25 ?? 0) > (a.sensitive ? 15 : 35.4);
  const dir = compassPoint(x.windDir);
  const parts = [
    when(x.t, a.nowT),
    x.pm25 == null ? null : `PM2.5 ${formatPm(x.pm25)} µg/m³`,
    x.aqi == null ? null : `US AQI ${fmt(x.aqi)} (${b.label})`,
    x.pm10 == null ? null : `PM10 ${formatPm(x.pm10)}`,
    x.no2 == null ? null : `NO₂ ${formatPm(x.no2)}`,
    x.wind == null ? null : `Wind ${fmt(x.wind, 1)} m/s${dir ? ` ${dir}` : ''}`,
    x.blh == null ? null : `Mixing ${fmt(x.blh)} m`,
    x.rh == null ? null : `RH ${fmt(x.rh)}%`,
    lid ? 'Smog-trapping lid' : null,
  ].filter(Boolean);
  el.textContent = parts.join(' · ');
}

function renderLegend(metric, el) {
  if (metric === 'pm25' || metric === 'aqi') {
    el.replaceChildren(
      h('li', {}, h('span', { class: 'swatch', style: 'background:var(--b-good)' }), 'Good'),
      h('li', {}, h('span', { class: 'swatch', style: 'background:var(--b-moderate)' }), 'Moderate'),
      h('li', {}, h('span', { class: 'swatch', style: 'background:var(--b-usg)' }), 'Sensitive'),
      h('li', {}, h('span', { class: 'swatch', style: 'background:var(--b-unhealthy)' }), 'Unhealthy'),
      h('li', {}, h('span', { class: 'swatch', style: 'background:var(--b-very)' }), 'Very unhealthy+'),
      h('li', {}, h('span', { class: 'swatch lid-swatch' }), 'Smog-trapping lid'),
    );
  } else if (metric === 'gases') {
    el.replaceChildren(
      h('li', {}, h('span', { class: 'swatch', style: 'background:var(--b-usg)' }), 'PM10 coarse dust (µg/m³)'),
      h('li', {}, h('span', { class: 'swatch', style: 'background:var(--soot)' }), 'NO₂ traffic/combustion (µg/m³)'),
    );
  } else {
    el.replaceChildren(
      h('li', {}, h('span', { class: 'swatch', style: 'background:var(--lichen)' }), 'Mixing layer height (m)'),
      h('li', {}, h('span', { class: 'swatch', style: 'background:var(--sodium)' }), 'Wind speed (m/s line)'),
      h('li', {}, h('span', { class: 'swatch lid-swatch' }), 'Shallow <400 m & calm <2 m/s'),
    );
  }
}

export function renderDayChart({ c, a, chartHours, chartMetric, selectedIdx, usualHour, onSelect, dom }) {
  const hrs = c.hours.slice(c.nowIdx, c.nowIdx + chartHours);
  const left = 42;
  const W = hrs.length > 24 ? 1040 : 760;
  const H = 250;
  const top = 28;
  const base = 198;
  const plotW = W - left - 8;
  const bw = plotW / Math.max(hrs.length, 1);
  dom.chart.setAttribute('viewBox', `0 0 ${W} ${H}`);
  dom.chart.style.minWidth = hrs.length > 24 ? '880px' : '';
  const nodes = [];

  const sunriseH = Number((c.sunrise ?? 'T06').slice(11, 13));
  const sunsetH = Number((c.sunset ?? 'T18').slice(11, 13));
  const lidPmFloor = a.sensitive ? 15 : 35.4;

  hrs.forEach((x, i) => {
    const hr = Number(x.t.slice(11, 13));
    if (hr < sunriseH || hr >= sunsetH) {
      nodes.push(svg('rect', { x: left + i * bw, y: top, width: bw, height: base - top, fill: '#23271f', opacity: 0.05 }));
    }
  });

  const valueFor = (x) => (chartMetric === 'aqi' ? x.aqi : chartMetric === 'gases' ? x.pm10 : chartMetric === 'lid' ? x.blh : x.pm25);
  const maxRaw = Math.max(...hrs.map((x) => valueFor(x) ?? 0), chartMetric === 'lid' ? 600 : 60);
  const max = chartMetric === 'lid'
    ? Math.ceil(maxRaw / 200) * 200
    : maxRaw <= 80 ? Math.ceil(maxRaw / 20) * 20 : Math.ceil(maxRaw / 50) * 50;
  const y = (v) => base - (Math.min(v, max) / max) * (base - top);

  for (const val of [0, Math.round(max / 2), max]) {
    const yy = y(val);
    nodes.push(svg('line', { x1: left, x2: W - 4, y1: yy, y2: yy, stroke: '#c9c7b8', 'stroke-width': 1 }));
    nodes.push(svg('text', { x: left - 6, y: yy + 4, 'font-size': 12, 'text-anchor': 'end', fill: '#5f5d54' }, String(val)));
  }

  const drawWindow = (win, unhealthy, dayTag) => {
    if (!win || chartMetric === 'lid') return;
    const i = win.best.start - c.nowIdx;
    if (i < 0 || i >= hrs.length) return;
    const len = Math.min(win.best.len, hrs.length - i);
    const highlightColor = unhealthy ? '#c98a1c' : '#4f6b45';
    const labelColor = unhealthy ? '#23271f' : '#35492e';
    const labelText = unhealthy ? `least bad ${dayTag}` : `best est. ${dayTag}`;
    const rightEdge = i > hrs.length * 0.68;
    nodes.push(svg('rect', { x: left + i * bw, y: top - 18, width: len * bw, height: base - top + 18, fill: highlightColor, opacity: 0.16 }));
    nodes.push(svg('text', {
      x: rightEdge ? left + (i + len) * bw - 4 : left + i * bw + 4,
      y: top - 6,
      'font-size': 13,
      'text-anchor': rightEdge ? 'end' : 'start',
      fill: labelColor,
      'font-weight': 700,
    }, labelText));
  };
  drawWindow(a.outdoor, a.outdoorUnhealthy, 'daylight');
  if (hrs.length > 24) drawWindow(a.tomorrowOutdoor, a.tomorrowOutdoorUnhealthy, 'tomorrow');

  if (Number.isInteger(usualHour)) {
    const uIdx = hrs.findIndex((x) => Number(x.t.slice(11, 13)) === usualHour);
    if (uIdx >= 0) {
      const ux = left + uIdx * bw + bw / 2;
      nodes.push(svg('line', { x1: ux, x2: ux, y1: top, y2: base, stroke: '#84375a', 'stroke-width': 2, 'stroke-dasharray': '3 3' }));
      nodes.push(svg('text', {
        x: ux,
        y: top + 12,
        'font-size': 11,
        'font-weight': 700,
        'text-anchor': uIdx > hrs.length * 0.72 ? 'end' : 'start',
        fill: '#84375a',
      }, `Your ${String(usualHour).padStart(2, '0')}:00`));
    }
  }

  const barEls = [];
  const windPts = [];
  const no2Pts = [];
  const safeSel = Math.min(Math.max(selectedIdx, 0), Math.max(hrs.length - 1, 0));

  hrs.forEach((x, i) => {
    const xPos = left + i * bw;
    const val = valueFor(x);
    if (val != null) {
      const fillColor = chartMetric === 'pm25'
        ? `var(--b-${pmBand(val)})`
        : chartMetric === 'aqi'
          ? `var(--b-${band(val).key})`
          : chartMetric === 'gases'
            ? 'var(--b-usg)'
            : (x.blh < 400 ? '#84375a' : '#4f6b45');
      const metricLabel = chartMetric === 'lid'
        ? `Mixing ${fmt(val)} m`
        : chartMetric === 'aqi'
          ? `US AQI ${fmt(val)}`
          : `${fmt(val)} µg/m³`;
      const barLabel = `${when(x.t, a.nowT)}: ${metricLabel} · Wind ${fmt(x.wind, 1)} m/s`;
      const bar = svg('rect', {
        x: xPos + 1.5,
        y: y(val),
        width: Math.max(bw - 3, 2),
        height: Math.max(base - y(val), 1),
        rx: 2,
        fill: fillColor,
        tabindex: i === safeSel ? '0' : '-1',
        role: 'button',
        'aria-label': barLabel,
      });
      bar.append(svg('title', {}, barLabel));
      const select = () => {
        onSelect(i);
        updateHourReadout(hrs, i, a, dom.readout);
        for (const bEl of barEls) {
          const isThis = bEl === bar;
          bEl.setAttribute('tabindex', isThis ? '0' : '-1');
          bEl.setAttribute('stroke', isThis ? '#23271f' : 'none');
        }
        bar.setAttribute('stroke-width', '2');
      };
      bar.addEventListener('click', select);
      bar.addEventListener('focus', select);
      bar.addEventListener('keydown', (e) => {
        const pos = barEls.indexOf(bar);
        if (e.key === 'ArrowRight' && pos + 1 < barEls.length) { e.preventDefault(); barEls[pos + 1].focus(); }
        else if (e.key === 'ArrowLeft' && pos > 0) { e.preventDefault(); barEls[pos - 1].focus(); }
      });
      barEls.push(bar);
      nodes.push(bar);
    } else {
      nodes.push(svg('rect', { x: xPos + 1.5, y: base - 6, width: Math.max(bw - 3, 2), height: 6, fill: 'none', stroke: '#5f5d54', 'stroke-dasharray': '2 2' }));
    }

    if (chartMetric === 'gases' && x.no2 != null) no2Pts.push(`${xPos + bw / 2},${y(x.no2)}`);
    if (chartMetric === 'lid' && x.wind != null) {
      const wy = base - Math.min(x.wind / 8, 1) * (base - top);
      windPts.push(`${xPos + bw / 2},${wy}`);
    }

    if (isLid(x) && (chartMetric === 'lid' || (x.pm25 ?? 0) > lidPmFloor)) {
      nodes.push(svg('rect', { x: xPos, y: base + 4, width: bw, height: 6, fill: '#23271f' }));
    }
    const step = hrs.length > 24 ? 6 : 3;
    if (i % step === 0) {
      nodes.push(svg('text', { x: xPos + bw / 2, y: base + 29, 'font-size': 13, 'text-anchor': 'middle', fill: '#5f5d54' }, hhmm(x.t)));
    }
  });

  if (chartMetric === 'gases' && no2Pts.length > 1) {
    nodes.push(svg('polyline', { points: no2Pts.join(' '), fill: 'none', stroke: '#23271f', 'stroke-width': 2.5 }));
  }
  if (chartMetric === 'lid' && windPts.length > 1) {
    nodes.push(svg('polyline', { points: windPts.join(' '), fill: 'none', stroke: '#e39b2d', 'stroke-width': 2.5 }));
    if (400 < max) {
      nodes.push(svg('line', { x1: left, x2: W - 4, y1: y(400), y2: y(400), stroke: '#23271f', 'stroke-dasharray': '4 4' }));
      nodes.push(svg('text', { x: W - 6, y: y(400) - 6, 'font-size': 12, 'font-weight': 700, 'text-anchor': 'end', fill: '#23271f', stroke: '#ddded4', 'stroke-width': 4, 'paint-order': 'stroke' }, '400 m trap ceiling'));
    }
  } else if (chartMetric === 'pm25' && WHO_24H < max) {
    nodes.push(svg('line', { x1: left, x2: W - 4, y1: y(WHO_24H), y2: y(WHO_24H), stroke: '#23271f', 'stroke-dasharray': '4 4' }));
    nodes.push(svg('text', { x: W - 6, y: y(WHO_24H) - 6, 'font-size': 13, 'font-weight': 700, 'text-anchor': 'end', fill: '#23271f', stroke: '#ddded4', 'stroke-width': 4, 'paint-order': 'stroke' }, 'WHO 24h guideline (15)'));
  }

  dom.chart.replaceChildren(...nodes);
  renderLegend(chartMetric, dom.legend);
  updateHourReadout(hrs, safeSel, a, dom.readout);

  const lidTxt = a.lids.length
    ? `The dark strip marks ${a.lids.reduce((s, l) => s + l.hours, 0)} hours when calm wind and a shallow mixing layer trap elevated PM2.5 near the ground.`
    : 'No smog-trapping inversion is forecast in the next 24 hours.';
  dom.title.textContent = `Open-Meteo / CAMS hourly API forecast series (global CAMS ~40–45 km, 3-hourly native) for ${c.place}, from ${when(hrs[0].t, a.nowT)}. Peak PM2.5 ${formatPm(a.peak.pm25)} µg/m³ at ${when(a.peak.t, a.nowT)}. ${lidTxt}`;
  dom.dayLede.textContent = a.outdoor
    ? `The ${a.outdoorUnhealthy ? 'least bad estimated' : 'best estimated'} daylight stretch today is ${when(a.outdoor.best.t, a.nowT)} at about ${formatPm(a.outdoor.best.avg)} µg/m³${a.outdoorUnhealthy ? ' (exceeds the EPA 24h reference concentration)' : ''}. The worst is ${when(a.outdoor.worst.t, a.nowT)} at ${formatPm(a.outdoor.worst.avg)}.`
    : 'There is no daylight left in today’s window.';

  if (a.tomorrowOutdoor) {
    dom.tomorrowLede.hidden = false;
    dom.tomorrowLede.textContent = a.tomorrowOutdoorUnhealthy
      ? `Tomorrow’s least bad estimated daylight stretch: ${when(a.tomorrowOutdoor.best.t, a.nowT)} (≈${formatPm(a.tomorrowOutdoor.best.avg)} µg/m³, above the EPA 24h reference level).`
      : `Tomorrow’s best estimated daylight stretch: ${when(a.tomorrowOutdoor.best.t, a.nowT)} (≈${formatPm(a.tomorrowOutdoor.best.avg)} µg/m³).`;
  } else {
    dom.tomorrowLede.hidden = true;
  }

  dom.table.replaceChildren(
    h('thead', {}, h('tr', {}, ['Time', 'PM2.5', 'US AQI', 'PM10', 'NO₂', 'Wind m/s', 'Mixing m', 'RH %', 'Temp °C'].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, hrs.map((x) => h('tr', {},
      h('th', { scope: 'row' }, when(x.t, a.nowT)),
      h('td', {}, formatPm(x.pm25)), h('td', {}, fmt(x.aqi)), h('td', {}, formatPm(x.pm10)),
      h('td', {}, formatPm(x.no2)), h('td', {}, fmt(x.wind, 1)), h('td', {}, fmt(x.blh)),
      h('td', {}, fmt(x.rh)), h('td', {}, fmt(x.temp, 1))))),
  );
}

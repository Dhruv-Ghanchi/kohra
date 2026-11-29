// Share cards, server OG PNG download, and .ics calendar reminder export.
import { formatPm, formatWhoMultiple, outdoorShareText, when } from './engine.js';

const WHO_24H = 15;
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

export function formatStationTime(value) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp)
    : 'time unavailable';
}

export function liveShareUrl(loc, cond) {
  if (!loc) return location.origin;
  const u = new URL(location.origin);
  u.searchParams.set('lat', String(loc.lat));
  u.searchParams.set('lon', String(loc.lon));
  u.searchParams.set('name', cond?.place || loc.name);
  if (cond?.countryCode) u.searchParams.set('cc', cond.countryCode);
  return u.toString();
}

export function ogPngUrl(loc, cond) {
  const u = new URL('/api/og.png', location.origin);
  u.searchParams.set('lat', String(loc.lat));
  u.searchParams.set('lon', String(loc.lon));
  u.searchParams.set('name', cond?.place || loc.name);
  if (cond?.countryCode) u.searchParams.set('cc', cond.countryCode);
  return u.pathname + u.search;
}

export function buildShareSummary(a, loc, cond) {
  const windowTxt = outdoorShareText(a) || (a.tomorrowOutdoor
    ? (a.tomorrowOutdoorUnhealthy
      ? ` No daylight left today; tomorrow’s least bad estimated window (still above 24h health limit): ${when(a.tomorrowOutdoor.best.t, a.nowT)}.`
      : ` No daylight left today; tomorrow’s best estimated window: ${when(a.tomorrowOutdoor.best.t, a.nowT)}.`)
    : '');
  const pulse = a.communityPulse;
  const stationText = pulse?.nearest
    ? (pulse.count >= 2
      ? ` Nearby OpenAQ monitors (${pulse.count} stations): median ${formatPm(pulse.medianPm25)} µg/m³ (range ${formatPm(pulse.minPm25)}–${formatPm(pulse.maxPm25)}), nearest ${pulse.nearest.name} (${formatPm(pulse.nearest.pm25)} µg/m³ at ${formatStationTime(pulse.nearest.updatedAt)}).`
      : ` Nearest OpenAQ monitor: ${pulse.nearest.name} reported ${formatPm(pulse.nearest.pm25)} µg/m³ PM2.5${pulse.nearest.distanceKm == null ? '' : `, ${fmt(pulse.nearest.distanceKm, 1)} km away`} at ${formatStationTime(pulse.nearest.updatedAt)}.`)
    : '';
  return `Air in ${a.place} at ${hhmm(a.nowT)}: US AQI ${fmt(a.aqi)} (${a.band.label}), PM2.5 ${formatPm(a.pm25)} µg/m³.`
    + windowTxt
    + stationText
    + ` Open-Meteo / Copernicus CAMS model (~40–45 km global, 3-hourly native), via Kohra: ${liveShareUrl(loc, cond)}`;
}

export function renderShareCard(a, text, cardEl, rawEl, panelEl) {
  const windowLine = a.outdoor
    ? (a.outdoorUnhealthy
      ? `Least bad estimated daylight today (above EPA 24h reference level): ${when(a.outdoor.best.t, a.nowT)} (~${formatPm(a.outdoor.best.avg)} µg/m³)`
      : `Best estimated daylight today: ${when(a.outdoor.best.t, a.nowT)} (~${formatPm(a.outdoor.best.avg)} µg/m³)`)
    : (a.tomorrowOutdoor
      ? `Tomorrow’s ${a.tomorrowOutdoorUnhealthy ? 'least bad estimated' : 'best estimated'} daylight: ${when(a.tomorrowOutdoor.best.t, a.nowT)} (~${formatPm(a.tomorrowOutdoor.best.avg)} µg/m³)`
      : 'No daylight window available in current forecast.');

  cardEl.replaceChildren(
    h('p', { class: 'share-card-title' }, `${a.place} · ${hhmm(a.nowT)} local time`),
    h('p', { class: 'share-card-body' },
      h('span', { class: 'chip', 'data-band': a.band.key, style: `background:var(--b-${a.band.key})` }, `US AQI ${fmt(a.aqi)}`),
      ` ${a.band.label} · PM2.5 ${formatPm(a.pm25)} µg/m³ (${formatWhoMultiple(a.pm24, WHO_24H)}× WHO 24h guideline)`),
    h('p', { class: 'share-card-body' }, windowLine),
    h('p', { class: 'share-card-meta' }, 'Open-Meteo / Copernicus CAMS (~40–45 km global, 3-hourly native) — not a street-level sensor.'),
  );
  rawEl.value = text;
  panelEl.hidden = false;
}

export async function downloadOgPng(loc, cond, a, setStatus) {
  if (!loc || !a) return;
  try {
    const res = await fetch(ogPngUrl(loc, cond));
    if (!res.ok) throw new Error('PNG card unavailable');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = `kohra-${a.place.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    setStatus('Saved today’s air card as a PNG image.');
  } catch (err) {
    setStatus(err.message || 'Could not save PNG card.');
  }
}

/** Generates an .ics calendar download for the best estimated outdoor window and smog-lid hours. */
export function downloadCalendarIcs(a, setStatus) {
  if (!a) return;
  const win = a.outdoor ?? a.tomorrowOutdoor;
  if (!win) {
    setStatus('No forecast daylight window available to export.');
    return;
  }
  const toIcsStamp = (isoLocal) => isoLocal.replace(/[-:]/g, '').slice(0, 13) + '00';
  const addHours = (isoLocal, hrs) => {
    const dt = new Date(isoLocal + ':00Z');
    dt.setUTCHours(dt.getUTCHours() + hrs);
    return dt.toISOString().slice(0, 16);
  };
  const escapeIcs = (s) => String(s).replace(/[,;\\]/g, (m) => `\\${m}`).replace(/\n/g, '\\n');

  const events = [
    [
      'BEGIN:VEVENT',
      `UID:kohra-win-${win.best.t}@kohra.local`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
      `DTSTART:${toIcsStamp(win.best.t)}`,
      `DTEND:${toIcsStamp(addHours(win.best.t, win.best.len || 1))}`,
      `SUMMARY:${escapeIcs(`${a.outdoorUnhealthy ? 'Kohra: Least bad estimated window' : 'Kohra: Best estimated daylight window'} (${a.place})`)}`,
      `DESCRIPTION:${escapeIcs(`Forecast PM2.5 ~${formatPm(win.best.avg)} ug/m3 (Copernicus CAMS model).`)}`,
      'END:VEVENT',
    ].join('\r\n'),
  ];

  if (a.lids.length) {
    const l = a.lids[0];
    events.push([
      'BEGIN:VEVENT',
      `UID:kohra-lid-${l.from}@kohra.local`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
      `DTSTART:${toIcsStamp(l.from)}`,
      `DTEND:${toIcsStamp(addHours(l.from, Math.max(l.hours, 1)))}`,
      `SUMMARY:${escapeIcs(`Kohra: Smog-trapping lid — shut windows (${a.place})`)}`,
      'DESCRIPTION:Boundary layer <400 m and wind <2 m/s trap PM2.5 near ground.',
      'END:VEVENT',
    ].join('\r\n'));
  }

  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Kohra//Air Routine//EN',
    ...events,
    'END:VCALENDAR',
  ].join('\r\n');

  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.download = `kohra-${a.place.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.ics`;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  setStatus('Downloaded calendar reminder (.ics) for your local schedule.');
}

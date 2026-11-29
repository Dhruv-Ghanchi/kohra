// Server-side dynamic Open Graph PNG renderer using Satori + lazy Resvg and self-hosted fonts.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import satori from 'satori';
import { formatPm, formatWhoMultiple, when } from '../public/js/engine.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BAND_COLORS = {
  good: { bg: '#4f6b45', fg: '#ffffff' },
  moderate: { bg: '#a09e38', fg: '#23271f' },
  usg: { bg: '#c98a1c', fg: '#23271f' },
  unhealthy: { bg: '#b9522a', fg: '#ffffff' },
  very: { bg: '#84375a', fg: '#ffffff' },
  hazardous: { bg: '#4e2230', fg: '#ffffff' },
};

export class OgUnavailableError extends Error {}

let fontsPromise;
function loadFonts() {
  if (!fontsPromise) {
    fontsPromise = Promise.all([
      readFile(join(ROOT, 'node_modules/@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-800-normal.woff')),
      readFile(join(ROOT, 'node_modules/@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff')),
      readFile(join(ROOT, 'node_modules/@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff')),
    ]).then(([display800, body400, body700]) => [
      { name: 'Bricolage', data: display800, weight: 800, style: 'normal' },
      { name: 'Atkinson', data: body400, weight: 400, style: 'normal' },
      { name: 'Atkinson', data: body700, weight: 700, style: 'normal' },
    ]);
  }
  return fontsPromise;
}

const el = (type, style, children) => ({ type, props: { style, children } });

/** Renders a 1200x630 PNG air briefing card for WhatsApp/social sharing. */
export async function renderOgPng(a, { loadResvg = () => import('@resvg/resvg-js') } = {}) {
  let Resvg;
  try {
    ({ Resvg } = await loadResvg());
  } catch (err) {
    throw new OgUnavailableError(`PNG card renderer unavailable on this platform (${err?.message || 'resvg load failed'})`);
  }

  const fonts = await loadFonts();
  const c = BAND_COLORS[a.band.key] ?? BAND_COLORS.moderate;
  const hh = a.nowT.slice(11, 16);
  const cigaretteNote = 'Illustrative 24h PM2.5 exposure comparison only. Not a medical equivalent.';
  const headline = a.cigarettes >= 0.5
    ? `Breathing here for a day ≈ ${Number(a.cigarettes).toFixed(1)} cigarette${a.cigarettes === 1 ? '' : 's'}`
    : 'Fairly clean air today (under half a cigarette a day)';

  const winText = a.outdoor
    ? (a.outdoorUnhealthy
      ? `Least bad estimated daylight (above 24h limit): ${when(a.outdoor.best.t, a.nowT)} (~${formatPm(a.outdoor.best.avg)} µg/m³)`
      : `Best estimated daylight: ${when(a.outdoor.best.t, a.nowT)} (~${formatPm(a.outdoor.best.avg)} µg/m³)`)
    : (a.tomorrowOutdoor
      ? `Tomorrow estimated daylight: ${when(a.tomorrowOutdoor.best.t, a.nowT)} (~${formatPm(a.tomorrowOutdoor.best.avg)} µg/m³)`
      : 'Check tomorrow morning for daylight window');

  const lidText = a.lids.length
    ? `Smog-trapping lid: ${when(a.lids[0].from, a.nowT)} (${a.lids[0].hours}h)`
    : 'No smog-trapping inversion forecast';

  const tree = el('div', {
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    width: '100%',
    height: '100%',
    background: 'linear-gradient(160deg, #3b4235 0%, #23271f 75%)',
    color: '#e6e6dd',
    padding: '52px 60px',
    fontFamily: 'Atkinson',
  }, [
    el('div', { display: 'flex', justifyContent: 'space-between', alignItems: 'center' }, [
      el('div', { fontSize: 34, fontFamily: 'Bricolage', fontWeight: 800, color: '#e6e6dd', letterSpacing: -1 }, 'kohra'),
      el('div', {
        display: 'flex',
        background: c.bg,
        color: c.fg,
        padding: '10px 22px',
        borderRadius: 12,
        fontSize: 28,
        fontWeight: 700,
      }, `US AQI ${a.aqi ?? '–'} · ${a.band.label}`),
    ]),
    el('div', { display: 'flex', flexDirection: 'column', gap: 16 }, [
      el('div', { fontSize: 28, color: '#c9c7b8', fontWeight: 700 }, `${a.place} · ${hh} local time`),
      el('div', { fontSize: 54, fontFamily: 'Bricolage', fontWeight: 800, lineHeight: 1.08, color: '#e39b2d' }, headline),
      el('div', { fontSize: 20, color: '#c9c7b8' }, cigaretteNote),
      el('div', { fontSize: 26, color: '#dcdbd0' }, `PM2.5 now: ${formatPm(a.pm25)} µg/m³ · 24h avg: ${formatPm(a.pm24)} µg/m³ (${formatWhoMultiple(a.pm24)}× WHO 24h limit)`),
    ]),
    el('div', {
      display: 'flex',
      flexDirection: 'column',
      gap: 10,
      borderTop: '2px solid #5f5d54',
      paddingTop: 22,
    }, [
      el('div', { fontSize: 25, fontWeight: 700, color: '#e6e6dd' }, winText),
      el('div', { fontSize: 22, color: '#c9c7b8' }, `${lidText} · Copernicus CAMS model (~10–45 km)`),
    ]),
  ]);

  const svg = await satori(tree, { width: 1200, height: 630, fonts });
  return new Resvg(svg).render().asPng();
}

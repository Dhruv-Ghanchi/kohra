// HTTP plumbing: security headers, gzip, JSON bodies/responses, SSE, vendor + static files.
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { cleanText, HttpError } from './validate.js';

const gzipAsync = promisify(gzip);
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const MODULES = fileURLToPath(new URL('../node_modules/', import.meta.url));
const MAX_BODY = 8 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

const COMPRESSIBLE = /^(?:text\/|application\/json|image\/svg\+xml)/;

export const VENDOR = new Map([
  ['/vendor/maplibre/maplibre-gl.mjs', 'maplibre-gl/dist/maplibre-gl.mjs'],
  ['/vendor/maplibre/maplibre-gl-worker.mjs', 'maplibre-gl/dist/maplibre-gl-worker.mjs'],
  ['/vendor/maplibre/maplibre-gl.css', 'maplibre-gl/dist/maplibre-gl.css'],
  ['/vendor/fonts/bricolage-400.woff2', '@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-400-normal.woff2'],
  ['/vendor/fonts/bricolage-600.woff2', '@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-600-normal.woff2'],
  ['/vendor/fonts/bricolage-800.woff2', '@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-800-normal.woff2'],
  ['/vendor/fonts/bricolage-ext-400.woff2', '@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-ext-400-normal.woff2'],
  ['/vendor/fonts/bricolage-ext-600.woff2', '@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-ext-600-normal.woff2'],
  ['/vendor/fonts/bricolage-ext-800.woff2', '@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-ext-800-normal.woff2'],
  ['/vendor/fonts/atkinson-400.woff2', '@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2'],
  ['/vendor/fonts/atkinson-700.woff2', '@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff2'],
  ['/vendor/fonts/atkinson-ext-400.woff2', '@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-ext-400-normal.woff2'],
  ['/vendor/fonts/atkinson-ext-700.woff2', '@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-ext-700-normal.woff2'],
]);

const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' https://tiles.openfreemap.org; frame-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'geolocation=(self), camera=(), microphone=(self)',
  'cross-origin-opener-policy': 'same-origin',
};

const escAttr = (s) => String(s).replace(/[&"<>]/g, (ch) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }[ch]));

export function headersFor(req, extra = {}) {
  const h = { ...SECURITY_HEADERS, ...extra };
  if (String(req.headers['x-forwarded-proto']).toLowerCase() === 'https') {
    h['strict-transport-security'] = 'max-age=31536000; includeSubDomains';
  }
  return h;
}

export async function sendEncoded(req, res, status, contentType, cacheControl, rawBuf) {
  const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
  const acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''));
  if (acceptsGzip && buf.length >= 512 && COMPRESSIBLE.test(contentType)) {
    const gz = await gzipAsync(buf);
    res.writeHead(status, headersFor(req, {
      'content-type': contentType,
      'cache-control': cacheControl,
      'content-encoding': 'gzip',
      vary: 'Accept-Encoding',
    }));
    return res.end(gz);
  }
  res.writeHead(status, headersFor(req, { 'content-type': contentType, 'cache-control': cacheControl }));
  return res.end(buf);
}

export function send(req, res, status, obj) {
  return sendEncoded(req, res, status, 'application/json; charset=utf-8', 'no-store', JSON.stringify(obj));
}

/** Opens a Server-Sent Events response and returns an `emit(event, payload)` helper. */
export function openSse(req, res) {
  res.writeHead(200, headersFor(req, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  }));
  return (event, payload) => res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

export async function readJson(req) {
  if (!String(req.headers['content-type']).startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request is too large.');
    chunks.push(c);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new HttpError(400, 'Body is not valid JSON.');
  }
}

/**
 * Client IP for rate limiting. Callers can forge the start of X-Forwarded-For,
 * so with N trusted proxies we take the Nth entry from the right.
 */
export function clientIp(req, hops) {
  const parts = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return (hops > 0 && parts.length >= hops ? parts[parts.length - hops] : null) || req.socket.remoteAddress || 'unknown';
}

export async function serveVendor(req, pathname, res) {
  const rel = VENDOR.get(pathname);
  const file = normalize(join(MODULES, rel));
  if (!file.startsWith(MODULES.endsWith(sep) ? MODULES : MODULES + sep)) throw new HttpError(403, 'Forbidden.');
  const buf = await readFile(file);
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  return sendEncoded(req, res, 200, type, 'public, max-age=86400', buf);
}

export async function serveStatic(req, url, res) {
  let rel;
  try {
    rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  } catch {
    throw new HttpError(400, 'Bad path.');
  }
  const file = normalize(join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC.endsWith(sep) ? PUBLIC : PUBLIC + sep)) throw new HttpError(403, 'Forbidden.');
  let buf;
  try {
    buf = await readFile(file);
  } catch {
    throw new HttpError(404, 'Not found.');
  }
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  if (rel === 'index.html' && url.searchParams.has('lat') && url.searchParams.has('lon')) {
    const lat = Number(url.searchParams.get('lat'));
    const lon = Number(url.searchParams.get('lon'));
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      const name = cleanText(url.searchParams.get('name'), 60) || `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
      const cc = cleanText(url.searchParams.get('cc'), 4);
      const ogUrl = `/api/og.png?lat=${encodeURIComponent(lat.toFixed(4))}&lon=${encodeURIComponent(lon.toFixed(4))}&name=${encodeURIComponent(name)}${cc ? `&cc=${encodeURIComponent(cc)}` : ''}`;
      const meta = `\n  <meta property="og:title" content="${escAttr(`${name} · Today's air on Kohra`)}">\n  <meta property="og:description" content="Live air quality, best estimated outdoor window, and household air plan from Open-Meteo/CAMS.">\n  <meta property="og:image" content="${escAttr(ogUrl)}">\n  <meta name="twitter:card" content="summary_large_image">`;
      buf = Buffer.from(buf.toString('utf8').replace('</head>', `${meta}\n</head>`));
    }
  }
  return sendEncoded(req, res, 200, type, type.startsWith('text/html') ? 'no-cache' : 'public, max-age=3600', buf);
}

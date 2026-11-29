// HTTP layer: security headers, gzip compression, routing, SSE AI progress & OG PNG cards.
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { analyze, countryFromTimezone, nowIndex } from '../public/js/engine.js';
import { createDataSource } from './data.js';
import { createAI, factsFor, GroundingError, ModelOutputError } from './gemini.js';
import { OgUnavailableError, renderOgPng } from './og.js';
import { createLimiter } from './ratelimit.js';
import { ruleBasedOutdoorAnswer, shouldUseRuleBasedPlan } from './safety.js';
import * as v from './validate.js';

const gzipAsync = promisify(gzip);
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const MODULES = fileURLToPath(new URL('../node_modules/', import.meta.url));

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

const VENDOR = new Map([
  ['/vendor/maplibre/maplibre-gl.mjs', 'maplibre-gl/dist/maplibre-gl.mjs'],
  ['/vendor/maplibre/maplibre-gl-worker.mjs', 'maplibre-gl/dist/maplibre-gl-worker.mjs'],
  ['/vendor/maplibre/maplibre-gl.css', 'maplibre-gl/dist/maplibre-gl.css'],
  ['/vendor/fonts/bricolage-400.woff2', '@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-400-normal.woff2'],
  ['/vendor/fonts/bricolage-600.woff2', '@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-600-normal.woff2'],
  ['/vendor/fonts/bricolage-800.woff2', '@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-800-normal.woff2'],
  ['/vendor/fonts/bricolage-ext-400.woff2', '@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-ext-400-normal.woff2'],
  ['/vendor/fonts/bricolage-ext-600.woff2', '@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-600-normal.woff2'],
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
const MAX_BODY = 8 * 1024;
const escAttr = (s) => String(s).replace(/[&"<>]/g, (ch) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }[ch]));

function headersFor(req, extra = {}) {
  const h = { ...SECURITY_HEADERS, ...extra };
  if (String(req.headers['x-forwarded-proto']).toLowerCase() === 'https') {
    h['strict-transport-security'] = 'max-age=31536000; includeSubDomains';
  }
  return h;
}

async function sendEncoded(req, res, status, contentType, cacheControl, rawBuf) {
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

export function createApp({ env = process.env, fetchImpl = fetch, stationTimeoutMs } = {}) {
  const data = createDataSource(fetchImpl, { openaqKey: env.OPENAQ_API_KEY || '', stationTimeoutMs });
  const provider = String(env.AI_PROVIDER || (env.GEMINI_API_KEY ? 'gemini' : env.GROQ_API_KEY ? 'groq' : 'gemini')).trim().toLowerCase();
  const ai = createAI({
    provider,
    apiKey: provider === 'groq' ? env.GROQ_API_KEY : env.GEMINI_API_KEY,
    model: provider === 'groq' ? env.GROQ_MODEL || undefined : env.GEMINI_MODEL || undefined,
    backend: env.GEMINI_BACKEND,
    fetchImpl,
  });
  const backupProvider = provider === 'groq' ? 'gemini' : 'groq';
  const backupKey = backupProvider === 'groq' ? env.GROQ_API_KEY : env.GEMINI_API_KEY;
  const backupAi = backupKey
    ? createAI({
      provider: backupProvider,
      apiKey: backupKey,
      model: backupProvider === 'groq' ? env.GROQ_MODEL || undefined : env.GEMINI_MODEL || undefined,
      backend: env.GEMINI_BACKEND,
      fetchImpl,
    })
    : null;
  const configuredProviders = [ai, backupAi].filter((client) => client?.enabled);
  let activeAi = configuredProviders[0] ?? ai;

  const dataLimit = createLimiter({ limit: 60, windowMs: 60_000 });
  const aiLimit = createLimiter({ limit: Number(env.AI_RATE_PER_MIN) || 8, windowMs: 60_000 });

  function providerOrder() {
    return [activeAi, ...configuredProviders.filter((client) => client !== activeAi)];
  }

  async function runWithBackup(fn) {
    let lastError;
    const ordered = providerOrder();
    for (let index = 0; index < ordered.length; index += 1) {
      const client = ordered[index];
      try {
        const result = await fn(client);
        activeAi = client;
        return { result, provider: client.provider };
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        activeAi = client;
        lastError.providerLabel = client.providerLabel;
        lastError.providerStatus = client.status();
        if (index < ordered.length - 1) {
          console.warn(`[ai] ${client.providerLabel} failed; trying the configured backup: ${lastError.message}`);
        }
      }
    }
    throw lastError;
  }

  async function probeProviders() {
    let lastStatus = null;
    for (const client of providerOrder()) {
      activeAi = client;
      lastStatus = await client.probe();
      if (lastStatus.lastCall === 'ok') return lastStatus;
    }
    return lastStatus;
  }

  function providerFailure(err) {
    return {
      label: err?.providerLabel ?? activeAi.providerLabel,
      status: err?.providerStatus ?? activeAi.status(),
    };
  }

  async function load(lat, lon, place, countryCode) {
    const cond = await data.conditions(lat, lon, v.cleanText(place, 80));
    const explicit = typeof countryCode === 'string' ? countryCode.trim().toUpperCase() : '';
    return {
      ...cond,
      countryCode: explicit || countryFromTimezone(cond.timezone),
      nowIdx: nowIndex(cond.hours.map((h) => h.t), cond.offsetSec),
    };
  }

  const routes = {
    'GET /api/health': async ({ query }, ip) => {
      const sensors = Boolean(env.OPENAQ_API_KEY);
      if (!configuredProviders.length) return { ok: true, ai: false, aiProvider: provider, aiStatus: null, sensors };
      if (query.get('probe') === '1') {
        if (!aiLimit(ip)) throw new v.HttpError(429, 'Too many AI requests. Wait a minute and try again.');
        const aiStatus = await probeProviders();
        return { ok: true, ai: true, aiProvider: activeAi.provider, aiStatus, sensors };
      }
      return { ok: true, ai: true, aiProvider: activeAi.provider, aiStatus: activeAi.status(), sensors };
    },

    'GET /api/geocode': async ({ query }) => {
      const q = v.cleanText(query.get('q'), 60);
      if (q.length < 2) throw new v.HttpError(400, 'Type at least two letters of a place name.');
      return { results: await data.geocode(q) };
    },

    'GET /api/conditions': async ({ query }) => {
      const { lat, lon } = v.coords(query.get('lat'), query.get('lon'));
      return load(lat, lon, query.get('name'), query.get('countryCode'));
    },

    'POST /api/plan': async ({ body }, ip) => {
      const { lat, lon } = v.coords(body.lat, body.lon);
      const profile = v.profile(body.profile);
      const lang = v.lang(body.lang);
      const analysis = analyze(await load(lat, lon, body.name, body.countryCode), profile);
      if (shouldUseRuleBasedPlan(analysis)) {
        const aiError = lang === 'hi'
          ? 'बाहरी हवा के लिए सावधानी नियम सक्रिय है। इस स्थिति में AI योजना की जगह नियम-आधारित योजना दिखाई जा रही है।'
          : 'Outdoor conditions trigger the precaution rule. The plan is rules-based here because text checks cannot guarantee safe AI advice.';
        return { ai: false, analysis, aiError };
      }
      if (!configuredProviders.length) return { ai: false, analysis };
      if (!aiLimit(ip)) throw new v.HttpError(429, 'Too many AI requests. Wait a minute and try again.');
      try {
        const out = await runWithBackup((client) => client.plan(factsFor(analysis, profile), profile, { lang }));
        return { ai: true, provider: out.provider, analysis, plan: out.result };
      } catch (err) {
        console.error('[plan] AI provider failed:', err.message);
        const failed = providerFailure(err);
        const detail = err instanceof GroundingError
          ? 'The answer failed the numeric grounding check.'
          : err instanceof ModelOutputError
            ? `${failed.label} returned a plan in an invalid format.`
            : `${failed.label} is unavailable (${failed.status.lastCall}${failed.status.lastDetail ? `: ${failed.status.lastDetail}` : ''}).`;
        return { ai: false, analysis, aiError: `${detail} Showing the rules-based plan.` };
      }
    },

    'POST /api/ask': async ({ body }, ip) => {
      const { lat, lon } = v.coords(body.lat, body.lon);
      const question = v.cleanText(body.question, 400);
      if (question.length < 3) throw new v.HttpError(400, 'Write a question first.');
      const profile = v.profile(body.profile);
      const lang = v.lang(body.lang);
      const analysis = analyze(await load(lat, lon, body.name, body.countryCode), profile);
      const ruleAnswer = ruleBasedOutdoorAnswer(question, analysis, lang);
      if (ruleAnswer) return { answer: ruleAnswer, provider: 'rules' };
      if (!configuredProviders.length) throw new v.HttpError(503, 'No GenAI provider is configured on this server (set GEMINI_API_KEY or GROQ_API_KEY).');
      if (!aiLimit(ip)) throw new v.HttpError(429, 'Too many AI requests. Wait a minute and try again.');
      try {
        const out = await runWithBackup((client) => client.ask(factsFor(analysis, profile), profile, question, undefined, { lang }));
        return { answer: out.result, provider: out.provider };
      } catch (err) {
        console.error('[ask] AI provider failed:', err.message);
        const failed = providerFailure(err);
        throw new v.HttpError(502, err instanceof GroundingError
          ? 'The AI answer failed the numeric grounding check, so it was withheld. Try rephrasing.'
          : `${failed.label} did not answer (${failed.status.lastCall}${failed.status.lastDetail ? `: ${failed.status.lastDetail}` : ''}). Air data is fine; try again later.`);
      }
    },
  };

  return async function handler(req, res) {
    const ip = clientIp(req, Number(env.TRUST_PROXY) || 0);
    let url;
    try {
      try {
        url = new URL(req.url, 'http://localhost');
      } catch {
        throw new v.HttpError(400, 'Bad URL.');
      }

      if (req.method === 'GET' && url.pathname === '/api/og.png') {
        if (!dataLimit(ip)) throw new v.HttpError(429, 'Too many requests. Slow down a little.');
        const { lat, lon } = v.coords(url.searchParams.get('lat'), url.searchParams.get('lon'));
        const cond = await load(lat, lon, url.searchParams.get('name'), url.searchParams.get('cc'));
        if (cond.nowIdx < 0) throw new v.HttpError(502, 'Current forecast hour unavailable.');
        try {
          const png = await renderOgPng(analyze(cond, {}));
          res.writeHead(200, headersFor(req, { 'content-type': 'image/png', 'cache-control': 'public, max-age=300' }));
          return res.end(png);
        } catch (err) {
          if (err instanceof OgUnavailableError) throw new v.HttpError(503, err.message);
          throw err;
        }
      }

      if (req.method === 'POST' && url.pathname === '/api/ask/stream') {
        if (!dataLimit(ip)) throw new v.HttpError(429, 'Too many requests. Slow down a little.');
        const body = await readJson(req);
        const { lat, lon } = v.coords(body.lat, body.lon);
        const question = v.cleanText(body.question, 400);
        if (question.length < 3) throw new v.HttpError(400, 'Write a question first.');
        const profile = v.profile(body.profile);
        const lang = v.lang(body.lang);
        const analysis = analyze(await load(lat, lon, body.name, body.countryCode), profile);
        const ruleAnswer = ruleBasedOutdoorAnswer(question, analysis, lang);
        if (ruleAnswer) {
          res.writeHead(200, headersFor(req, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
          }));
          res.write(`event: done\ndata: ${JSON.stringify({ answer: ruleAnswer, provider: 'rules' })}\n\n`);
          return res.end();
        }
        if (!configuredProviders.length) throw new v.HttpError(503, 'No GenAI provider is configured on this server (set GEMINI_API_KEY or GROQ_API_KEY).');
        if (!aiLimit(ip)) throw new v.HttpError(429, 'Too many AI requests. Wait a minute and try again.');
        res.writeHead(200, headersFor(req, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        }));
        const emit = (ev, payload) => res.write(`event: ${ev}\ndata: ${JSON.stringify(payload)}\n\n`);
        try {
          const out = await runWithBackup((client) =>
            client.ask(factsFor(analysis, profile), profile, question, (msg) => emit('status', { message: msg }), { lang }),
          );
          emit('done', { answer: out.result, provider: out.provider });
        } catch (err) {
          console.error('[ask/stream] AI provider failed:', err.message);
          const failed = providerFailure(err);
          emit('error', {
            error: err instanceof GroundingError
              ? 'The AI answer failed the numeric grounding check, so it was withheld. Try rephrasing.'
              : `${failed.label} did not answer (${failed.status.lastCall}${failed.status.lastDetail ? `: ${failed.status.lastDetail}` : ''}). Air data is fine; try again later.`,
          });
        }
        return res.end();
      }

      if (url.pathname.startsWith('/api/')) {
        const route = routes[`${req.method} ${url.pathname}`];
        if (!route) throw new v.HttpError(404, 'No such endpoint.');
        if (!dataLimit(ip)) throw new v.HttpError(429, 'Too many requests. Slow down a little.');
        const body = req.method === 'POST' ? await readJson(req) : {};
        return await send(req, res, 200, await route({ query: url.searchParams, body }, ip));
      }

      if (req.method === 'GET' && VENDOR.has(url.pathname)) {
        return await serveVendor(req, url.pathname, res);
      }
      return await serveStatic(req, url, res);
    } catch (err) {
      const known = err instanceof v.HttpError;
      const status = known ? err.status : 502;
      if (!known) console.error(`[${req.method} ${url?.pathname ?? req.url}]`, err.message);
      const message = known ? err.message : 'The air-quality service did not answer. Try again in a moment.';
      return send(req, res, status, { error: message });
    }
  };
}

/**
 * Client IP for rate limiting. Callers can forge the start of X-Forwarded-For,
 * so with N trusted proxies we take the Nth entry from the right.
 */
export function clientIp(req, hops) {
  const parts = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return (hops > 0 && parts.length >= hops ? parts[parts.length - hops] : null) || req.socket.remoteAddress || 'unknown';
}

function send(req, res, status, obj) {
  return sendEncoded(req, res, status, 'application/json; charset=utf-8', 'no-store', JSON.stringify(obj));
}

async function readJson(req) {
  if (!String(req.headers['content-type']).startsWith('application/json')) throw new v.HttpError(415, 'Send JSON.');
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new v.HttpError(413, 'Request is too large.');
    chunks.push(c);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new v.HttpError(400, 'Body is not valid JSON.');
  }
}

async function serveVendor(req, pathname, res) {
  const rel = VENDOR.get(pathname);
  const file = normalize(join(MODULES, rel));
  if (!file.startsWith(MODULES.endsWith(sep) ? MODULES : MODULES + sep)) throw new v.HttpError(403, 'Forbidden.');
  const buf = await readFile(file);
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  return sendEncoded(req, res, 200, type, 'public, max-age=86400', buf);
}

async function serveStatic(req, url, res) {
  let rel;
  try {
    rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  } catch {
    throw new v.HttpError(400, 'Bad path.');
  }
  const file = normalize(join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC.endsWith(sep) ? PUBLIC : PUBLIC + sep)) throw new v.HttpError(403, 'Forbidden.');
  let buf;
  try {
    buf = await readFile(file);
  } catch {
    throw new v.HttpError(404, 'Not found.');
  }
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  if (rel === 'index.html' && url.searchParams.has('lat') && url.searchParams.has('lon')) {
    const lat = Number(url.searchParams.get('lat'));
    const lon = Number(url.searchParams.get('lon'));
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      const name = v.cleanText(url.searchParams.get('name'), 60) || `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
      const cc = v.cleanText(url.searchParams.get('cc'), 4);
      const ogUrl = `/api/og.png?lat=${encodeURIComponent(lat.toFixed(4))}&lon=${encodeURIComponent(lon.toFixed(4))}&name=${encodeURIComponent(name)}${cc ? `&cc=${encodeURIComponent(cc)}` : ''}`;
      const meta = `\n  <meta property="og:title" content="${escAttr(`${name} · Today's air on Kohra`)}">\n  <meta property="og:description" content="Live air quality, best estimated outdoor window, and household air plan from Open-Meteo/CAMS.">\n  <meta property="og:image" content="${escAttr(ogUrl)}">\n  <meta name="twitter:card" content="summary_large_image">`;
      buf = Buffer.from(buf.toString('utf8').replace('</head>', `${meta}\n</head>`));
    }
  }
  return sendEncoded(req, res, 200, type, type.startsWith('text/html') ? 'no-cache' : 'public, max-age=3600', buf);
}

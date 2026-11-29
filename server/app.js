// HTTP layer: security headers, routing, static files. Built on node:http only.
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze, nowIndex } from '../public/js/engine.js';
import { createDataSource } from './data.js';
import { createGemini, factsFor, GroundingError } from './gemini.js';
import { createLimiter } from './ratelimit.js';
import * as v from './validate.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};
const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'geolocation=(self), camera=(), microphone=()',
  'cross-origin-opener-policy': 'same-origin',
};
const MAX_BODY = 8 * 1024;

export function createApp({ env = process.env, fetchImpl = fetch } = {}) {
  const data = createDataSource(fetchImpl);
  const ai = createGemini({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || undefined, backend: env.GEMINI_BACKEND, fetchImpl });
  const dataLimit = createLimiter({ limit: 60, windowMs: 60_000 });
  const aiLimit = createLimiter({ limit: Number(env.AI_RATE_PER_MIN) || 8, windowMs: 60_000 });

  async function load(lat, lon, place) {
    const cond = await data.conditions(lat, lon, v.cleanText(place, 80));
    return { ...cond, nowIdx: nowIndex(cond.hours.map((h) => h.t), cond.offsetSec) };
  }

  const routes = {
    // ai = key configured; aiStatus.lastCall = what Gemini actually did. ?probe=1 makes a live test call.
    'GET /api/health': async ({ query }, ip) => {
      if (!ai.enabled) return { ok: true, ai: false, aiStatus: null };
      if (query.get('probe') === '1') {
        if (!aiLimit(ip)) throw new v.HttpError(429, 'Too many AI requests. Wait a minute and try again.');
        return { ok: true, ai: true, aiStatus: await ai.probe() };
      }
      return { ok: true, ai: true, aiStatus: ai.status() };
    },

    'GET /api/geocode': async ({ query }) => {
      const q = v.cleanText(query.get('q'), 60);
      if (q.length < 2) throw new v.HttpError(400, 'Type at least two letters of a place name.');
      return { results: await data.geocode(q) };
    },

    'GET /api/conditions': async ({ query }) => {
      const { lat, lon } = v.coords(query.get('lat'), query.get('lon'));
      return load(lat, lon, query.get('name'));
    },

    'POST /api/plan': async ({ body }, ip) => {
      const { lat, lon } = v.coords(body.lat, body.lon);
      const profile = v.profile(body.profile);
      const analysis = analyze(await load(lat, lon, body.name), profile);
      if (!ai.enabled) return { ai: false, analysis };
      if (!aiLimit(ip)) throw new v.HttpError(429, 'Too many AI requests. Wait a minute and try again.');
      try {
        return { ai: true, analysis, plan: await ai.plan(factsFor(analysis), profile) };
      } catch (err) {
        console.error('[plan] Gemini failed:', err.message);
        return { ai: false, analysis, aiError: 'Gemini could not write a checked plan right now, so this plan comes from the built-in rules.' };
      }
    },

    'POST /api/ask': async ({ body }, ip) => {
      const { lat, lon } = v.coords(body.lat, body.lon);
      const question = v.cleanText(body.question, 400);
      if (question.length < 3) throw new v.HttpError(400, 'Write a question first.');
      if (!ai.enabled) throw new v.HttpError(503, 'The AI assistant is not configured on this server (GEMINI_API_KEY is missing).');
      if (!aiLimit(ip)) throw new v.HttpError(429, 'Too many AI requests. Wait a minute and try again.');
      const profile = v.profile(body.profile);
      const analysis = analyze(await load(lat, lon, body.name), profile);
      try {
        return { answer: await ai.ask(factsFor(analysis), profile, question) };
      } catch (err) {
        console.error('[ask] Gemini failed:', err.message);
        throw new v.HttpError(502, err instanceof GroundingError
          ? 'The AI answer used numbers that are not in today\'s data, so it was withheld. Try rephrasing.'
          : 'Gemini did not answer. Air data is fine; try the question again in a moment.');
      }
    },
  };

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const ip = clientIp(req, Number(env.TRUST_PROXY) || 0);
    try {
      if (url.pathname.startsWith('/api/')) {
        const route = routes[`${req.method} ${url.pathname}`];
        if (!route) throw new v.HttpError(404, 'No such endpoint.');
        if (!dataLimit(ip)) throw new v.HttpError(429, 'Too many requests. Slow down a little.');
        const body = req.method === 'POST' ? await readJson(req) : {};
        return send(res, 200, await route({ query: url.searchParams, body }, ip));
      }
      return await serveStatic(url.pathname, res);
    } catch (err) {
      const known = err instanceof v.HttpError;
      const status = known ? err.status : 502;
      if (!known) console.error(`[${req.method} ${url.pathname}]`, err.message);
      const message = known ? err.message : 'The air-quality service did not answer. Try again in a moment.';
      return send(res, status, { error: message });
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

function send(res, status, obj) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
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

async function serveStatic(pathname, res) {
  let rel;
  try {
    rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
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
  res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': type, 'cache-control': type.startsWith('text/html') ? 'no-cache' : 'public, max-age=3600' });
  res.end(buf);
}

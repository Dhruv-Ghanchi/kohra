// Routing: wires data, AI provider pool, community feed and rate limits to HTTP endpoints.
// Plumbing lives in http.js, failover/circuit breaking in providers.js.
import { analyze, countryFromTimezone, nowIndex } from '../public/js/engine.js';
import { createCommunityFeed } from './community.js';
import { createDataSource } from './data.js';
import { factsFor, GroundingError, ModelOutputError } from './gemini.js';
import { clientIp, openSse, readJson, send, serveStatic, serveVendor, VENDOR, headersFor } from './http.js';
import { OgUnavailableError, renderOgPng } from './og.js';
import { createProviderPool } from './providers.js';
import { createLimiter } from './ratelimit.js';
import { createRedis, createRedisCommunityFeed, createRedisLimiter, redisConfig } from './redis.js';
import { ruleBasedOutdoorAnswer, shouldUseRuleBasedPlan } from './safety.js';
import * as v from './validate.js';

export { clientIp } from './http.js';

const NO_PROVIDER = 'No GenAI provider is configured on this server (set GEMINI_API_KEY or GROQ_API_KEY).';
const AI_BUSY = 'Too many AI requests. Wait a minute and try again.';
const SLOW_DOWN = 'Too many requests. Slow down a little.';

export function createApp({ env = process.env, fetchImpl = fetch, stationTimeoutMs, now, breaker } = {}) {
  const data = createDataSource(fetchImpl, { openaqKey: env.OPENAQ_API_KEY || '', stationTimeoutMs });
  const pool = createProviderPool({ env, fetchImpl, now, breaker });
  const communityEnabled = String(env.COMMUNITY_FEED ?? 'on').toLowerCase() !== 'off';
  // Shared Redis state when configured (multi-instance hosting); in-memory otherwise.
  const redisCfg = redisConfig(env);
  const redis = redisCfg ? createRedis(redisCfg, fetchImpl, now ? { now } : {}) : null;
  const community = !communityEnabled ? null : redis ? createRedisCommunityFeed(redis, { now }) : createCommunityFeed({ now });
  // Without Redis configured (single process) the local limit is the real limit. With Redis
  // configured but unreachable, each instance counts alone, so its share is cut to a quarter.
  const DEGRADED_DIVISOR = 4;
  const limiter = (name, opts) => {
    if (!redis) {
      const local = createLimiter({ ...opts, now });
      return async (key) => local(key);
    }
    const degraded = createLimiter({ ...opts, limit: Math.max(1, Math.floor(opts.limit / DEGRADED_DIVISOR)), now });
    return createRedisLimiter(redis, { name, ...opts, fallback: degraded, ...(now ? { now } : {}) });
  };

  const dataLimit = createLimiter({ limit: 60, windowMs: 60_000, now });
  const aiLimit = limiter('ai', { limit: Number(env.AI_RATE_PER_MIN) || 8, windowMs: 60_000 });
  const checkinLimit = limiter('checkin', { limit: Number(env.CHECKIN_RATE_PER_10MIN) || 3, windowMs: 10 * 60_000 });
  const reportLimit = limiter('report', { limit: 10, windowMs: 60 * 60_000 });

  async function load(lat, lon, place, countryCode) {
    const cond = await data.conditions(lat, lon, v.cleanText(place, 80));
    const explicit = typeof countryCode === 'string' ? countryCode.trim().toUpperCase() : '';
    return {
      ...cond,
      countryCode: explicit || countryFromTimezone(cond.timezone),
      nowIdx: nowIndex(cond.hours.map((h) => h.t), cond.offsetSec),
    };
  }

  const unavailable = (err) => {
    const failed = pool.failure(err);
    return `${failed.label} did not answer (${failed.status.lastCall}${failed.status.lastDetail ? `: ${failed.status.lastDetail}` : ''}). Air data is fine; try again later.`;
  };

  /** Shared by /api/ask and /api/ask/stream. Resolves to a rules answer, an AI answer, or throws HttpError. */
  async function prepareQuestion(body, ip) {
    const { lat, lon } = v.coords(body.lat, body.lon);
    const question = v.cleanText(body.question, 400);
    if (question.length < 3) throw new v.HttpError(400, 'Write a question first.');
    const profile = v.profile(body.profile);
    const lang = v.lang(body.lang);
    const analysis = analyze(await load(lat, lon, body.name, body.countryCode), profile);
    const ruleAnswer = ruleBasedOutdoorAnswer(question, analysis, lang);
    if (ruleAnswer) return { rules: { answer: ruleAnswer, provider: 'rules' } };
    if (!pool.configured.length) throw new v.HttpError(503, NO_PROVIDER);
    if (!(await aiLimit(ip))) throw new v.HttpError(429, AI_BUSY);
    return {
      run: (onProgress) => pool.run((client) => client.ask(factsFor(analysis, profile), profile, question, onProgress, { lang })),
    };
  }

  function askFailureMessage(tag, err) {
    console.error(`[${tag}] AI provider failed:`, err.message);
    return err instanceof GroundingError
      ? 'The AI answer failed the numeric grounding check, so it was withheld. Try rephrasing.'
      : unavailable(err);
  }

  const routes = {
    'GET /api/health': async ({ query }, ip) => {
      const sensors = Boolean(env.OPENAQ_API_KEY);
      const base = { ok: true, sensors, community: communityEnabled, sharedLimits: redis ? (redis.healthy() ? 'redis' : 'degraded-local') : 'local' };
      if (!pool.configured.length) return { ...base, ai: false, aiProvider: pool.preferred, aiStatus: null };
      if (query.get('probe') === '1') {
        if (!(await aiLimit(ip))) throw new v.HttpError(429, AI_BUSY);
        const aiStatus = await pool.probe();
        return { ...base, ai: true, aiProvider: pool.active.provider, aiStatus };
      }
      return { ...base, ai: true, aiProvider: pool.active.provider, aiStatus: pool.active.status(), aiCircuits: pool.circuitState() };
    },

    'GET /api/geocode': async ({ query }) => {
      const q = v.cleanText(query.get('q'), 60);
      if (q.length < 2) throw new v.HttpError(400, 'Type at least two letters of a place name.');
      return { results: await data.geocode(q) };
    },

    'GET /api/reverse': async ({ query }) => {
      const { lat, lon } = v.coords(query.get('lat'), query.get('lon'));
      return data.reverse(lat, lon);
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
      if (!pool.configured.length) return { ai: false, analysis };
      if (!(await aiLimit(ip))) throw new v.HttpError(429, AI_BUSY);
      try {
        const out = await pool.run((client) => client.plan(factsFor(analysis, profile), profile, { lang }));
        return { ai: true, provider: out.provider, analysis, plan: out.result };
      } catch (err) {
        console.error('[plan] AI provider failed:', err.message);
        const failed = pool.failure(err);
        const detail = err instanceof GroundingError
          ? 'The answer failed the numeric grounding check.'
          : err instanceof ModelOutputError
            ? `${failed.label} returned a plan in an invalid format.`
            : `${failed.label} is unavailable (${failed.status.lastCall}${failed.status.lastDetail ? `: ${failed.status.lastDetail}` : ''}).`;
        return { ai: false, analysis, aiError: `${detail} Showing the rules-based plan.` };
      }
    },

    'POST /api/ask': async ({ body }, ip) => {
      const prepared = await prepareQuestion(body, ip);
      if (prepared.rules) return prepared.rules;
      try {
        const out = await prepared.run();
        return { answer: out.result, provider: out.provider };
      } catch (err) {
        throw new v.HttpError(502, askFailureMessage('ask', err));
      }
    },

    'GET /api/community/checkins': async ({ query }) => {
      if (!community) throw new v.HttpError(404, 'The community feed is turned off on this server.');
      return await community.list(query.get('city'));
    },

    'POST /api/community/checkins': async ({ body }, ip) => {
      if (!community) throw new v.HttpError(404, 'The community feed is turned off on this server.');
      if (!(await checkinLimit(ip))) throw new v.HttpError(429, 'You have shared several check-ins recently. Try again in a few minutes.');
      return { checkin: await community.add(body) };
    },

    'POST /api/community/report': async ({ body }, ip) => {
      if (!community) throw new v.HttpError(404, 'The community feed is turned off on this server.');
      if (!(await reportLimit(ip))) throw new v.HttpError(429, 'Too many reports. Try again later.');
      return await community.report(body.id, ip);
    },
  };

  async function streamAsk(req, res, ip) {
    const prepared = await prepareQuestion(await readJson(req), ip);
    const emit = openSse(req, res);
    if (prepared.rules) {
      emit('done', prepared.rules);
      return res.end();
    }
    try {
      const out = await prepared.run((message) => emit('status', { message }));
      emit('done', { answer: out.result, provider: out.provider });
    } catch (err) {
      emit('error', { error: askFailureMessage('ask/stream', err) });
    }
    return res.end();
  }

  async function ogImage(req, res, url) {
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

  return async function handler(req, res) {
    const ip = clientIp(req, Number(env.TRUST_PROXY) || 0);
    let url;
    try {
      try {
        url = new URL(req.url, 'http://localhost');
      } catch {
        throw new v.HttpError(400, 'Bad URL.');
      }

      if (url.pathname.startsWith('/api/')) {
        if (!dataLimit(ip)) throw new v.HttpError(429, SLOW_DOWN);
        if (req.method === 'GET' && url.pathname === '/api/og.png') return await ogImage(req, res, url);
        if (req.method === 'POST' && url.pathname === '/api/ask/stream') return await streamAsk(req, res, ip);
        const route = routes[`${req.method} ${url.pathname}`];
        if (!route) throw new v.HttpError(404, 'No such endpoint.');
        const body = req.method === 'POST' ? await readJson(req) : {};
        return await send(req, res, 200, await route({ query: url.searchParams, body }, ip));
      }

      if (req.method === 'GET' && VENDOR.has(url.pathname)) return await serveVendor(req, url.pathname, res);
      return await serveStatic(req, url, res);
    } catch (err) {
      const known = err instanceof v.HttpError;
      const status = known ? err.status : 502;
      if (!known) console.error(`[${req.method} ${url?.pathname ?? req.url}]`, err.message);
      const message = known ? err.message : 'The air-quality service did not answer. Try again in a moment.';
      if (res.headersSent) return res.end();
      return send(req, res, status, { error: message });
    }
  };
}

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createApp } from '../server/app.js';
import { OgUnavailableError, renderOgPng } from '../server/og.js';
import { createLimiter } from '../server/ratelimit.js';
import { cleanText, lang, profile } from '../server/validate.js';
import { stubFetch, upstream } from './helpers.js';

// Upstream timestamps that cover "now", so nowIdx is valid.
const start = Date.now() - 30 * 3600e3;
const data = upstream({ start: start - (start % 3600e3), offsetSec: 0, hours: 96 });
const safeData = upstream({ start: start - (start % 3600e3), offsetSec: 0, hours: 96, pm: () => 8 });
const severeData = upstream({ start: start - (start % 3600e3), offsetSec: 0, hours: 96, pm: () => 120 });
const plan = { summary: 'Hazy morning, clearer afternoon.', steps: [{ when: '14:00', category: 'outdoor', action: 'Walk now', impact: 'Lowest PM' }] };
const gemini = () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(plan) }] } }] });

const validPlan = {
  summary: 'Check the forecast before going out.',
  steps: [{ factId: 'outdoor_window', when: '14:00', category: 'outdoor', action: 'Check the estimated window before going out.', impact: 'Lowest estimated daylight PM2.5.' }],
};
const validGemini = () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(validPlan) }] } }] });

async function serve(env, fetchImpl, options = {}) {
  const server = createServer(createApp({ env, fetchImpl, ...options }));
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base };
}
const post = (base, path, body, headers = { 'content-type': 'application/json' }) =>
  fetch(base + path, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

let noAi, withAi, aiFetch;
before(async () => {
  noAi = await serve({}, stubFetch(data));
  aiFetch = stubFetch(safeData, gemini);
  withAi = await serve({ GEMINI_API_KEY: 'test-key', AI_RATE_PER_MIN: '2' }, aiFetch);
});
after(() => { noAi.server.close(); withAi.server.close(); });

test('health reports AI availability', async () => {
  assert.deepEqual(await (await fetch(`${noAi.base}/api/health`)).json(), { ok: true, ai: false, aiProvider: 'gemini', aiStatus: null, sensors: false, community: true, sharedLimits: 'local' });
  const h = await (await fetch(`${withAi.base}/api/health`)).json();
  assert.equal(h.ai, true);
  assert.equal(h.aiProvider, 'gemini');
  assert.equal(h.aiStatus.lastCall, 'untested');
  const probed = await (await fetch(`${withAi.base}/api/health?probe=1`)).json();
  assert.equal(probed.aiStatus.lastCall, 'ok', 'probe makes a real call');
});

test('conditions merges air and weather, requests forecast_days=3, and coalesces concurrent calls', async () => {
  const countingFetch = stubFetch(data);
  const srv = await serve({}, countingFetch);
  try {
    const [r1, r2] = await Promise.all([
      fetch(`${srv.base}/api/conditions?lat=28.6&lon=77.2&name=Delhi&countryCode=IN`),
      fetch(`${srv.base}/api/conditions?lat=28.6&lon=77.2&name=Delhi&countryCode=IN`),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.match(r1.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(r1.headers.get('content-security-policy'), /object-src 'none'/);
    assert.match(r1.headers.get('content-security-policy'), /frame-src 'none'/);
    assert.equal(countingFetch.calls.filter((c) => c.url.includes('air-quality-api')).length, 1, 'concurrent cold requests share one upstream fetch');
    assert.match(countingFetch.calls[0].url, /forecast_days=3/);
    const c = await r1.json();
    assert.equal(c.place, 'Delhi');
    assert.equal(c.countryCode, 'IN');
    assert.ok(c.nowIdx >= 0);
    assert.ok(c.hours.length - c.nowIdx >= 48, 'full 48h forward window is available');
    assert.equal(c.stations.reason, 'not_configured');
    assert.equal(c.stations.coverage, 'not_configured');
  } finally {
    srv.server.close();
  }
});

test('rejects bad coordinates and short searches', async () => {
  assert.equal((await fetch(`${noAi.base}/api/conditions?lat=999&lon=0`)).status, 400);
  assert.equal((await fetch(`${noAi.base}/api/geocode?q=a`)).status, 400);
  assert.equal((await fetch(`${noAi.base}/api/conditions`)).status, 400, 'missing coordinates are not 0,0');
  assert.equal((await fetch(`${noAi.base}/%ZZ`)).status, 400);
});

test('geocode returns trimmed results', async () => {
  const r = await (await fetch(`${noAi.base}/api/geocode?q=Delhi`)).json();
  assert.deepEqual(r.results[0], { name: 'Delhi', region: 'Delhi, India', lat: 28.65, lon: 77.23, countryCode: 'IN' });
});

test('configured-but-down Redis tightens per-instance limits instead of failing open', async () => {
  const base = stubFetch(data);
  let redisCalls = 0;
  const fetchImpl = async (url, opts) => {
    if (String(url).startsWith('https://redis.invalid')) { redisCalls++; throw new Error('ECONNREFUSED'); }
    return base(url, opts);
  };
  // Shared limit 8 per 10 min -> 2 per instance while Redis is unreachable.
  const srv = await serve({ KV_REST_API_URL: 'https://redis.invalid', KV_REST_API_TOKEN: 't', CHECKIN_RATE_PER_10MIN: '8' }, fetchImpl);
  try {
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await post(srv.base, '/api/community/checkins', { city: 'Delhi', condition: 'smoke', consent: true })).status);
    assert.equal(statuses[2], 429, `third check-in is limited (got ${statuses.join(',')})`);
    assert.equal(redisCalls, 1, 'after the first failure Redis is skipped during the cooldown');
    assert.equal((await (await fetch(`${srv.base}/api/health`)).json()).sharedLimits, 'degraded-local');
  } finally {
    srv.server.close();
  }
});

test('reverse geocode turns coordinates into a place name at ~1 km precision', async () => {
  const fetchImpl = stubFetch(data);
  const srv = await serve({}, fetchImpl);
  try {
    const r = await (await fetch(`${srv.base}/api/reverse?lat=28.56789&lon=77.24321`)).json();
    assert.deepEqual(r, { name: 'Lajpat Nagar, New Delhi', countryCode: 'IN' });
    const call = fetchImpl.calls.find((c) => c.url.includes('nominatim'));
    assert.match(call.url, /lat=28\.57&lon=77\.24/, 'coordinates are rounded before leaving the server');
    assert.match(call.opts.headers['user-agent'], /^Kohra air-quality app/);
    await fetch(`${srv.base}/api/reverse?lat=28.56789&lon=77.24321`);
    assert.equal(fetchImpl.calls.filter((c) => c.url.includes('nominatim')).length, 1, 'repeat lookups are cached');
    assert.equal((await fetch(`${srv.base}/api/reverse?lat=999&lon=0`)).status, 400);
  } finally {
    srv.server.close();
  }
});

test('reverse geocode failure returns a null name instead of an error', async () => {
  const srv = await serve({}, async () => ({ ok: false, status: 503, json: async () => ({}) }));
  try {
    const res = await fetch(`${srv.base}/api/reverse?lat=28.6&lon=77.2`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { name: null, countryCode: '' });
  } finally {
    srv.server.close();
  }
});

test('plan falls back to rules when no API key is set', async () => {
  const r = await (await post(noAi.base, '/api/plan', { lat: 28.6, lon: 77.2, profile: { kids: true } })).json();
  assert.equal(r.ai, false);
  assert.ok(r.analysis.actions.length > 0);
});

test('unhealthy forecasts keep the complete plan rules-based even when a model key exists', async () => {
  const fetchImpl = stubFetch(severeData, gemini);
  const srv = await serve({ GEMINI_API_KEY: 'test-key' }, fetchImpl);
  try {
    const response = await post(srv.base, '/api/plan', { lat: 28.6, lon: 77.2, profile: { kids: true } });
    const result = await response.json();
    assert.equal(result.ai, false);
    assert.match(result.aiError, /rules-based here/);
    assert.equal(result.analysis.outdoorUnhealthy, true);
    assert.ok(result.analysis.actions.length > 0);
    assert.equal(fetchImpl.calls.some((call) => call.url.includes('generativelanguage')), false);
  } finally {
    srv.server.close();
  }
});

test('outdoor safety questions use fixed guidance without calling the model', async () => {
  const fetchImpl = stubFetch(severeData, gemini);
  const srv = await serve({ GEMINI_API_KEY: 'test-key' }, fetchImpl);
  try {
    const response = await post(srv.base, '/api/ask', {
      lat: 28.6, lon: 77.2, question: 'Can my children play outside today?',
    });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.provider, 'rules');
    assert.match(result.answer, /not healthy for time outside/);
    assert.match(result.answer, /Do not schedule outdoor play/);
    assert.equal(fetchImpl.calls.some((call) => call.url.includes('generativelanguage')), false);

    const stream = await post(srv.base, '/api/ask/stream', {
      lat: 28.6, lon: 77.2, question: 'Can I take a walk outside today?',
    });
    const body = await stream.text();
    assert.equal(stream.status, 200);
    assert.match(body, /event: done/);
    assert.match(body, /not healthy for time outside/);
  } finally {
    srv.server.close();
  }
});

test('plan uses Gemini with the key in a header, not the URL', async () => {
  const validStepPlan = {
    summary: 'Hazy morning, clearer afternoon.',
    steps: [{ factId: 'outdoor_window', when: '14:00', category: 'outdoor', action: 'Check window', impact: 'Lowest forecast PM' }],
  };
  const srv = await serve({ GEMINI_API_KEY: 'test-key' }, stubFetch(safeData, () => ({
    candidates: [{ content: { parts: [{ text: JSON.stringify(validStepPlan) }] } }],
  })));
  try {
    const r = await (await post(srv.base, '/api/plan', { lat: 28.6, lon: 77.2, profile: { commute: 'car', commuteKm: 5 } })).json();
    assert.equal(r.ai, true);
    assert.equal(r.plan.summary, validStepPlan.summary);
  } finally {
    srv.server.close();
  }
  await post(withAi.base, '/api/plan', { lat: 28.6, lon: 77.2, profile: { commute: 'car', commuteKm: 5 } });
  const call = aiFetch.calls.find((c) => c.url.includes('generativelanguage'));
  assert.equal(call.opts.headers['x-goog-api-key'], 'test-key');
  assert.ok(!call.url.includes('test-key'));
  assert.match(call.opts.body, /FACTS/);
});

test('Groq can be selected independently and uses its API key and model', async () => {
  const validStepPlan = {
    summary: 'Hazy morning, clearer afternoon.',
    steps: [{ factId: 'outdoor_window', when: '14:00', category: 'outdoor', action: 'Check window', impact: 'Lowest forecast PM' }],
  };
  const groqFetch = stubFetch(safeData, () => ({
    candidates: [{ content: { parts: [{ text: JSON.stringify(validStepPlan) }] } }],
  }));
  const groq = await serve({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'groq-test-key' }, groqFetch);
  try {
    const health = await (await fetch(`${groq.base}/api/health`)).json();
    assert.equal(health.aiProvider, 'groq');
    const r = await (await post(groq.base, '/api/plan', { lat: 28.6, lon: 77.2 })).json();
    assert.equal(r.ai, true);
    assert.equal(r.provider, 'groq');
    const call = groqFetch.calls.find((item) => item.url.includes('api.groq.com'));
    assert.equal(call.opts.headers.authorization, 'Bearer groq-test-key');
    assert.ok(!call.url.includes('groq-test-key'));
    const request = JSON.parse(call.opts.body);
    assert.equal(request.model, 'openai/gpt-oss-120b');
    assert.equal(request.response_format.json_schema.strict, true);
  } finally {
    groq.server.close();
  }
});

test('AI configuration accepts either provider key and rejects invalid providers', async () => {
  const groq = await serve({ AI_PROVIDER: 'groq' }, stubFetch(data));
  try {
    const health = await (await fetch(`${groq.base}/api/health`)).json();
    assert.equal(health.ai, false);
    assert.equal(health.aiProvider, 'groq');
    const response = await post(groq.base, '/api/ask', { lat: 28.6, lon: 77.2, question: 'What should we do?' });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /GEMINI_API_KEY or GROQ_API_KEY/);
  } finally {
    groq.server.close();
  }
  assert.throws(() => createApp({ env: { AI_PROVIDER: 'unknown' } }), /AI_PROVIDER must be/);
});

test('backup-only configuration serves AI even when the preferred provider key is absent', async () => {
  const fetchImpl = stubFetch(safeData, validGemini);
  const automatic = await serve({ GROQ_API_KEY: 'groq-only-key' }, fetchImpl);
  try {
    const health = await (await fetch(`${automatic.base}/api/health`)).json();
    assert.equal(health.aiProvider, 'groq', 'a sole Groq key is selected automatically');
  } finally {
    automatic.server.close();
  }

  const groq = await serve({ AI_PROVIDER: 'gemini', GROQ_API_KEY: 'groq-only-key' }, fetchImpl);
  try {
    const health = await (await fetch(`${groq.base}/api/health`)).json();
    assert.equal(health.ai, true);
    assert.equal(health.aiProvider, 'groq');
    const response = await post(groq.base, '/api/plan', { lat: 28.6, lon: 77.2 });
    const result = await response.json();
    assert.equal(result.ai, true);
    assert.equal(result.provider, 'groq');
  } finally {
    groq.server.close();
  }
});

test('unreachable preferred provider falls back and health probe reports the working provider', async () => {
  const aiFetch = stubFetch(safeData, validGemini);
  const calls = [];
  const fetchImpl = async (url, options) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('generativelanguage')) throw new TypeError('fetch failed');
    return aiFetch(url, options);
  };
  const srv = await serve({ GEMINI_API_KEY: 'gemini-key', GROQ_API_KEY: 'groq-key' }, fetchImpl);
  try {
    const health = await (await fetch(`${srv.base}/api/health?probe=1`)).json();
    assert.equal(health.aiProvider, 'groq');
    assert.equal(health.aiStatus.lastCall, 'ok');

    const result = await (await post(srv.base, '/api/plan', { lat: 28.6, lon: 77.2 })).json();
    assert.equal(result.ai, true);
    assert.equal(result.provider, 'groq');
    assert.ok(calls.some((url) => url.includes('generativelanguage')));
    assert.ok(calls.some((url) => url.includes('api.groq.com')));
  } finally {
    srv.server.close();
  }
});

test('plan uses rules when both configured AI providers fail', async () => {
  const srv = await serve({ GEMINI_API_KEY: 'gemini-key', GROQ_API_KEY: 'groq-key' }, stubFetch(safeData));
  try {
    const result = await (await post(srv.base, '/api/plan', { lat: 28.6, lon: 77.2 })).json();
    assert.equal(result.ai, false);
    assert.match(result.aiError, /Groq is unavailable/);
    assert.match(result.aiError, /rules-based plan/);
    assert.ok(result.analysis.actions.length > 0);
  } finally {
    srv.server.close();
  }
});

test('plan falls back to rules with a reason when Gemini fails', async () => {
  const broken = await serve({ GEMINI_API_KEY: 'k' }, stubFetch(safeData));
  const r = await (await post(broken.base, '/api/plan', { lat: 28.6, lon: 77.2 })).json();
  broken.server.close();
  assert.equal(r.ai, false);
  assert.match(r.aiError, /error 500/);
  assert.match(r.aiError, /rules-based plan/);
  assert.ok(r.analysis.actions.length > 0);
});

test('plan identifies invalid structured output instead of claiming Gemini is unavailable', async () => {
  const invalidOutput = () => ({ candidates: [{ content: { parts: [{ text: '{"summary":"incomplete' }] } }] });
  const broken = await serve({ GEMINI_API_KEY: 'k' }, stubFetch(safeData, invalidOutput));
  try {
    const r = await (await post(broken.base, '/api/plan', { lat: 28.6, lon: 77.2 })).json();
    assert.equal(r.ai, false);
    assert.match(r.aiError, /plan in an invalid format/);
    assert.doesNotMatch(r.aiError, /unavailable \(ok\)/);
    assert.ok(r.analysis.actions.length > 0);
  } finally {
    broken.server.close();
  }
});

test('ask: 503 without key, 429 past the AI rate limit', async () => {
  assert.equal((await post(noAi.base, '/api/ask', { lat: 1, lon: 1, question: 'Is it safe?' })).status, 503);
  const statuses = [];
  for (let i = 0; i < 3; i++) statuses.push((await post(withAi.base, '/api/ask', { lat: 28.6, lon: 77.2, question: 'Can I run?' })).status);
  assert.ok(statuses.includes(429));
});

test('rejects non-JSON, oversized and malformed bodies', async () => {
  assert.equal((await post(noAi.base, '/api/plan', 'x', { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post(noAi.base, '/api/plan', '{bad')).status, 400);
  assert.equal((await post(noAi.base, '/api/plan', { pad: 'x'.repeat(9000) })).status, 413);
});

test('static files are served, path traversal is blocked, and gzip compresses text assets', async () => {
  const home = await fetch(`${noAi.base}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  assert.notEqual((await fetch(`${noAi.base}/%2e%2e/package.json`)).status, 200);
  assert.equal((await fetch(`${noAi.base}/api/nope`)).status, 404);

  // Node fetch auto-decompresses gzip, so inspect raw socket/compression via http or verify content-encoding on compressed JS
  const mapRes = await fetch(`${noAi.base}/vendor/maplibre/maplibre-gl.mjs`, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(mapRes.status, 200);
  assert.equal(mapRes.headers.get('content-encoding'), 'gzip');
  assert.ok(gunzipSync.name); // imported cleanly
});

test('vendor assets, OG image PNG, dynamic OG meta tags, and ask SSE stream work', async () => {
  const fontRes = await fetch(`${noAi.base}/vendor/fonts/atkinson-400.woff2`);
  assert.equal(fontRes.status, 200);
  assert.equal(fontRes.headers.get('content-type'), 'font/woff2');

  const mapJs = await fetch(`${noAi.base}/vendor/maplibre/maplibre-gl.mjs`);
  assert.equal(mapJs.status, 200);

  const ogPng = await fetch(`${noAi.base}/api/og.png?lat=28.6&lon=77.2&name=Delhi&cc=IN`);
  assert.equal(ogPng.status, 200);
  assert.equal(ogPng.headers.get('content-type'), 'image/png');
  const bytes = new Uint8Array(await ogPng.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

  const sharedHtml = await (await fetch(`${noAi.base}/?lat=28.6&lon=77.2&name=Delhi&cc=IN`)).text();
  assert.match(sharedHtml, /property="og:image" content="\/api\/og\.png\?/);

  const streamSrv = await serve({ GEMINI_API_KEY: 'test-key' }, stubFetch(safeData, () => ({
    candidates: [{ content: { parts: [{ text: 'PM2.5 is high today, avoid outdoor exercise.' }] } }],
  })));
  const sseRes = await post(streamSrv.base, '/api/ask/stream', { lat: 28.6, lon: 77.2, question: 'What is the current air reading?' });
  const sseText = await sseRes.text();
  streamSrv.server.close();
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get('content-type'), /text\/event-stream/);
  assert.match(sseText, /event: done/);
  assert.match(sseText, /PM2\.5 is high today/);
});

test('missing resvg binary surfaces OgUnavailableError cleanly without crashing server', async () => {
  await assert.rejects(
    renderOgPng(
      { nowT: '2026-11-29T12:00', band: { key: 'moderate', label: 'Moderate' }, place: 'Delhi', aqi: 80, pm25: 25, pm24: 25, cigarettes: 1.1, lids: [] },
      { loadResvg: async () => { throw new Error('Cannot find native binary'); } },
    ),
    OgUnavailableError,
  );
});

test('validation whitelists profile fields, lang, and cleans text', () => {
  const p = profile({ commute: 'rocket', commuteKm: -5, heating: 'coal', volume: 60, cadr: 300, sources: ['coil', 'evil'], extra: 1 });
  assert.equal(p.commute, 'metro');
  assert.equal(p.commuteKm, 0);
  assert.equal(p.volume, 60);
  assert.equal(p.cadr, 300);
  assert.deepEqual(p.sources, ['coil']);
  assert.ok(!('extra' in p));
  assert.equal(lang('hi'), 'hi');
  assert.equal(lang('fr'), 'en');
  assert.equal(cleanText('<script>hi\u0000</script>', 100), 'script hi /script');
});

test('OpenAQ v3 station enrichment fetches latest PM2.5 and drops stale stations', async () => {
  const recent = new Date(Date.now() - 3600e3).toISOString();
  const baseFetch = stubFetch(data);
  const openaqFetch = async (url, opts) => {
    const u = String(url);
    if (u.includes('api.openaq.org/v3/locations?')) {
      assert.equal(opts.headers['x-api-key'], 'oaq-test');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            { id: 13, name: 'Old Station', distance: 500, datetimeLast: { utc: '2018-02-22T04:00:00Z' }, coordinates: { latitude: 28.6, longitude: 77.2 }, sensors: [{ id: 1, parameter: { id: 2, name: 'pm25' } }] },
            { id: 50, name: 'Live Station', distance: 3200, datetimeLast: { utc: recent }, coordinates: { latitude: 28.66, longitude: 77.14 }, sensors: [{ id: 396, parameter: { id: 2, name: 'pm25' } }] },
            { id: 51, name: 'Slow Station', distance: 4200, datetimeLast: { utc: recent }, coordinates: { latitude: 28.62, longitude: 77.18 }, sensors: [{ id: 397, parameter: { id: 2, name: 'pm25' } }] },
          ],
        }),
      };
    }
    if (u.includes('api.openaq.org/v3/locations/50/latest')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ results: [{ sensorsId: 396, value: 142.34, datetime: { utc: recent } }] }),
      };
    }
    if (u.includes('api.openaq.org/v3/locations/51/latest')) {
      return { ok: false, status: 503, json: async () => ({}) };
    }
    return baseFetch(url, opts);
  };
  const srv = await serve({ OPENAQ_API_KEY: 'oaq-test' }, openaqFetch);
  const c = await (await fetch(`${srv.base}/api/conditions?lat=28.6&lon=77.2&name=Delhi&countryCode=IN`)).json();
  srv.server.close();
  assert.equal(c.stations.available, true);
  assert.equal(c.stations.coverage, 'partial');
  assert.equal(c.stations.staleCount, 1);
  assert.equal(c.stations.items.length, 1);
  assert.equal(c.stations.items[0].name, 'Live Station');
  assert.equal(c.stations.items[0].pm25, 142.3);
  assert.equal(c.stations.items[0].distanceKm, 3.2);
  assert.equal(c.stations.reason, 'ok');
  assert.equal(c.stations.partial, true);
  assert.equal(c.stations.items[0].updatedAt, recent);
});

test('OpenAQ upstream failure is surfaced while regional conditions remain available', async () => {
  const baseFetch = stubFetch(data);
  const openaqFetch = async (url, opts) => {
    if (String(url).includes('api.openaq.org')) return { ok: false, status: 503, json: async () => ({}) };
    return baseFetch(url, opts);
  };
  const srv = await serve({ OPENAQ_API_KEY: 'oaq-test' }, openaqFetch);
  const response = await fetch(`${srv.base}/api/conditions?lat=28.6&lon=77.2&name=Delhi&countryCode=IN`);
  const conditions = await response.json();
  srv.server.close();
  assert.equal(response.status, 200);
  assert.ok(conditions.hours.length > 0);
  assert.equal(conditions.stations.available, false);
  assert.equal(conditions.stations.coverage, 'error');
  assert.equal(conditions.stations.reason, 'http_503');
});

test('slow optional OpenAQ enrichment is aborted without delaying live regional conditions', async () => {
  const baseFetch = stubFetch(data);
  const fetchImpl = async (url, opts) => {
    if (String(url).includes('api.openaq.org')) {
      return new Promise((resolve, reject) => {
        if (opts.signal.aborted) {
          reject(opts.signal.reason);
          return;
        }
        opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true });
      });
    }
    return baseFetch(url, opts);
  };
  const srv = await serve({ OPENAQ_API_KEY: 'oaq-test' }, fetchImpl, { stationTimeoutMs: 25 });
  try {
    const started = Date.now();
    const response = await fetch(`${srv.base}/api/conditions?lat=28.6&lon=77.2&name=Delhi`);
    const conditions = await response.json();
    assert.equal(response.status, 200);
    assert.ok(Date.now() - started < 1000, 'optional station timeout should not hold the core forecast open');
    assert.ok(conditions.hours.length > 0);
    assert.equal(conditions.stations.reason, 'timeout');
    assert.equal(conditions.stations.coverage, 'error');
  } finally {
    srv.server.close();
  }
});

test('malformed Open-Meteo responses are rejected instead of being normalized silently', async () => {
  const baseFetch = stubFetch(data);
  const fetchImpl = (url, opts) => String(url).includes('air-quality-api')
    ? Promise.resolve({ ok: true, status: 200, json: async () => ({ hourly: {} }) })
    : baseFetch(url, opts);
  const srv = await serve({}, fetchImpl);
  try {
    const response = await fetch(`${srv.base}/api/conditions?lat=28.6&lon=77.2`);
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /air-quality service did not answer/);
  } finally {
    srv.server.close();
  }
});

test('limiter resets after its window', () => {
  let t = 0;
  const allow = createLimiter({ limit: 1, windowMs: 1000, now: () => t });
  assert.equal(allow('a'), true);
  assert.equal(allow('a'), false);
  t = 1000;
  assert.equal(allow('a'), true);
});

test('limiter bounds identities without clearing active clients when capacity is reached', () => {
  let t = 0;
  const allow = createLimiter({ limit: 2, windowMs: 1000, maxEntries: 2, now: () => t });
  assert.equal(allow('a'), true);
  assert.equal(allow('b'), true);
  assert.equal(allow('c'), false, 'new identities fail closed while all slots are active');
  assert.equal(allow('a'), true, 'capacity pressure does not reset an active client');
  t = 1000;
  assert.equal(allow('c'), true, 'expired identities are reclaimed');
});

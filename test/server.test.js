import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { createLimiter } from '../server/ratelimit.js';
import { cleanText, profile } from '../server/validate.js';
import { stubFetch, upstream } from './helpers.js';

// Upstream timestamps that cover "now", so nowIdx is valid.
const start = Date.now() - 30 * 3600e3;
const data = upstream({ start: start - (start % 3600e3), offsetSec: 0 });
const plan = { summary: 'Hazy morning, clearer afternoon.', steps: [{ when: '14:00', category: 'outdoor', action: 'Walk now', impact: 'Lowest PM' }] };
const gemini = () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(plan) }] } }] });

async function serve(env, fetchImpl) {
  const server = createServer(createApp({ env, fetchImpl }));
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base };
}
const post = (base, path, body, headers = { 'content-type': 'application/json' }) =>
  fetch(base + path, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

let noAi, withAi, aiFetch;
before(async () => {
  noAi = await serve({}, stubFetch(data));
  aiFetch = stubFetch(data, gemini);
  withAi = await serve({ GEMINI_API_KEY: 'test-key', AI_RATE_PER_MIN: '2' }, aiFetch);
});
after(() => { noAi.server.close(); withAi.server.close(); });

test('health reports AI availability', async () => {
  assert.deepEqual(await (await fetch(`${noAi.base}/api/health`)).json(), { ok: true, ai: false, aiStatus: null });
  const h = await (await fetch(`${withAi.base}/api/health`)).json();
  assert.equal(h.ai, true);
  assert.equal(h.aiStatus.lastCall, 'untested');
  const probed = await (await fetch(`${withAi.base}/api/health?probe=1`)).json();
  assert.equal(probed.aiStatus.lastCall, 'ok', 'probe makes a real call');
});

test('conditions merges air and weather and sets security headers', async () => {
  const res = await fetch(`${noAi.base}/api/conditions?lat=28.6&lon=77.2&name=Delhi`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  const c = await res.json();
  assert.equal(c.place, 'Delhi');
  assert.ok(c.nowIdx >= 0);
  assert.ok('blh' in c.hours[0] && 'pm25' in c.hours[0]);
});

test('rejects bad coordinates and short searches', async () => {
  assert.equal((await fetch(`${noAi.base}/api/conditions?lat=999&lon=0`)).status, 400);
  assert.equal((await fetch(`${noAi.base}/api/geocode?q=a`)).status, 400);
  assert.equal((await fetch(`${noAi.base}/api/conditions`)).status, 400, 'missing coordinates are not 0,0');
  assert.equal((await fetch(`${noAi.base}/%ZZ`)).status, 400);
});

test('geocode returns trimmed results', async () => {
  const r = await (await fetch(`${noAi.base}/api/geocode?q=Delhi`)).json();
  assert.deepEqual(r.results[0], { name: 'Delhi', region: 'Delhi, India', lat: 28.65, lon: 77.23 });
});

test('plan falls back to rules when no API key is set', async () => {
  const r = await (await post(noAi.base, '/api/plan', { lat: 28.6, lon: 77.2, profile: { kids: true } })).json();
  assert.equal(r.ai, false);
  assert.ok(r.analysis.actions.length > 0);
});

test('plan uses Gemini with the key in a header, not the URL', async () => {
  const r = await (await post(withAi.base, '/api/plan', { lat: 28.6, lon: 77.2, profile: { commute: 'car', commuteKm: 5 } })).json();
  assert.equal(r.ai, true);
  assert.equal(r.plan.summary, plan.summary);
  const call = aiFetch.calls.find((c) => c.url.includes('generativelanguage'));
  assert.equal(call.opts.headers['x-goog-api-key'], 'test-key');
  assert.ok(!call.url.includes('test-key'));
  assert.match(call.opts.body, /FACTS/);
});

test('plan falls back to rules with a reason when Gemini fails', async () => {
  const broken = await serve({ GEMINI_API_KEY: 'k' }, stubFetch(data)); // stub returns 500 for Gemini
  const r = await (await post(broken.base, '/api/plan', { lat: 28.6, lon: 77.2 })).json();
  broken.server.close();
  assert.equal(r.ai, false);
  assert.match(r.aiError, /built-in rules/);
  assert.ok(r.analysis.actions.length > 0);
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

test('static files are served and path traversal is blocked', async () => {
  const home = await fetch(`${noAi.base}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  assert.notEqual((await fetch(`${noAi.base}/%2e%2e/package.json`)).status, 200);
  assert.equal((await fetch(`${noAi.base}/api/nope`)).status, 404);
});

test('validation whitelists profile fields and cleans text', () => {
  const p = profile({ commute: 'rocket', commuteKm: -5, heating: 'coal', sources: ['coil', 'evil'], extra: 1 });
  assert.equal(p.commute, 'metro');
  assert.equal(p.commuteKm, 0);
  assert.deepEqual(p.sources, ['coil']);
  assert.ok(!('extra' in p));
  assert.equal(cleanText('<script>hi\u0000</script>', 100), 'script hi /script');
});

test('limiter resets after its window', () => {
  let t = 0;
  const allow = createLimiter({ limit: 1, windowMs: 1000, now: () => t });
  assert.equal(allow('a'), true);
  assert.equal(allow('a'), false);
  t = 1000;
  assert.equal(allow('a'), true);
});

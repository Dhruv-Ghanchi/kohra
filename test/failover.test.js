// Provider failover classification, circuit breaker, /api/ask + SSE failover, community feed API.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createApp } from '../server/app.js';
import { kindForStatus, kindForTransport, ProviderError } from '../server/errors.js';
import { stubFetch, upstream } from './helpers.js';

const start = Date.now() - 30 * 3600e3;
const safeData = upstream({ start: start - (start % 3600e3), offsetSec: 0, hours: 96, pm: () => 8 });
const ANSWER = 'Air looks fine for a short walk this afternoon.';
const QUESTION = 'What should I cook for dinner tonight?';

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const geminiOk = (text = ANSWER) => json({ candidates: [{ content: { parts: [{ text }] } }] });
const groqOk = (text = ANSWER) => json({ choices: [{ message: { content: text } }] });

/** Behaviours: () => Response | throws. Counts calls per provider. */
function scripted({ gemini, groq }) {
  const data = stubFetch(safeData);
  const counts = { gemini: 0, groq: 0 };
  const fn = async (url, opts) => {
    const u = String(url);
    if (u.includes('generativelanguage')) { counts.gemini += 1; return gemini(counts.gemini); }
    if (u.includes('api.groq.com')) { counts.groq += 1; return groq(counts.groq); }
    return data(url, opts);
  };
  fn.counts = counts;
  return fn;
}

async function serve(env, fetchImpl, options = {}) {
  const server = createServer(createApp({ env: { AI_RATE_PER_MIN: '500', ...env }, fetchImpl, ...options }));
  await new Promise((r) => server.listen(0, r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
const post = (base, path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const ask = (base) => post(base, '/api/ask', { lat: 28.6, lon: 77.2, question: QUESTION });
const BOTH = { GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q' };

test('ProviderError classification: transient and config errors fail over, others do not', () => {
  assert.equal(kindForStatus(408), 'timeout');
  assert.equal(kindForStatus(429), 'rate_limited');
  assert.equal(kindForStatus(503), 'server_error');
  assert.equal(kindForStatus(401), 'auth');
  assert.equal(kindForStatus(404), 'not_found');
  assert.equal(kindForStatus(400), 'bad_request');
  // Google AI Studio reports an invalid key as 400 API_KEY_INVALID; it must fail over like a 401.
  assert.equal(kindForStatus(400, '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}'), 'auth');
  assert.equal(kindForStatus(400, 'Request contains an invalid argument.'), 'bad_request');
  assert.equal(kindForTransport(Object.assign(new Error('t'), { name: 'TimeoutError' })), 'timeout');
  assert.equal(kindForTransport(new TypeError('fetch failed')), 'network');
  for (const kind of ['network', 'timeout', 'rate_limited', 'server_error', 'empty', 'invalid_response']) {
    const e = new ProviderError('x', { kind });
    assert.equal(e.transient, true, kind);
    assert.equal(e.failover, true, kind);
  }
  for (const kind of ['auth', 'not_found']) assert.equal(new ProviderError('x', { kind }).failover, true, kind);
  for (const kind of ['bad_request', 'refused']) assert.equal(new ProviderError('x', { kind }).failover, false, kind);
});

const failureCases = [
  ['timeout', () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); }],
  ['429', () => json({ error: { message: 'quota' } }, 429)],
  ['5xx', () => json({}, 503)],
  ['network', () => { throw new TypeError('fetch failed'); }],
  ['empty answer', () => json({ candidates: [] })],
  ['unreadable body', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } })],
];

for (const [name, failing] of failureCases) {
  test(`/api/ask fails over to the backup on Gemini ${name}`, async () => {
    const fetchImpl = scripted({ gemini: failing, groq: () => groqOk() });
    const srv = await serve(BOTH, fetchImpl);
    try {
      const res = await ask(srv.base);
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.provider, 'groq');
      assert.equal(body.answer, ANSWER);
      assert.ok(fetchImpl.counts.gemini >= 1);
    } finally {
      srv.server.close();
    }
  });
}

test('SSE /api/ask/stream fails over on 5xx and streams the backup answer', async () => {
  const fetchImpl = scripted({ gemini: () => json({}, 500), groq: () => groqOk() });
  const srv = await serve(BOTH, fetchImpl);
  try {
    const res = await post(srv.base, '/api/ask/stream', { lat: 28.6, lon: 77.2, question: QUESTION });
    const text = await res.text();
    assert.match(text, /event: done/);
    assert.match(text, /"provider":"groq"/);
    assert.doesNotMatch(text, /event: error/);
  } finally {
    srv.server.close();
  }
});

test('SSE reports an error event when both providers fail', async () => {
  const fetchImpl = scripted({ gemini: () => json({}, 503), groq: () => json({}, 503) });
  const srv = await serve(BOTH, fetchImpl);
  try {
    const text = await (await post(srv.base, '/api/ask/stream', { lat: 28.6, lon: 77.2, question: QUESTION })).text();
    assert.match(text, /event: error/);
    assert.match(text, /did not answer/);
  } finally {
    srv.server.close();
  }
});

test('grounding failures are NOT sent to the backup provider', async () => {
  const fetchImpl = scripted({ gemini: () => geminiOk('PM2.5 is 987 µg/m³ right now.'), groq: () => groqOk() });
  const srv = await serve(BOTH, fetchImpl);
  try {
    const res = await ask(srv.base);
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /grounding check/);
    assert.equal(fetchImpl.counts.groq, 0, 'question must not be shared with the second provider');
  } finally {
    srv.server.close();
  }
});

test('bad requests (400) are NOT sent to the backup provider', async () => {
  const fetchImpl = scripted({ gemini: () => json({ error: { message: 'invalid' } }, 400), groq: () => groqOk() });
  const srv = await serve(BOTH, fetchImpl);
  try {
    assert.equal((await ask(srv.base)).status, 502);
    assert.equal(fetchImpl.counts.groq, 0);
  } finally {
    srv.server.close();
  }
});

test('malformed structured plan output is NOT sent to the backup provider', async () => {
  const fetchImpl = scripted({ gemini: () => geminiOk('{"summary":"cut'), groq: () => groqOk('{}') });
  const srv = await serve(BOTH, fetchImpl);
  try {
    const r = await (await post(srv.base, '/api/plan', { lat: 28.6, lon: 77.2 })).json();
    assert.equal(r.ai, false);
    assert.match(r.aiError, /invalid format/);
    assert.equal(fetchImpl.counts.groq, 0);
  } finally {
    srv.server.close();
  }
});

test('both providers fail, then recover on a later request', async () => {
  let healthy = false;
  const fetchImpl = scripted({
    gemini: () => (healthy ? geminiOk() : json({}, 503)),
    groq: () => (healthy ? groqOk() : json({}, 503)),
  });
  const srv = await serve(BOTH, fetchImpl);
  try {
    assert.equal((await ask(srv.base)).status, 502);
    healthy = true;
    const res = await ask(srv.base);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).answer, ANSWER);
  } finally {
    srv.server.close();
  }
});

test('circuit breaker skips an open provider and retries it after the cooldown', async () => {
  let clock = Date.now();
  let geminiDown = true;
  let groqDown = false;
  const fetchImpl = scripted({
    gemini: () => (geminiDown ? json({}, 503) : geminiOk()),
    groq: () => (groqDown ? json({}, 503) : groqOk()),
  });
  const srv = await serve(BOTH, fetchImpl, { now: () => clock, breaker: { threshold: 1, transientCooldownMs: 30_000 } });
  try {
    // 1) Gemini fails -> its circuit opens; Groq answers.
    assert.equal((await (await ask(srv.base)).json()).provider, 'groq');
    let h = await (await fetch(`${srv.base}/api/health`)).json();
    assert.equal(h.aiCircuits.find((c) => c.provider === 'gemini').open, true);

    // 2) Groq now fails too; Gemini is open so it is skipped (no extra Gemini call).
    groqDown = true;
    const geminiCalls = fetchImpl.counts.gemini;
    assert.equal((await ask(srv.base)).status, 502);
    assert.equal(fetchImpl.counts.gemini, geminiCalls, 'open circuit is not called');

    // 3) After the cooldown Gemini is tried again and recovers.
    geminiDown = false;
    clock += 31_000;
    const res = await ask(srv.base);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).provider, 'gemini');
    h = await (await fetch(`${srv.base}/api/health`)).json();
    assert.equal(h.aiCircuits.find((c) => c.provider === 'gemini').failures, 0, 'success resets the breaker');
  } finally {
    srv.server.close();
  }
});

test('circuit opens after the threshold and the open provider is skipped', async () => {
  const clock = Date.now();
  const fetchImpl = scripted({ gemini: () => json({}, 503), groq: () => json({}, 503) });
  const srv = await serve(BOTH, fetchImpl, { now: () => clock, breaker: { threshold: 2, transientCooldownMs: 30_000 } });
  try {
    await ask(srv.base);
    await ask(srv.base);
    const h = await (await fetch(`${srv.base}/api/health`)).json();
    assert.ok(h.aiCircuits.every((c) => c.open), JSON.stringify(h.aiCircuits));
    const g = fetchImpl.counts.gemini;
    const q = fetchImpl.counts.groq;
    assert.equal((await ask(srv.base)).status, 502);
    assert.equal((fetchImpl.counts.gemini - g) + (fetchImpl.counts.groq - q) > 0, true, 'all-open still tries one provider');
    assert.ok(fetchImpl.counts.gemini - g === 0 || fetchImpl.counts.groq - q === 0, 'only the soonest-closing provider is tried');
  } finally {
    srv.server.close();
  }
});

test('config errors (401) open the circuit immediately for the long cooldown', async () => {
  const clock = Date.now();
  const fetchImpl = scripted({ gemini: () => json({}, 401), groq: () => groqOk() });
  const srv = await serve(BOTH, fetchImpl, { now: () => clock });
  try {
    assert.equal((await (await ask(srv.base)).json()).provider, 'groq');
    const h = await (await fetch(`${srv.base}/api/health`)).json();
    assert.equal(h.aiCircuits.find((c) => c.provider === 'gemini').open, true);
  } finally {
    srv.server.close();
  }
});

test('AI_FAILOVER=off keeps requests with a single provider', async () => {
  const fetchImpl = scripted({ gemini: () => json({}, 503), groq: () => groqOk() });
  const srv = await serve({ ...BOTH, AI_FAILOVER: 'off' }, fetchImpl);
  try {
    assert.equal((await ask(srv.base)).status, 502);
    assert.equal(fetchImpl.counts.groq, 0);
  } finally {
    srv.server.close();
  }
});

/* ---------- community feed ---------- */

test('community feed: empty by default, city-level only, 24 h expiry', async () => {
  let clock = Date.now();
  const srv = await serve({}, stubFetch(safeData), { now: () => clock });
  try {
    const empty = await (await fetch(`${srv.base}/api/community/checkins?city=Delhi`)).json();
    assert.deepEqual(empty.items, [], 'no seeded reports');
    assert.equal(empty.verified, false);
    assert.equal(empty.kind, 'resident-reported');

    const created = await post(srv.base, '/api/community/checkins', { city: 'New Delhi', condition: 'smoke', consent: true });
    assert.equal(created.status, 200);
    const { checkin } = await created.json();
    assert.deepEqual(Object.keys(checkin).sort(), ['city', 'condition', 'createdAt', 'expiresAt', 'id']);

    const feed = await (await fetch(`${srv.base}/api/community/checkins?city=new%20delhi`)).json();
    assert.equal(feed.items.length, 1, 'city match is case-insensitive');
    assert.equal(feed.counts.smoke, 1);
    assert.equal((await (await fetch(`${srv.base}/api/community/checkins?city=Mumbai`)).json()).items.length, 0);

    clock += 24 * 3600_000 + 1;
    assert.equal((await (await fetch(`${srv.base}/api/community/checkins?city=New%20Delhi`)).json()).items.length, 0, 'expired after 24 h');
  } finally {
    srv.server.close();
  }
});

test('community feed rejects coordinates, free text, health details and missing consent', async () => {
  const srv = await serve({ CHECKIN_RATE_PER_10MIN: '50' }, stubFetch(safeData));
  try {
    const bad = [
      { city: '28.61, 77.20', condition: 'haze', consent: true },
      { city: 'Delhi', condition: 'haze' },
      { city: 'Delhi', condition: 'haze', consent: true, note: 'my son has asthma' },
      { city: 'Delhi', condition: 'asthma attack', consent: true },
      { city: 'Delhi', condition: 'haze', consent: true, lat: 28.6, lon: 77.2 },
      { city: '<script>', condition: 'haze', consent: true },
    ];
    for (const body of bad) assert.equal((await post(srv.base, '/api/community/checkins', body)).status, 400, JSON.stringify(body));
  } finally {
    srv.server.close();
  }
});

test('community feed rate-limits posts per client and hides items after distinct reports', async () => {
  const srv = await serve({ TRUST_PROXY: '1', CHECKIN_RATE_PER_10MIN: '2' }, stubFetch(safeData));
  const from = (ip, path, body) => fetch(srv.base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) });
  try {
    const body = { city: 'Lucknow', condition: 'haze', consent: true };
    assert.equal((await from('1.1.1.1', '/api/community/checkins', body)).status, 200);
    const second = await (await from('1.1.1.1', '/api/community/checkins', body)).json();
    assert.equal((await from('1.1.1.1', '/api/community/checkins', body)).status, 429);

    const id = second.checkin.id;
    for (const ip of ['2.2.2.2', '2.2.2.2', '3.3.3.3']) assert.equal((await from(ip, '/api/community/report', { id })).status, 200);
    assert.equal((await (await fetch(`${srv.base}/api/community/checkins?city=Lucknow`)).json()).items.length, 2, 'duplicate reports from one client do not count');
    const hidden = await (await from('4.4.4.4', '/api/community/report', { id })).json();
    assert.equal(hidden.hidden, true);
    assert.equal((await (await fetch(`${srv.base}/api/community/checkins?city=Lucknow`)).json()).items.length, 1);
    assert.equal((await from('5.5.5.5', '/api/community/report', { id: 'nope' })).status, 400);
  } finally {
    srv.server.close();
  }
});

test('COMMUNITY_FEED=off disables the endpoints', async () => {
  const srv = await serve({ COMMUNITY_FEED: 'off' }, stubFetch(safeData));
  try {
    assert.equal((await fetch(`${srv.base}/api/community/checkins?city=Delhi`)).status, 404);
    assert.equal((await (await fetch(`${srv.base}/api/health`)).json()).community, false);
  } finally {
    srv.server.close();
  }
});

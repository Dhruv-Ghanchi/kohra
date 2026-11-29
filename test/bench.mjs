// Repeatable load benchmark for Kohra's own overhead: cold vs warm /api/conditions, in-flight
// coalescing, concurrent AI requests and memory. Upstreams (Open-Meteo, Gemini) are stubbed with a
// fixed artificial latency so runs are comparable and never spend quota or hit public APIs.
//
//   npm run bench                 # print results
//   npm run bench -- --check      # also fail (exit 1) when a budget in docs/PERFORMANCE.md is exceeded
//   BENCH_UPSTREAM_MS=150 BENCH_AI_MS=400 npm run bench
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { createApp } from '../server/app.js';
import { stubFetch, upstream } from './helpers.js';

const UPSTREAM_MS = Number(process.env.BENCH_UPSTREAM_MS) || 150;
const AI_MS = Number(process.env.BENCH_AI_MS) || 400;
const CHECK = process.argv.includes('--check');

// Budgets (ms / MB). Set from measured runs with ~2-3x headroom for CI noise; see docs/PERFORMANCE.md.
export const BUDGETS = {
  coldP95: UPSTREAM_MS + 150,
  warmP95: 60,
  coalescedUpstreamCalls: 2, // aq + wx for one cold key, however many concurrent callers
  aiP95: AI_MS + 300,
  rssGrowthMb: 80,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const start = Date.now() - 30 * 3600e3;
const data = upstream({ start: start - (start % 3600e3), offsetSec: 0, hours: 96, pm: () => 8 });
const stub = stubFetch(data, () => ({ candidates: [{ content: { parts: [{ text: 'Air looks fine for a short walk this afternoon.' }] } }] }));
const counts = { air: 0, ai: 0 };
const fetchImpl = async (url, opts) => {
  const u = String(url);
  if (u.includes('generativelanguage')) { counts.ai += 1; await sleep(AI_MS); }
  else if (u.includes('open-meteo')) { counts.air += 1; await sleep(UPSTREAM_MS); }
  return stub(url, opts);
};

const env = { GEMINI_API_KEY: 'bench', TRUST_PROXY: '1', AI_RATE_PER_MIN: '100000' };
const srv = createServer(createApp({ env, fetchImpl }));
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

let ipSeq = 0;
const nextIp = () => { ipSeq += 1; return `10.${(ipSeq >> 16) & 255}.${(ipSeq >> 8) & 255}.${ipSeq & 255}`; };

async function timed(path, init = {}) {
  const t0 = performance.now();
  const res = await fetch(base + path, { ...init, headers: { ...init.headers, 'x-forwarded-for': nextIp() } });
  await res.arrayBuffer();
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return performance.now() - t0;
}

async function pool(n, concurrency, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (i < n) { const k = i++; out[k] = await fn(k); }
  }));
  return out;
}

const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
const summary = (xs) => ({ n: xs.length, p50: +pct(xs, 50).toFixed(1), p95: +pct(xs, 95).toFixed(1), max: +Math.max(...xs).toFixed(1) });
const cond = (lat, lon = 77.2) => `/api/conditions?lat=${lat.toFixed(2)}&lon=${lon}&name=Bench`;

try {
  global.gc?.();
  const rss0 = process.memoryUsage().rss;

  // Warm-up (JIT, module init) — not measured.
  await timed(cond(1));

  // 1. Cold: every request is a new cache key, so each one waits on the (stubbed) upstream.
  const cold = await pool(30, 1, (k) => timed(cond(20 + k * 0.5)));

  // 2. Warm: one key, many concurrent callers, served from cache.
  await timed(cond(50));
  const t0 = performance.now();
  const warm = await pool(400, 20, () => timed(cond(50)));
  const warmRps = Math.round(400 / ((performance.now() - t0) / 1000));

  // 3. Coalescing: 50 simultaneous cold requests for one new key.
  const before = counts.air;
  await Promise.all(Array.from({ length: 50 }, () => timed(cond(60))));
  const coalescedUpstreamCalls = counts.air - before;

  // 4. Concurrent AI: 40 /api/ask at concurrency 10 (non-outdoor question, so it reaches the model).
  const body = JSON.stringify({ lat: 50, lon: 77.2, question: 'What should I cook for dinner tonight?' });
  const ai = await pool(40, 10, () => timed('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body }));

  global.gc?.();
  const rssGrowthMb = +((process.memoryUsage().rss - rss0) / 1048576).toFixed(1);

  const result = {
    node: process.version,
    stubLatencyMs: { upstream: UPSTREAM_MS, ai: AI_MS },
    cold: summary(cold),
    warm: { ...summary(warm), rps: warmRps },
    coalescing: { concurrent: 50, upstreamCalls: coalescedUpstreamCalls },
    ai: { ...summary(ai), modelCalls: counts.ai },
    memory: { rssGrowthMb, heapUsedMb: +(process.memoryUsage().heapUsed / 1048576).toFixed(1) },
  };
  console.log(JSON.stringify(result, null, 2));

  const failures = [];
  if (result.cold.p95 > BUDGETS.coldP95) failures.push(`cold p95 ${result.cold.p95} > ${BUDGETS.coldP95}`);
  if (result.warm.p95 > BUDGETS.warmP95) failures.push(`warm p95 ${result.warm.p95} > ${BUDGETS.warmP95}`);
  if (coalescedUpstreamCalls > BUDGETS.coalescedUpstreamCalls) failures.push(`coalescing made ${coalescedUpstreamCalls} upstream calls > ${BUDGETS.coalescedUpstreamCalls}`);
  if (result.ai.p95 > BUDGETS.aiP95) failures.push(`AI p95 ${result.ai.p95} > ${BUDGETS.aiP95}`);
  if (rssGrowthMb > BUDGETS.rssGrowthMb) failures.push(`RSS grew ${rssGrowthMb} MB > ${BUDGETS.rssGrowthMb}`);
  if (failures.length) {
    console.error(`BUDGET ${CHECK ? 'FAIL' : 'WARN'}:\n  ${failures.join('\n  ')}`);
    if (CHECK) process.exitCode = 1;
  } else {
    console.log('All budgets met.');
  }
} finally {
  srv.close();
  srv.closeAllConnections?.();
}

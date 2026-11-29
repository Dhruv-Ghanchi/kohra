# Performance benchmark

`npm run bench` starts the real Kohra server in-process and drives it over HTTP. Open-Meteo and
Gemini are **stubbed with fixed latency** (default 150 ms upstream, 400 ms model) so the numbers
isolate Kohra's own overhead: routing, validation, analysis, caching, coalescing, JSON/gzip, and
provider orchestration. It never calls public APIs or spends AI quota.

`npm run bench:check` fails when a budget is exceeded. CI runs it on every push (`bench` job).

## What is measured

| Scenario | Method |
|---|---|
| Cold `/api/conditions` | 30 sequential requests, each a new cache key, so each waits on the stubbed upstream |
| Warm `/api/conditions` | 400 requests at concurrency 20 on one cached key; p50/p95 and requests/s |
| Cache coalescing | 50 simultaneous cold requests for one new key; counts upstream calls |
| Concurrent AI | 40 `/api/ask` requests at concurrency 10 (question routed to the model, not the rules path) |
| Memory | RSS growth across the whole run (with `--expose-gc`), final heap |

Requests rotate `X-Forwarded-For` with `TRUST_PROXY=1` so the per-IP limiter does not distort results.

## Measured results

Node v24.19.0, Windows 11 laptop, 2026-11-29, three consecutive runs, default stub latency:

| Metric | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| Cold p50 / p95 (ms) | 171.5 / 178.8 | 167.6 / 179.2 | 162.7 / 178.5 |
| Warm p50 / p95 (ms) | 16.2 / 28.8 | 10.2 / 15.9 | 9.9 / 16.2 |
| Warm throughput (req/s, c=20) | 1168 | 1831 | 1890 |
| Upstream calls for 50 concurrent cold callers | 2 | 2 | 2 |
| AI p50 / p95 (ms) | 416 / 440.8 | 408 / 420.8 | 423.3 / 441.6 |
| RSS growth (MB) | 31.3 | 31.3 | 32.1 |

Interpretation:

* **Cold:** Kohra adds about 15–30 ms on top of the 150 ms upstream.
* **Coalescing works:** 50 simultaneous requests for one place cause exactly one air-quality fetch
  and one weather fetch.
* **AI:** Kohra adds about 10–40 ms around a 400 ms model call. Real Gemini/Groq latency dominates
  in production.

These numbers come from stubs on one machine. They do not measure production network latency,
Cloud Run cold starts or provider latency.

## Budgets

Set from the runs above with headroom for slower CI runners (defined in `test/bench.mjs`):

| Budget | Value | Measured worst |
|---|---|---|
| Cold p95 | upstream + 150 ms (300 ms by default) | 179.2 ms |
| Warm p95 | 60 ms | 28.8 ms |
| Upstream calls when coalescing | ≤ 2 | 2 |
| AI p95 | model + 300 ms (700 ms by default) | 441.6 ms |
| RSS growth | ≤ 80 MB | 32.1 MB |

If CI runners prove noisier, raise a budget only after recording the new measured values here.

## Not covered

* Production p95 with real upstreams. Measure it on the deployed service, for example with
  `npx autocannon -c 10 -d 30 "https://<host>/api/conditions?lat=28.61&lon=77.21&name=Delhi"`,
  and record the result here with the date and region.
* Cloud Run cold-start time (container start through first response).

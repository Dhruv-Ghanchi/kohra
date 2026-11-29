# Kohra: plan your day around the smog

**Live app:** https://getkohra.vercel.app (no sign-up; English and हिन्दी)

**Kohra** (कोहरा, "fog/smog") is a GenAI assistant for families and communities living through winter smog. It reads **live** air-quality and weather data for any place on Earth, then works out:

- **When to go out:** the best estimated (or least bad estimated) daylight hours in the next 24–48 h. A timing-based exposure comparison is shown only when Kohra's precaution threshold is not exceeded.
- **When to stay in:** hours when an inversion "lid" (shallow mixing layer `< 400 m` and calm wind `< 2 m/s`) traps smog at breathing height.
- **Community Pulse, resident check-ins & advisories:** nearby OpenAQ v3 ground-monitor count, observation timestamps, median & spread (when `>= 2` fresh stations exist), side-by-side comparison with regional CAMS, opt-in city-level resident observations (shared by link, or posted to an opt-in, moderated 24 h city feed hosted by Kohra), and one-click Apartment/RWA and School recess bulletins. Reports are qualitative, unverified and never used in PM2.5/AQI. When ≥ 2 fresh monitors read above the precaution limit while the regional model reads below it, the outdoor rule uses the higher monitor median (safety floor).
- **Indoor air fixes:** what closing windows, a DIY box-fan filter, your own purifier, or skipping incense, mosquito coils or a coal heater actually does to the PM2.5 in your room.
- **Low-emission swaps:** monthly kg CO₂ and g PM2.5 kept out of your city's air by changing how you commute, plus a separate personal inhaled-dose change per trip.
- **Personal plan and Q&A (English & हिन्दी):** written by Gemini or Groq with claim-bound structured output and numeric grounding against live facts.

Environmental readings come from live APIs; modelled estimates are calculated from disclosed formulas and assumptions. Resident check-ins are user-submitted qualitative observations, not measurements. There is no mock or sample environmental data in the app.

---

## Chosen vertical

**Environment and community health: winter smog and urban air pollution.** The persona is a household and neighbourhood community (parents, kids, grandparents, people with asthma, RWAs, and schools) in a smog-prone city such as Delhi, Lahore, Mumbai, Kolkata, Beijing or Kraków making daily decisions around outdoor timing, indoor air, commuting, and local alerts.

## The problems we target

| Problem raised by the brief | Why it happens | What Kohra does |
|---|---|---|
| Smog peaks at specific hours, but people only see "AQI today" | Winter nights form temperature inversions; a shallow boundary layer and low wind trap pollution near the ground | Uses hourly PM2.5 plus **boundary-layer height and wind** to estimate daylight windows and flag inversion hours |
| People don't feel raw numbers | "US AQI 240" means little to most families | Converts trailing 24-h PM2.5 into **cigarette-equivalents** and multiples of the **WHO 24-h guideline (15 µg/m³)** |
| Indoor air is assumed to be safe | Outdoor PM leaks in; indoor burning adds more | A **mass-balance room model** separates outdoor leakage from indoor smoke across 4 room setups |
| Families lack local community context | Regional forecasts smooth over hotspots, and neighbours need a low-friction way to share observations | **Community Pulse** compares fresh OpenAQ stations with CAMS; opt-in city-level check-ins can be shared and imported by link, alongside **RWA / School bulletins** and a clearly illustrative commute scenario |
| Generic advice ignores who is at home | Children, older adults, and people with lung/heart disease are more vulnerable | Profile-aware rules and **claim-bound AI plans** tailored to household vulnerability, heating, and commute |

## Approach and logic

The brief is about people under winter smog making daily decisions with too little usable information. Kohra's approach is to turn live air data into **specific, safe actions for one household and its community**, and to be explicit about how sure it is of each number.

1. **Hours, not a daily average.** Smog peaks at particular hours, so the unit of advice is the hour.
   - Kohra merges hourly PM2.5 with boundary-layer height and wind.
   - It flags inversion "lid" hours (mixing layer < 400 m and wind < 2 m/s).
   - It slides a window across daylight hours to find the best and the worst stretch to be outside.
2. **Numbers people can feel.** Trailing 24-hour PM2.5 is translated into multiples of the WHO 24-hour guideline (15 µg/m³) and cigarette-equivalents, instead of a bare AQI number.
3. **Indoors is not automatically safe.** A mass-balance room model separates outdoor air leaking in from indoor sources (incense, mosquito coils, coal heaters). It shows what closing windows, a DIY box-fan filter or a purifier actually changes.
4. **Advice depends on who is at home.** Children, older adults and people with asthma or heart disease get a stricter outdoor threshold. Commute choices are compared on CO₂, PM2.5 emitted and personal inhaled dose.
5. **Community context, clearly labelled.**
   - Nearby OpenAQ ground monitors are compared with the regional CAMS model.
   - When at least two fresh monitors read above the precaution limit and the model does not, the higher monitor reading is used (a safety floor).
   - Resident check-ins and RWA/school bulletins add local context, but they are marked "not verified" and never enter any PM2.5 value.
6. **Calculations first, GenAI second.**
   - Every number comes from deterministic, tested formulas in `public/js/engine.js`, shared by browser and server.
   - Gemini or Groq only phrase the plan and answer questions. Each step must cite a computed fact (`factId`), and every number in it must match that fact; otherwise the answer is retried once, then replaced by the rule-based plan or withheld.
   - When the household's outdoor rule says the air is unhealthy, outdoor-safety answers come from fixed rules, not from the model.
7. **Honest about certainty.** Each figure is labelled as measured (live sensors), estimated (CAMS model or disclosed formula) or resident-reported. Data freshness and station coverage are shown, never hidden.
8. **Usable by the people affected.**
   - Full English and हिन्दी interface, including place search typed in Devanagari, plus voice questions.
   - WCAG 2.2 AA keyboard and screen-reader support.
   - No sign-up.
   - Graceful degradation: optional data has short deadlines, and AI providers fail over to each other and then to rules.

## How it works

```
Browser (vanilla ES modules, no build step)    Node 22+ server (lean npm dependencies + gzip)
───────────────────────────────────────────    ─────────────────────────────────────────────
search / geolocation ──► /api/geocode  ──────► Open-Meteo Geocoding
                         /api/conditions ────► Open-Meteo AQ (CAMS) + Weather + OpenAQ v3
engine.js (shared)   ◄── 72h–96h hourly data   │ merged on timestamps, 10-min cache, coalesced
 ├ hero, freshness, 24/48h chart, table        │
 ├ Community Pulse, RWA/School card, .ics      ▼
 └ indoor model, commute, rule plan  /api/plan ─► engine.analyze() ─► FACTS.claims ─► Gemini/Groq JSON
chat + voice mic ───────────────────► /api/ask  ─► engine.analyze() ─► FACTS.claims ─► Gemini/Groq text
```

1. **Data layer** (`server/data.js`) fetches hourly PM2.5, PM10, NO₂ and US AQI from Copernicus CAMS via Open-Meteo, plus temperature, wind, boundary-layer height, humidity, sunrise and sunset (`past_days=1&forecast_days=3` for a full 48 h forward window). Zod validates required upstream fields and aligned hourly arrays before normalization. Optional OpenAQ v3 ground stations (`OPENAQ_API_KEY`) are fetched up to 6 active monitors within 15 km, with a cancellable 2.5-second deadline so slow optional data cannot hold up the core forecast. Responses are cached per ~1 km grid cell for 10 minutes with concurrent in-flight coalescing.
2. **Decision engine** (`public/js/engine.js`) is pure ES module logic shared by browser and server:
   - `windows()` slides across daylight hours to find the best estimated and worst estimated stretch.
   - `lidRanges()` flags hours with boundary layer `< 400 m` and wind `< 2 m/s`.
   - `indoorPM()` computes steady-state room PM2.5: `C_in = (P·a·C_out + S/V) / (a + k + CADR/V)`.
   - `commuteSwap()` compares 7 modes on CO₂, PM2.5 emitted, time, and inhaled dose.
   - `communityPulse()` computes active station count, median & spread (only when `>= 2` fresh stations exist), CAMS delta, and explicit `live`/`partial`/`stale_only`/`no_stations`/`not_configured`/`error` states.
   - `communityAdvisory()` generates RWA/School bulletins and scaled multi-household commute pledges.
   - `community.js` encodes a resident's qualitative observation in the URL fragment (not sent in the HTTP request), asks the recipient to import it, and stores accepted reports only in that browser. Reports contain a coarse city label, category and time; they expire after 24 hours and are not aggregated by Kohra's server.
3. **GenAI & claim-bound grounding** (`server/gemini.js`):
   - Sends compact `FACTS` JSON (including `claims` keyed by `factId`) and validated `PROFILE`.
   - `/api/plan` enforces Zod schema + **strict claim-level grounding**: `summary` is validated against `FACTS.claims.summary`, every step must reference a valid `factId` in `FACTS.claims`, and its numbers/durations must match that specific claim or `PROFILE`.
   - When the household precaution rule marks today's or tomorrow's outdoor forecast unhealthy, the plan is rules-based and outdoor-safety questions receive fixed rules-based guidance instead of free-form model text. Otherwise Q&A checks numbers, elapsed durations, percentages, cross-metric units, and common contradictory outdoor advice. Failures trigger one retry at temperature `0`; plans fall back to rules and Q&A withholds an answer that still fails validation.
   - **Safety limit:** text-pattern checks cannot prove semantic safety or medical correctness. They are a secondary guard, not a medical review or guarantee; follow official local alerts and clinician advice.
   - **Provider resilience:** Gemini and Groq are interchangeable. Either key can run the AI features alone. If both are configured, Kohra tries the preferred provider first and switches to the other **only on typed transient or configuration failures**: network, timeout, 429, 5xx, empty or unreadable output, 401/403, or an unknown model. An invalid or expired key reported as a 400 (Google AI Studio's `API_KEY_INVALID`; Groq 400s are checked against the same invalid-key messages) counts as an auth error and does switch. It never switches on any other 400, a safety refusal, a grounding failure or malformed plan output. A per-provider circuit breaker skips a provider after 3 consecutive transient failures (30 s) or an auth/config error (5 min). Health probes also try the alternate provider and report which one answered. Gemini can additionally try configured model variants before provider failover. Set `AI_FAILOVER=off` to disable cross-provider fallback. See [docs/DEPLOY_SECURITY.md](docs/DEPLOY_SECURITY.md).
4. **AI privacy notice:** Requesting an AI plan or Q&A answer sends the selected place label, validated household profile, derived air-quality facts, and (for Q&A) your typed or voice-transcribed question to the configured provider. Raw coordinates are used by Kohra's server to fetch local conditions and are not included in the compact AI facts payload. **If both keys are configured, a request that fails over sends the same question, profile flags and facts to the second provider**, so two third-party processors may see it. Set `AI_FAILOVER=off` (or configure one key) to prevent this. There are no accounts or Kohra cookies. Browser voice input uses your browser's speech recognition service.
5. **Community check-in privacy:** sharing requires an explicit checkbox. The link includes only the selected city label, qualitative category, and observation time; it contains no account, name, or coordinates. Recipients choose whether to save it locally. Link check-ins are never sent to Kohra's server; only posts to the opt-in city feed (below) are.
6. **Shared city feed (opt-in):** residents can also post a check-in to a city-level feed that other visitors of that city can see.
   - Each post needs a fresh consent tick, and the server receives only `{city, condition, consent}`.
   - Coordinates, free text and health details are not accepted, and city names containing digits are rejected.
   - Items expire after 24 hours and are hidden after reports from 3 distinct clients.
   - Rate limits: 3 posts per 10 minutes and 10 reports per hour per client.
   - Items are labelled "resident-reported · not verified" and are never mixed into sensor values, plans or AI facts.
   - A new deployment starts empty; there are no seeded reports.
   - The feed and AI/check-in rate limits use Upstash Redis when `KV_REST_API_URL`/`KV_REST_API_TOKEN` are set (shared across serverless instances); otherwise they are held in memory per instance. Set `COMMUNITY_FEED=off` to disable it. Pilot plan: [docs/COMMUNITY_PILOT.md](docs/COMMUNITY_PILOT.md).

## Tech stack

- **Server:** Node.js 22+ (`node:http`, `node:zlib` gzip compression, `node:test`), `@google/genai`, `zod`, `satori` + lazy-loaded `@resvg/resvg-js` (for `/api/og.png` social preview cards, degrading to HTTP 503 if native binaries are absent).
- **Frontend:** Vanilla ES modules + CSS (no bundler/framework), `@fontsource` self-hosted `.woff2` fonts (`Bricolage Grotesque` & `Atkinson Hyperlegible`), lazy-loaded `maplibre-gl` with OpenFreeMap vector tiles, English + हिन्दी UI/AI toggle, optional browser `SpeechRecognition` voice input, and `.ics` calendar export.
- **Verification:** `node:test` offline suite, `playwright` + `@axe-core/playwright` WCAG 2.0/2.1/2.2 A/AA checks (`npm run test:e2e`), and live provider smoke tests (`npm run test:live-ai`).

## Run it

Requirements: Node.js **22.9 or newer**.

```bash
git clone <your-repo-url> kohra && cd kohra
cp .env.example .env          # set GEMINI_API_KEY and/or GROQ_API_KEY (and optional OPENAQ_API_KEY)
npm ci
npm start                     # http://localhost:8080
```

Commands:

```bash
npm run dev          # restart on file changes, loads .env
npm test             # offline unit + integration tests (stubbed upstreams)
npm run lint         # ESLint 9 (recommended rules + complexity <= 20, no exemptions)
npm run check        # syntax check + offline tests
npm run test:e2e     # responsive browser flow + WCAG 2.0/2.1/2.2 Axe checks
npm run test:live-ai # live AI + Open-Meteo smoke tests (uses provider quota)
npm run bench        # load benchmark with stubbed upstreams (cold/warm, coalescing, AI, memory)
npm run bench:check  # same, exits non-zero if a budget in docs/PERFORMANCE.md is exceeded
npm run validate:estimates  # compare CAMS PM2.5 with OpenAQ monitors (needs OPENAQ_API_KEY)
```

CI (`.github/workflows/ci.yml`) runs on Node 22 and 24: lint, syntax, unit, E2E with Axe, `npm audit`,
the benchmark budgets and a Trivy image scan. `live-ai.yml` runs live provider smoke tests weekly or on demand when
repository secrets are set. More detail:

- [docs/PERFORMANCE.md](docs/PERFORMANCE.md): benchmark results;
- [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md): automated and manual accessibility checks;
- [docs/DEPLOY_SECURITY.md](docs/DEPLOY_SECURITY.md): Cloud Armor and image security.

### Testing and code quality

- **133 offline `node:test` tests** with every upstream stubbed, so they run without keys or network:
  - the decision engine and the Community Pulse claims;
  - grounding: invented numbers are rejected;
  - rule-based safety answers in English and Hindi;
  - provider failover and the circuit breaker;
  - the Gemini SDK path;
  - the Upstash store;
  - community check-ins (consent, expiry, report hiding);
  - OpenAQ station coverage (`live`, `partial`, `stale_only`, `no_stations`, `error`), nearest-first selection and upstream schema guards;
  - vendor and font routes.
- **Coverage** (`node --test --experimental-test-coverage test/*.test.js`): about 98% of lines and 85% of branches.
- **Browser suites** (Playwright):
  - the full flow at 320, 375, 768 and 1366 px, with Axe WCAG 2.0, 2.1 and 2.2 checks;
  - keyboard use of the hour chart (arrow keys, Home/End, Enter/Space, `aria-pressed`);
  - network-error, AI-unavailable, zoom and text-spacing states.
- **Lint:** ESLint 9 with `complexity: 20`, enforced without per-function exemptions. `.editorconfig` keeps formatting consistent.

### Provider rate-limit & model notes
- **Gemini AI Studio Free Tier:** Flash models typically enforce ~15 RPM / ~1M TPM / ~1,500 RPD per Google Cloud project (`gemini-3-flash-preview`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-3.5-flash`). Legacy `gemini-2.5-flash` is unavailable to new projects (`404`). Set `GEMINI_BACKEND=vertex` only for Vertex AI Express Mode keys.
- **Groq Free Tier (`openai/gpt-oss-120b`):** Enforces **30 RPM / 8,000 TPM / 1,000 RPD / 200,000 TPD** at the organization level. Kohra keeps `FACTS` compact and caps output tokens (`1200` plan / `350` ask) to stay comfortably within the 8,000 TPM budget.
- **Provider selection:** Either `GEMINI_API_KEY` or `GROQ_API_KEY` is sufficient. `AI_PROVIDER` optionally sets the preferred provider; without it Kohra chooses Gemini when its key is present, otherwise Groq when only its key is present. If both keys exist, a failed request or health probe can fail over to the alternate provider.
- **Verify live health:** `GET /api/health?probe=1` makes a real provider probe, tries the alternate if needed, and reports the provider that answered in `aiProvider` and `aiStatus.lastCall` (`"ok"` when ready).
- **Rate-limit deployment note:** The in-process limiter bounds memory and does not clear active client counters under identity churn, but it is per process and cannot enforce one shared quota across multiple Cloud Run instances. Use Cloud Armor or an API gateway for deployment-wide abuse limits; do not treat the local limiter as a global quota.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `AI_PROVIDER` | no | auto | Preferred provider: `gemini` or `groq`; either configured provider can run alone |
| `GEMINI_API_KEY` | one of the two | – | Gemini key (server-only); can be primary or fallback |
| `GEMINI_MODEL` | no | `gemini-3.5-flash` | Preferred Gemini model; falls back on `404`/`429`/`503` |
| `GEMINI_BACKEND` | no | `studio` | `studio` or `vertex` |
| `GROQ_API_KEY` | one of the two | – | Groq key (server-only); can be primary or fallback |
| `GROQ_MODEL` | no | `openai/gpt-oss-120b` | Groq model ID |
| `OPENAQ_API_KEY` | no | – | Optional OpenAQ v3 key for Community Pulse ground monitors |
| `PORT` | no | `8080` | HTTP port |
| `AI_RATE_PER_MIN` | no | `8` | AI calls allowed per client IP per minute |
| `TRUST_PROXY` | no | `0` | Trusted reverse proxies in front of the app (Cloud Run direct: `1`; behind the external load balancer / Cloud Armor: `2`) |
| `AI_FAILOVER` | no | `on` | `off` stops cross-provider fallback, so only the preferred provider receives data |
| `COMMUNITY_FEED` | no | `on` | `off` disables the shared city feed API (404) and hides its UI |
| `CHECKIN_RATE_PER_10MIN` | no | `3` | City-feed posts allowed per client IP per 10 minutes |

### Docker / Google Cloud Run

```bash
docker build -t kohra . && docker run --env-file .env -p 8080:8080 kohra
```

For deployment-wide abuse limits, put the service behind an external load balancer with Cloud
Armor: run `deploy/cloud-armor.sh` (it is a dry run unless `APPLY=1`). It also restricts Cloud Run
ingress and sets `TRUST_PROXY=2`.

## Demo script (2 minutes, focused flow)

1. **Live reading:** Open the app and press **Use my location** or click **Delhi**. Point out the live haze, cigarette comparison, **US AQI** badge, and Open-Meteo/CAMS resolution & cadence line.
2. **Timing and community:** Show the estimated daylight window and inversion lid, compare fresh OpenAQ monitors with CAMS, then post a consented check-in to the city feed. Open the same city in a second browser, show the "not verified" label and the Report button, and point out that sensor values are unchanged.
3. **Household plan and safety:** Set household context and request a plan. If the precaution rule is active, show the rules-based plan; otherwise show claim-linked AI steps. Ask whether a family member should exercise outdoors and point out that this guidance is not medical advice.
4. **Explain an estimate:** Open the indoor or commute method disclosure and show the assumptions behind the displayed impact. Do not describe model outputs or resident observations as live sensor measurements.

## Assumptions and limitations

- **Time-matched benchmarks vs hourly estimates:** WHO's **15 µg/m³** guideline and US EPA's 2024 PM2.5 AQI breakpoints (**35.4 µg/m³** = Moderate upper bound, USG starts at **35.5**; **55.4 µg/m³** = USG upper bound, Unhealthy starts at **55.5**) are **24-hour** concentration standards. Kohra compares the trailing 24-h mean (`pm24`) against WHO 15 µg/m³ and uses 35.4 / 55.4 µg/m³ alongside hourly US AQI only as precautionary reference levels for 1–3 h forecast window estimates—never claiming a short forecast slot is safe or equivalent to a 24-hour mean. US AQI is explicitly labelled **US AQI** (distinct from India's CPCB National AQI).
- **Unhealthy outdoor conditions:** When today's or tomorrow's forecast activates the household precaution rule, `/api/plan` returns the complete rules-based plan without calling a text generator. Outdoor-safety questions in `/api/ask` and `/api/ask/stream` use a fixed rules-based answer. Other free-form Q&A still relies on heuristic text checks and is not guaranteed safe or medically correct.
- **Model cadence & resolution vs ground sensors:** Open-Meteo delivers hourly API series, while the underlying global Copernicus CAMS model runs at **~0.4° (~40–45 km) and 3-hourly native resolution** (CAMS Europe is ~10 km hourly). OpenAQ `/latest` endpoints can lag or return readings out of chronological order, so Kohra filters stations >24 h old, reports `coverage` (`live`, `partial`, `stale_only`, `no_stations`), and displays each monitor's observation timestamp.
- **Cigarette equivalence:** Berkeley Earth's rule of thumb (22 µg/m³ PM2.5 over 24 h ≈ 1 cigarette). Illustrative communication only.
- **Indoor & transport factors:** Indoor model uses penetration `0.8`, deposition `0.2 /h`, `0.7 ACH` shut / `4 ACH` open, DIY `250 m³/h` CADR, and literature order-of-magnitude source rates. South Asian transport factors (`AF, BD, BT, IN, LK, MV, NP, PK`) are rounded Indian-city estimates; disabled elsewhere.
- **Commute totals:** per-passenger-kilometre mode factors are rounded estimates; monthly emissions assume 22 workdays and two one-way trips per day. They are not measurements for an individual route. Personal inhaled-dose changes are separate per-trip estimates.
- **Resident check-ins:** reports are subjective and unverified, may be inaccurate or deliberately misleading, and are not used to calculate PM2.5/AQI or alter the forecast. Each browser's local list is user-controlled and can be cleared; a shared link can be copied by anyone who receives it until it expires.
- **Not medical advice.** AI prompts ask the model to defer symptoms to a doctor; rules-based safety guidance is also precautionary, not a medical review.

## Project structure

```
server.js              entry point (HTTP server + graceful shutdown)
server/app.js          HTTP routing, SSE & OG endpoints, community routes
server/http.js         gzip, security headers, JSON body/response helpers
server/providers.js    AI provider orchestration: typed failover + per-provider circuit breaker
server/errors.js       typed ProviderError (transient / auth / config / safety / bad-request)
server/gemini.js       Gemini & Groq clients, model variants
server/grounding.js    claim-bound grounding and output checks
server/types.js        JSDoc typedefs + zod runtime schemas for AI output
server/community.js    opt-in city feed (server/redis.js: shared Upstash store): 24 h expiry, reports, consent
server/data.js         validated Open-Meteo + OpenAQ v3 client, bounded optional lookup, coalesced cache
server/safety.js       rules-only routing and deterministic outdoor-safety responses
server/og.js           Satori + lazy @resvg/resvg-js Open Graph PNG card renderer
server/validate.js     input validation and cleaning
server/ratelimit.js    bounded process-local fixed-window IP limiter
public/index.html      semantic markup (WCAG 2.2 AA)
public/css/style.css   design tokens, responsive layout, print & reduced-motion styles
public/js/app.js       app coordinator: search, rendering, language
public/js/core.js      shared state, DOM helpers, fetch wrapper, storage
public/js/assistant.js Q&A (SSE), AI health, voice input
public/js/plans.js     household plan, rule plan, indoor & travel views
public/js/city-feed.js shared city feed UI (consent, report, focus handling)
public/js/engine.js    pure decision engine, Community Pulse & claim builder (browser + server)
public/js/chart.js     24h/48h SVG chart (roving tabindex) + hourly data table
public/js/share.js     share card, OG PNG download, .ics calendar export
public/js/community.js consent-based check-in encoding, import validation & local storage
public/js/community-ui.js community check-in rendering, sharing and import controls
public/js/i18n.js      reviewed English & Hindi (हिन्दी) strings
public/js/map.js       lazy-loaded MapLibre GL + OpenFreeMap + OpenAQ pins
public/js/haze.js      live PM2.5/wind/BLH hero canvas animation
test/                  node:test suites (incl. failover), Playwright + Axe e2e and state suites,
                       live AI smoke test, bench.mjs, validate-estimates.mjs
deploy/cloud-armor.sh  external LB + Cloud Armor rate-based rules (dry run by default)
docs/                  performance, accessibility, deploy security, community pilot
.github/               CI (Node 22/24, bench, Trivy), live AI workflow, Dependabot
```

Data © Open-Meteo (CC BY 4.0), contains modified Copernicus Atmosphere Monitoring Service information; ground stations via OpenAQ v3.

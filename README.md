# Kohra: plan your day around the smog

**Kohra** (कोहरा, "fog/smog") is a GenAI assistant for families living through winter smog. It reads **live** air-quality and weather data for any place on Earth, then works out:

- **When to go out:** the cleanest daylight hours in the next 24 h, and how much less smog you breathe compared with your usual time.
- **When to stay in:** hours when an inversion "lid" (shallow mixing layer and calm wind) traps smog at breathing height.
- **Indoor air fixes:** what closing windows, a DIY box-fan filter, your own purifier, or skipping incense, mosquito coils or a coal heater actually does to the PM2.5 in your room.
- **Low-emission swaps:** CO₂ and PM2.5 kept out of your city's air each month by changing how you commute, and how much smog *you* breathe on the way.
- **A personal plan and Q&A** written by Google Gemini, grounded only in those live numbers and your household profile (children, elderly, breathing conditions, commute, heating).

Every number on screen comes from a live API call or a formula over live data. There is no mock or sample data in the app.

---

## Chosen vertical

**Environment and community health: winter smog and urban air pollution.** The persona is a household (parents, kids, grandparents, people with asthma) in a smog-prone city such as Delhi, Lahore, Mumbai, Kolkata, Beijing or Kraków, who has to make everyday choices: when the kids play outside, whether to open windows, how to heat the home, how to commute.

## The problems we target

| Problem raised by the brief | Why it happens | What Kohra does |
|---|---|---|
| Smog is worst at specific hours, but people only see "AQI today" | Winter nights form temperature inversions; a shallow boundary layer and low wind trap pollution near the ground | Uses hourly PM2.5 plus **boundary-layer height and wind** to find clean windows and flag inversion hours |
| People don't feel the numbers | "AQI 240" means little to most families | Converts the trailing 24-h PM2.5 into **cigarette-equivalents** and multiples of the **WHO daily limit** |
| Indoor air is assumed to be safe | Outdoor PM leaks in; indoor burning adds more | A **mass-balance room model** shows PM2.5 for each setup, with the household's own sources |
| Individual choices feel pointless | Impact is invisible | Commute and heating swaps show **kg CO₂ and g PM2.5 per month**, plus change in personal exposure |
| Generic advice ignores who is at home | Children, the elderly and people with lung or heart disease are more vulnerable | Profile-aware rules (for example, N95 advice starts at a lower AQI for sensitive households) and a Gemini plan tailored to the profile |

## How it works

```
Browser (vanilla JS, ES modules)                Node 22 server (no dependencies)
───────────────────────────────                ──────────────────────────────────
search / geolocation ──► /api/geocode  ──────► Open-Meteo Geocoding
                         /api/conditions ────► Open-Meteo Air Quality (CAMS) + Forecast
engine.js (same file) ◄── hourly data          │ merged on timestamps, cached 10 min
 ├ hero, 24-h chart, table                     │
 ├ indoor model, commute swap                  ▼
 └ rule-based plan            /api/plan ─────► engine.analyze() ─► facts ─► Gemini (JSON schema)
chat ───────────────────────► /api/ask  ─────► engine.analyze() ─► facts ─► Gemini (text)
```

1. **Data layer** (`server/data.js`) fetches hourly PM2.5, PM10, NO₂ and US AQI from Copernicus CAMS through Open-Meteo, plus temperature, wind, boundary-layer height, humidity, sunrise and sunset. It includes the past 24 h (for exposure) and the next 48 h (for planning). Responses are cached per ~1 km grid cell for 10 minutes.
2. **Decision engine** (`public/js/engine.js`) is a single file of pure functions, used by both the browser and the server so the logic is identical and testable:
   - `windows()` slides a window over the next 24 daylight hours to find the cleanest and dirtiest stretch for the user's activity length.
   - `lidRanges()` flags hours with boundary layer < 400 m and wind < 2 m/s.
   - `indoorPM()` is a steady-state single-room model: `C_in = (P·a·C_out + S/V) / (a + k + CADR/V)`.
   - `commuteSwap()` compares modes on CO₂, PM2.5 emitted, time and inhaled dose.
   - `analyze()` combines all of this with the profile into prioritised actions, each with its reason.
3. **GenAI layer** (`server/gemini.js`): the server sends Gemini a compact FACTS JSON (only engine outputs) and the validated profile. The system prompt requires it to use only those numbers. `/api/plan` uses Gemini's structured output (`responseSchema`), so the UI always gets `{summary, steps[]}`. `/api/ask` answers free-form questions such as "Can my kids play outside after school?" in the same grounded way.
4. **Grounding check:** every Gemini answer is scanned for numbers. Every percentage, and any other figure above 24, must appear in FACTS (allowing rounding; names like N95, PM2.5 and MERV-13 and clock times are ignored) makes the server retry once at temperature 0, telling the model which numbers were wrong. If it still invents figures, the plan falls back to the rule engine, and a Q&A answer is withheld with a clear message. The user's question is sent JSON-encoded in its own field, so it cannot close a delimiter or pose as FACTS.
5. **Graceful degradation:** without a `GEMINI_API_KEY`, or if Gemini fails, everything except the AI wording still works from the rule engine, and the UI says why.
7. **No invented personal numbers:** commute impact appears only after the user enters a distance. An assumed purifier is labelled "assumed". Indoor and travel figures are labelled as modelled estimates right next to them, and the cigarette headline carries its caveat next to it.

## Tech stack and why

- **Node.js 22, zero npm dependencies:** native `fetch`, `node:http`, `node:test`, `--env-file`, `--watch`. Nothing to install, no supply-chain risk, and the repo is well under 1 MB.
- **Vanilla ES modules + CSS:** no build step, fast first load, and one engine file shared by client and server.
- **Google Gemini API** (default `gemini-3.6-flash`, configurable) behind a server proxy.
- **Open-Meteo** (free, no key) for live air quality, weather and geocoding.
- **Docker / Cloud Run** ready.

## Run it

Requirements: Node.js **22.9 or newer**.

```bash
git clone <your-repo-url> kohra && cd kohra
cp .env.example .env          # then paste your Gemini key into .env
npm start                     # http://localhost:8080
```

Other commands:

```bash
npm run dev      # restart on file changes, loads .env
npm test         # 35 unit + integration tests (offline, stubbed upstreams)
npm run check    # syntax check + tests
```

Use either an AI Studio key (https://aistudio.google.com/apikey, starts with `AIza`) or a Vertex AI express-mode key (starts with `AQ.`). The server picks the right endpoint from the key.

**Check that Gemini really answers:** open `http://localhost:8080/api/health?probe=1`. `aiStatus.lastCall` must be `"ok"`. `"ai": true` alone only means a key is set. `error 403` means the key was rejected by that endpoint, and `error unreachable` means a network problem.

Environment variables:

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `GEMINI_API_KEY` | for AI features | – | Gemini key, used only on the server |
| `GEMINI_MODEL` | no | tries `gemini-3.6-flash`, `gemini-3.5-flash`, `gemini-2.5-flash` | preferred model; if the key cannot use it (HTTP 404) the next one is tried |
| `GEMINI_BACKEND` | no | auto | `studio` (AI Studio keys, `AIza…`) or `vertex` (Vertex AI express keys, `AQ.…`); detected from the key |
| `PORT` | no | `8080` | HTTP port |
| `AI_RATE_PER_MIN` | no | `8` | AI calls allowed per client IP per minute |
| `TRUST_PROXY` | no | `0` | number of trusted proxies in front of the app (Cloud Run: `1`). The client IP is read that many entries from the right of `X-Forwarded-For`, because callers can forge the left side |

### Docker / Google Cloud Run

```bash
docker build -t kohra . && docker run -p 8080:8080 -e GEMINI_API_KEY=your_key kohra

gcloud run deploy kohra --source . --region asia-south1 --allow-unauthenticated \
  --set-env-vars TRUST_PROXY=1,GEMINI_API_KEY=your_key
```

(For production, put the key in Secret Manager and use `--set-secrets GEMINI_API_KEY=gemini-key:latest`.)

## Demo script (2 minutes)

1. Open the app and press **Use my location** (or search "Delhi"). The haze in the header thickens with the live PM2.5 and drifts with the live wind.
2. Read the headline: today's air as cigarettes, the AQI band, and the multiple of the WHO limit.
3. Press **Share today's air** to show the shareable summary for a family or building group.
4. **The next 24 hours:** point to the green "cleanest daylight" band and the dark inversion strip. Open "Show the hourly numbers" to see the raw data.
5. **Your plan:** tick "Children" and "Coal / angithi", set a usual outdoor time, and watch the rule plan change. Press **Write my plan** for Gemini's version.
6. **Inside your home:** tick "Mosquito coil", type a purifier CADR, and compare the bars.
7. **Getting around:** enter your distance, then pick car to metro shows monthly CO₂ and PM2.5 saved.
8. **Ask:** "Is it safe for my father to do his morning walk?"

## Quality checklist

- **Security:** API key only on the server, sent in the `x-goog-api-key` header (never in a URL); strict CSP (`script-src 'self'`, `connect-src 'self'`), `nosniff`, `frame-ancestors 'none'`, a tight Permissions-Policy; whitelisted profile fields; numeric range checks; text cleaned and length-capped; 8 KB body limit; JSON-only POSTs; per-IP rate limits (general and AI); path-traversal-safe static server; generic 502 messages so upstream errors aren't leaked; all UI text rendered with `textContent` (no `innerHTML`); the user's question is JSON-encoded and marked untrusted, and model output is checked for numbers that are not in FACTS before it reaches the user; blank or null inputs are treated as missing, never as 0; malformed URL escapes return 400.
- **Efficiency:** no dependencies or build; one round trip per place fetches both APIs in parallel; a 10-minute bounded server cache; compact FACTS payload to keep model tokens low; animation pauses off-screen and respects reduced motion.
- **Testing:** 35 `node:test` cases cover the engine maths, inversion detection, window search, indoor model, commute impact, plan building, every API route, validation (including missing coordinates and null times), rate limiting, proxy IP handling, body limits, header placement of the key, path traversal, prompt-injection encoding, the grounding retry, fallback to rules when Gemini fails, Vertex/AI Studio endpoint selection, model fallback on 404, honest health probing, unhealthy-window wording and the South Asia limit on transport factors.
- **Accessibility:** muted text meets 4.5:1 contrast, the chart keeps readable labels on phones (it scrolls sideways), skip link, semantic landmarks and headings, labelled form controls, ARIA combobox search with keyboard navigation, `aria-live` status, chart with a text caption plus a full data table, colour never the only signal (bands are always named), visible focus rings, Atkinson Hyperlegible body font, reduced-motion support, forced-colours support, responsive to 320 px.

## Assumptions and limitations

- **Data is modelled, not measured:** CAMS forecasts at ~10–40 km resolution. A street next to a busy road or a burning garbage pile can be much worse. Kohra says this in the footer.
- **Cigarette equivalence** uses Berkeley Earth's rule of thumb (22 µg/m³ PM2.5 for 24 h ≈ 1 cigarette). It is a communication device, not a medical equivalence.
- **Breathing rates** (0.4 / 0.8 / 1.6 / 3.0 m³/h) are rounded adult values from the US EPA Exposure Factors Handbook. Children breathe more per kg of body weight, so their real dose is higher.
- **Indoor model** uses penetration 0.8, deposition 0.2 /h, 0.7 air changes/h with windows shut and 4 /h with them open; the DIY filter is taken as 250 m³/h CADR. Indoor source rates (incense 10, mosquito coil 15, frying 5, coal/wood heater 60, candles 1 mg/h) are order-of-magnitude values from indoor-air studies; real values vary widely.
- **Transport factors** (per passenger-km: car 150 g CO₂ / 30 mg PM2.5, motorbike 50/20, CNG auto 60/15, bus 30/6, metro 15/1, bicycle 0/2, walking 0/0) are rounded Indian-city estimates including brake, tyre and road dust. Commute numbers are shown only for places in South Asia (lat 5–38°, lon 60–98°); elsewhere the app says so instead of guessing. In-transit exposure multipliers (car 0.8, metro 0.7, bus 1.1, two-wheeler/auto 1.3, walk/cycle 1.2) reflect typical commuter-exposure studies.
- **Outdoor advice** uses US EPA PM2.5 levels: if even the cleanest daylight window is above 55.4 µg/m³ (35.4 for households with children, older adults or breathing conditions), Kohra says to avoid outdoor exercise and names that hour only as the least bad time, never as a safe one.
- **Ventilation advice** names the cleanest forecast hour. When that hour is still unhealthy (> 55 µg/m³), the app says to air out only to clear cooking fumes and then shut the windows.
- **Inversion flag** is a heuristic (boundary layer < 400 m and wind < 2 m/s), not a full stability calculation.
- **Grounding check** catches invented numbers, not every wrong sentence; it reduces hallucination risk but cannot remove it.
- **Not medical advice.** Gemini is instructed to defer to doctors for symptoms.
- The in-memory cache and rate limiter are per instance. For multi-instance deployments, move them to Redis or Memorystore.

## Project structure

```
server.js              entry point (http server + graceful shutdown)
server/app.js          routing, security headers, static files, errors
server/data.js         Open-Meteo client, merge + cache
server/gemini.js       Gemini prompts, JSON schema, facts trimming
server/validate.js     input validation and cleaning
server/ratelimit.js    fixed-window limiter
public/index.html      single page, semantic markup
public/css/style.css   design tokens and layout
public/js/engine.js    decision engine (shared by browser and server)
public/js/app.js       UI rendering and interactions
public/js/haze.js      live-data-driven hero animation
test/                  node:test suites + offline upstream stubs
```

Data © Open-Meteo (CC BY 4.0), contains modified Copernicus Atmosphere Monitoring Service information.

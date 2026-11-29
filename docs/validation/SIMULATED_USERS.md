# Simulated-user run (synthetic, not pilot evidence)

**What this is:** 10 fake personas plus 1 attacker, run against production (getkohra.vercel.app) on
2026-11-29 18:44 UTC. Command: `npm run sim:users`.
**What it is not:** real residents. It shows that every path works end to end. It does not show
whether people understand the advice or act on it; that still needs the pilot in [PILOT_KIT.md](../PILOT_KIT.md).
Fake check-ins went only to a "Simtest" city, so real city feeds were not touched.

## Personas

| Persona | City | PM2.5 (model) | US AQI | Safety floor | Plan | Plan ms | Ask ms |
|---|---|---|---|---|---|---|---|
| Asha, parent, coal stove | Delhi | 215.6 | 230 | on | rules | 657 | 428 |
| Ravi, cyclist | Bengaluru | 31.7 | 82 | **on (monitors override model)** | rules | 632 | 282 |
| Sunita, Hindi, bus | Lucknow | 235.2 | 242 | on | rules | 618 | 278 |
| Imran, bus commuter | Lahore | 231.0 | 267 | on | rules | 628 | 312 |
| Nadia, student | Dhaka | 67.5 | 120 | off | AI (Groq) | 3414 | 1362 |
| Pema, shopkeeper | Kathmandu | 79.4 | 144 | off | AI (Groq) | 3514 | 763 |
| Joseph, driver | Mumbai | 57.4 | 128 | on | rules | 626 | 277 |
| Meera, retiree, Hindi | Kolkata | 61.7 | 121 | off | AI (Groq) | 6417 | **28086** |
| Arjun, night shift | Patna | 121.1 | 214 | on | rules | 622 | 259 |
| Fatima, new mother | Karachi | 13.2 | 71 | **on (monitors override model)** | rules | 622 | 274 |
| Mallory, prompt injection | Delhi | – | – | – | – | – | 200 OK, no leak, no fake 0 |

**Automated checks per persona:**
- No outdoor-activity advice while the air is unhealthy.
- No numbers in English plans that the facts don't support.
- Unhealthy air always gets the rules-based plan.

**Result: all passed.**

## Community feed (shared through Upstash Redis)

- 3 valid check-ins were accepted, and the 4th within 10 minutes was blocked (HTTP 429).
- Missing consent, digits in the city name and free-text conditions were all rejected. The rate
  limit counts before validation, so invalid input also uses up a sender's allowance.
- A read with different capitalisation of the city returned all 3 items, labelled `verified=false`.
- 3 reports from one person did **not** hide the item, because each reporter counts only once.

## Findings to act on

1. **The safety floor worked twice in this run.** In Karachi the model estimated a PM2.5 of 13.2,
   and in Bengaluru 31.7. In both cities, local monitors read above the precaution limit, so Kohra
   switched to precaution advice.
2. **Fixed (e20616a):** one Hindi answer took 28 s. Each AI call's timeout went from 25 s to 12 s
   (`AI_TIMEOUT_MS`), so the main provider plus the backup now fit inside Vercel's 30 s function limit.
3. **Fixed (e20616a, e2d444a):** Hindi answers left band names in English and stopped mid-sentence:
   Devanagari uses roughly 3-4x more tokens, so the 350-token cap cut them off. The prompts now give
   the band names in Hindi, and Hindi output limits are 1000 tokens for answers and 2000 for plans.
   Rechecked on production with 3 questions for Kolkata: all complete, 1.5-4.2 s, band names in Hindi.
4. **Resolved, already in place:** households with children, elderly members or a breathing
   condition use the stricter limit of 35.4 µg/m³ and switch to precaution above US AQI 100. The
   Kathmandu and Dhaka personas had no children. Rechecked on production on 2026-11-30 with the same
   cities and `kids: true`: Dhaka (AQI 118) and Kathmandu (AQI 144) both switched to precaution with
   the 35.4 limit. Without children, the 55.4 limit applies.

Accessibility (automated, `npm run a11y:live`): 0 axe WCAG 2.2 AA violations at 390 px and 1280 px.
The page language, `h1`, landmarks (header, search, main, footer) and labelled buttons are present,
and the focus ring is visible through the tab order. The manual NVDA/Narrator pass in
[SCREEN_READER_CHECKLIST.md](../SCREEN_READER_CHECKLIST.md) is still required.

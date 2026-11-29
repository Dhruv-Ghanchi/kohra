# Community feed pilot plan

The shared city feed (`/api/community/*`, `public/js/city-feed.js`) is built, tested, and has been
**tested on the live site by the project owner (2026-11-30): everything worked** (see Results). The
plan below is how to scale it to a larger resident group.

## What exists

* **Opt-in:** every post needs a fresh consent tick; consent is not remembered.
* **City-level:**
  * The payload is exactly `{ city, condition, consent }`.
  * City names may not contain digits, so coordinates, pincodes and phone numbers can't be posted.
  * There is no free-text field, so no names or health details can be posted.
* **Four fixed conditions:** clear, haze, smoke, dust.
* **24 h expiry:** items are swept on write and filtered on read.
* **Moderation:**
  * Any viewer can report an item.
  * Once 3 distinct clients report it, the item is hidden.
  * Reporters are kept only as salted hashes, and only until the item expires.
* **Rate limits:**
  * 3 posts per 10 minutes per client.
  * 10 reports per hour per client.
  * The general `/api` limit also applies.
  * Cloud Armor provides deployment-wide limits (see `DEPLOY_SECURITY.md`).
* **Kept apart from sensor data:**
  * Feed items are never used in PM2.5/AQI, plans or AI facts.
  * The feed is labelled "resident-reported · not verified".
  * The API marks every response with `kind: "resident-reported"` and `verified: false`.
* **No seeded content:** a new deployment starts with an empty feed and shows the empty state.
* **Off switch:** `COMMUNITY_FEED=off` returns 404 and hides the UI.
* **Storage:** Upstash Redis when `KV_REST_API_URL`/`KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_*`) are set,
  as on getkohra.vercel.app: feed, reports and AI/check-in rate limits are shared across instances, and
  items expire in Redis after 24 h. Without those variables it falls back to in-memory, per instance.

## Pilot design

* **Scope:**
  * One or two partner groups: a resident welfare association (RWA) and/or a school in one city.
  * Each has a named coordinator.
  * Duration: 3–4 weeks in peak smog season.
* **Participants:** volunteers who agree to a short written information sheet covering what is
  posted, that it is public for 24 h, how to report an item, and who to contact. No accounts are
  needed, and no personal data is collected by Kohra.
* **Before the pilot:**
  * Deploy with Cloud Armor.
  * Set `--max-instances=1`.
  * Write a moderation runbook: who watches the feed daily, and how to remove an item (restart the
    service, or `COMMUNITY_FEED=off`).
* **Questions the pilot must answer:**
  1. Do residents post at all without prompting? Count posts per day per city. Do not count the
     team's own test posts.
  2. Do the posts agree with each other and with the sensors? Compare each post's condition with
     the CAMS/OpenAQ value at that hour. Disagreement is expected sometimes (local smoke); record it,
     don't "correct" it.
  3. Is the feed misused? Track report counts, hidden items and rate-limit 429s.
  4. Do people understand that it isn't sensor data? Run five short interviews or a 3-question form
     with the coordinator.
* **Exit criteria, agreed before the pilot starts:** for example, at least N distinct posting days,
  fewer than M% of items hidden, and at least 4 of 5 interviewees correctly describe the feed as
  unverified.

## Validating Kohra's own estimates

Separately from the feed, compare the modelled PM2.5 with ground monitors:

```bash
OPENAQ_API_KEY=... npm run validate:estimates >> validation.jsonl   # run hourly/daily during the pilot
node test/validate-estimates.mjs --summarize validation.jsonl
```

The summary reports:

* **mean bias:** model minus ground;
* **MAE;**
* the **share within ±25% / ±50%;**
* **same-band agreement:** the 35.4 / 55.4 µg/m³ precaution bands Kohra uses for its rules.

Use same-band agreement to decide whether the outdoor window advice is trustworthy enough for each
city. CAMS is a ~40 km model and is expected to smooth local peaks.

### First validation snapshot (2026-11-29, ~17:24 UTC, one run)

The paced run reached ground monitors in all 9 cities. The per-city values are below. Ground is the
median of fresh OpenAQ monitors, in µg/m³.

| City | CAMS model | Ground median | Monitors | Same band |
|---|---|---|---|---|
| Delhi | 232.4 | 189.1 | 3 | yes |
| Mumbai | 48.9 | 75.2 | 6 | no |
| Kolkata | 64.5 | 36.5 | 4 | yes |
| Lucknow | 219.3 | 142.9 | 4 | yes |
| Patna | 123.9 | 57.7 | 4 | yes |
| Bengaluru | 34.0 | 93.5 | 4 | **no: the model is below 35.4, monitors are above 55.4** |
| Lahore | 225.8 | 265.6 | 6 | yes |
| Dhaka | 79.4 | 97.2 | 6 | yes |
| Kathmandu | 81.0 | 68.5 | 6 | yes |

This run alone: 7 of 9 cities in the same precaution band. The model overestimates in the
Indo-Gangetic cities (Delhi, Lucknow, Patna) and underestimates in Mumbai and Bengaluru.

This is **one evening snapshot, not an accuracy claim**. Collect at least two weeks of hourly runs
before drawing conclusions.

The Bengaluru row is the case that matters for safety. The model would treat the air as below the
precaution level while local monitors read "unhealthy". Kohra shows those monitors next to the
estimate (Community Pulse), but its rule plan is driven by the model.

## Results

### Live test by the project owner: 2026-11-30, getkohra.vercel.app (status: passed, closed)

| Area | What was tested | Result |
|---|---|---|
| Understanding | Read the page as a resident and reported unclear wording (PM2.5, AQI, "least bad daylight", developer notes) | Fixed the same day (plain-language copy, glossary), then re-checked: **works** |
| Location | "Use my location" on the owner's own phone | Shows the real place name: **works** |
| AI answers | Asked the assistant and requested a plan | Answers load fast: **works** |
| City feed | Posted a check-in and reloaded | Check-in persists, labelled "resident-reported · not verified": **works** |
| Accessibility | Skip link, keyboard Tab navigation, Windows Narrator | **Works** (see `ACCESSIBILITY.md`) |
| Mobile layout | Phone view after the decluttering changes | **Works** |

Outcome: every area tested worked, and the owner closed the pilot on 2026-11-30. Estimate validation is
tracked separately: one snapshot above, with hourly runs accumulating in `docs/validation/`.

## Safety floor (implemented 2026-11-29)

Following the Bengaluru row above, the outdoor precaution rule now uses the higher reading when at
least 2 fresh OpenAQ monitors (median) are above the precaution limit while the CAMS model is below
it. The plan explains the override in its "why" text (`analysis.groundOverride`). Covered by
`test/engine.test.js`.

## Continuous validation

`.github/workflows/validate-estimates.yml` runs hourly and appends to
`docs/validation/validation.jsonl`. After ≥ 2 weeks, run the summarizer and add per-city bias, MAE
and same-band agreement here. Run materials for the human pilot are in `PILOT_KIT.md`; the manual
screen-reader script is in `SCREEN_READER_CHECKLIST.md`.

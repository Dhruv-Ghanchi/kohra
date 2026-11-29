# Handoff - 2026-11-29
**Task:** Problem-alignment improvements after re-audit (92.3/100) · **OneFlow:** none (opted out)
**Repo:** C:\Users\Ghanchi\Downloads\kohra\kohra · nothing committed

## Done
- Safety floor: monitors (>=2 fresh, median) override a low CAMS model for outdoor precautions (public/js/engine.js `groundOverride`); test added, 102/102 pass.
- README contradiction about the hosted feed fixed (lines 7, 60).
- Hourly validation workflow (.github/workflows/validate-estimates.yml) -> docs/validation/validation.jsonl.
- docs/PILOT_KIT.md and docs/SCREEN_READER_CHECKLIST.md added; COMMUNITY_PILOT.md updated.

## Next (needs people / accounts)
- Push to GitHub without .env; add OPENAQ_API_KEY + AI secrets; confirm CI, live-ai and validation runs.
- Run the 1-week pilot (PILOT_KIT.md) and the NVDA/Narrator pass; fill result tables.
- After 2 weeks: summarize validation.jsonl into COMMUNITY_PILOT.md.

## Watch out
- Never commit .env. Feed + AI/check-in limits use Upstash Redis when KV_REST_API_* is set (Vercel); else in-memory, --max-instances=1. TRUST_PROXY=2 behind the ALB.

## 2026-11-29 update
- Upstash Redis now backs the city feed and AI/check-in limits on Vercel.
- `npm run sim:users`: 10 synthetic personas plus 1 attacker against production. All checks passed; see docs/validation/SIMULATED_USERS.md. This is synthetic, not pilot evidence.
- `npm run a11y:live`: 0 axe WCAG 2.2 AA violations in production at mobile and desktop widths.
- Still needs people: the 1-week real pilot (PILOT_KIT.md) and the manual NVDA/Narrator pass.

## 2026-11-30
- Live manual test of getkohra.vercel.app by the project owner: DONE. The owner reported these findings:
  - Too cluttered on mobile.
  - Unclear what to do, and what PM2.5, AQI and "least bad daylight" mean.
  - Developer/AI notes near the plan button were useless to a resident.
  - "Use my location" showed "Your location" instead of the place name.
  - Fast answers, saved check-ins, keyboard navigation and Narrator all worked.
- Fixes for those findings:
  - The headline is now a plain action for the current air band.
  - A "What do these numbers mean?" glossary sits under the hero (en + hi).
  - Plain card labels: "Best / least bad time to go out" and "Smog trapped near the ground?".
  - Server-side explanations are gone from the plan, assistant, map and pledge text.
  - The private check-in link form is collapsed.
  - Mobile text is larger.
  - "Use my location" now shows the real place name through `/api/reverse`, which uses OSM Nominatim with coordinates rounded to about 1 km and a generic User-Agent.
- The owner confirmed on their own phone on 2026-11-30 that "Use my location" shows the place name.
- The mobile hero budget at 320 px went from 520 to 580 px because the larger text needs the room (test/e2e.playwright.mjs).
- The threshold for households with children, elderly members or a breathing condition is confirmed live: precaution above US AQI 100 (35.4 µg/m³ limit).
- 1-week pilot (PILOT_KIT.md): CLOSED by the project owner on 2026-11-30 ("it works"). This closes it on the owner's sign-off. No multi-resident result tables were recorded, so do not cite it as resident survey data.
- The manual Narrator pass is done (owner confirmed skip link, tab order and Narrator work). The 2026-11-29 "still needs people" line above is superseded.

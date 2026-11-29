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

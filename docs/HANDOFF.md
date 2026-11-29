# Handoff - 2026-11-30

**Task:** Pre-resubmission hardening after the 96.03 audit (Code Quality 86, Security 98, Testing 96, A11y 99) · **OneFlow:** none (Kohra is not tracked in OneFlow)
**Repo / branch:** c:\Users\Ghanchi\Downloads\kohra\kohra @ main · **Uncommitted:** all changes below (not committed or pushed; a push to main auto-deploys getkohra.vercel.app)

## Done

- **Tooling:** ESLint 9 flat config (`eslint.config.js`, `npm run lint`, CI lint step on Node 22), with `complexity: 20` enforced and no per-function exemptions. Added `.editorconfig`.
- **Refactors.** Each one was checked by a differential test against the old file and showed 0 mismatches:
  - `applyLanguage` (app.js) is now driven by tables.
  - grounding `PM_FACT_PATHS`.
  - engine `harmfulLids` and `outdoorRisk`.
  - safety `windowText`.
  - gemini `groqRequest` and `groqSchemaRejected`.
  - data.js helpers.
  - Duplicate helpers removed from share.js and core.js, which now import `h`, `fmt`, `hhmm`, `WHO_24H` and `pmBand` from one place.
  - `HttpError` moved to `server/errors.js`.
- **Security:**
  - The community reporter de-duplication tag is now an HMAC under a server secret. Before, it was an unkeyed SHA-256 that could be brute-forced.
  - `.dockerignore` now excludes `.env*` (except `.env.example`), `.vercel`, `node_modules`, logs and docs. Before, `.env.local` was sent in the build context. It was never in the image itself, because the Dockerfile copies only selected paths.
- **AI:** a Groq 400 invalid-key error now maps to `auth` and is no longer retried. `createAI` takes an `sdkClient` option, so the Gemini SDK path is unit-tested.
- **Accessibility:** the chart hour bars expose `aria-pressed`, and support Enter/Space to select and Home/End to jump. The e2e test asserts all of this.
- **Tests (133 unit, up from 102 earlier):**
  - `test/data.test.js` covers the station outcomes: no_stations, stale_only, all `/latest` failing → error, partial, negative readings, nearest-first top-6 ordering, an invalid OpenAQ schema, and misaligned hourly arrays.
  - `test/vendor.test.js` covers the font and vendor routes.
  - Also new: tests for the Gemini SDK, the Groq auth mapping and grounding.
  - data.js branch coverage went from 60% to 74%.

## Next

- Review `git diff`, then commit and push. The push deploys to production.
- After deploy, run `npm run a11y:live` against getkohra.vercel.app.

## Watch out

- Never commit .env or .env.local. Keep main as the only branch.
- Set Vercel env vars from bash (PowerShell adds a BOM).
- No `max-lines-per-function` rule on purpose: factory closures (`createApp`, `createAI`) would need exemptions.

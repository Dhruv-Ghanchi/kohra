# Deployment security

## Abuse protection across all instances

`server/ratelimit.js` limits each client IP **per process**. On Cloud Run with several instances,
a client can get N times the limit. Shared limits belong at the edge.

**Recommended: Cloud Armor on an external Application Load Balancer** — `deploy/cloud-armor.sh`:

```bash
PROJECT=my-proj REGION=asia-south1 SERVICE=kohra DOMAIN=kohra.example.org ./deploy/cloud-armor.sh   # dry run
APPLY=1 PROJECT=... REGION=... SERVICE=... DOMAIN=... ./deploy/cloud-armor.sh                        # apply
```

It does the following:

1. Creates a serverless NEG, a backend service, a URL map, a managed certificate and an HTTPS
   frontend.
2. Creates a security policy with per-IP rate-based bans (`deny-429`):

   | Priority | Paths | Threshold | Ban |
   |---|---|---|---|
   | 1000 | `/api/ask*`, `/api/plan` | 30 / min | 10 min |
   | 1100 | `POST /api/community/checkins\|report` | 20 / 10 min | 1 h |
   | 1200 | other `/api/*` | 300 / min | 5 min |
   | 1300 | everything else | 1200 / min | 2 min |

   These thresholds are deliberately looser than the in-app limits. The app answers ordinary
   overuse with friendly 429s, and Cloud Armor only bans clients that hammer across instances.
3. Sets Cloud Run **ingress to `internal-and-cloud-load-balancing`**. Without this, anyone can skip
   the policy by calling the `*.run.app` URL directly.
4. Sets `TRUST_PROXY=2`. Behind the ALB, `X-Forwarded-For` is `<client>, <lb>`. With `1`, every
   visitor would share the load balancer's address and they would rate-limit each other.

After applying, check that `curl -I https://<service>.run.app` is refused. Also check that the
logs and limiter see distinct client IPs.

**Alternative:** API Gateway or Apigee with per-key or per-IP quotas. It is simpler if you already
use it, but per-IP rules are coarser and SSE (`/api/ask/stream`) needs checking through the gateway.

The script was syntax-checked and dry-run here, but has **not been applied to a live project**.

## AI provider failover and privacy

When both `GEMINI_API_KEY` and `GROQ_API_KEY` are set, Kohra falls back to the second provider
**only** for these errors:

* **transient:** network, timeout, 429, 5xx, an empty answer, an unreadable response;
* **configuration:** 401/403, an unknown model.

It **never** falls back for:

* any other 400 (a bad request);
* a safety refusal;
* a grounding failure (invented numbers);
* malformed plan output.

Those would fail the same way elsewhere, or they need to be withheld.

Google AI Studio reports an invalid or expired key as HTTP **400** `API_KEY_INVALID`, not 401, and
Groq 400s are checked against the same invalid-key messages. Kohra treats a match as an auth error, so it fails over.

Live check on 2026-11-29, with a real invalid Gemini key and a valid Groq key:

* `/api/ask` and `/api/ask/stream` were answered by Groq, before any health probe ran.
* With `AI_FAILOVER=off`, the request returned a clean 502 and never reached Groq.
* With both keys invalid, it degraded to a friendly error.

A per-provider circuit breaker skips a failing provider:

* After 3 consecutive transient failures, the provider is skipped for 30 s.
* After an auth or config error, it is skipped for 5 min.
* If every provider is open, the provider that closes soonest is tried once.

**Privacy:** on fallback, the backup provider receives the same request as the first one:

* the question;
* the household profile flags (children, elderly, respiratory, commute, heating, room size,
  indoor sources);
* the air-quality facts.

This means two third-party processors may see a request. Set `AI_FAILOVER=off` to use only the
preferred provider (`AI_PROVIDER`), or configure only one key.

## Container image

* The base image is pinned by tag **and digest** in `Dockerfile`.
* Dependabot (`.github/dependabot.yml`) proposes digest, npm and Actions updates weekly.
* CI (`image-scan` job) builds the image and fails on fixable HIGH/CRITICAL vulnerabilities, using
  Trivy.
* The container runs as the non-root `node` user with production dependencies only.
* The build has two stages. The runtime image **removes the npm and corepack CLIs** bundled with
  the Node base image, because Kohra never runs a package manager at runtime.
  * The bundled npm CLI was the only source of scanner findings: 10 HIGH, in `pacote`, `sigstore`,
    `ip-address`, `brace-expansion` and `picomatch`.
  * Trivy 0.58.1 result on 2026-11-29 (HIGH/CRITICAL, fixable): **0** findings. Alpine 3.24.4 and
    Kohra's dependencies were clean.

## Secrets

* Provider keys are server-side only and never sent to the browser.
* The live AI smoke workflow (`.github/workflows/live-ai.yml`) reads them from repository secrets
  and runs weekly or on demand. A provider without a secret is skipped.

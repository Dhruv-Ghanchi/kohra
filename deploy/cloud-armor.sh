#!/usr/bin/env bash
# Deployment-wide abuse protection for Kohra on Cloud Run, using Cloud Armor rate-based bans on an
# external Application Load Balancer. The in-process limiter (server/ratelimit.js) is per instance;
# this policy is shared across all instances. See docs/DEPLOY_SECURITY.md for the full walkthrough.
#
# Usage:
#   PROJECT=my-proj REGION=asia-south1 SERVICE=kohra DOMAIN=kohra.example.org ./deploy/cloud-armor.sh          # dry run (prints commands)
#   APPLY=1 PROJECT=... REGION=... SERVICE=... DOMAIN=... ./deploy/cloud-armor.sh                                # executes
#
# Thresholds are per client IP and deliberately looser than the app's own limits, so the app
# answers first with friendly 429s and Cloud Armor only bans clearly abusive clients.
set -euo pipefail

: "${PROJECT:?set PROJECT}" "${REGION:?set REGION}" "${SERVICE:?set SERVICE}" "${DOMAIN:?set DOMAIN}"
POLICY="${POLICY:-kohra-edge}"
NAME="${NAME:-kohra}"

run() {
  printf '+'; printf ' %q' "$@"; printf '\n'
  if [[ "${APPLY:-0}" == "1" ]]; then "$@"; fi
}
g() { run gcloud --project="$PROJECT" "$@"; }

# 1. Load balancer in front of Cloud Run (serverless NEG -> backend service -> HTTPS frontend).
g compute network-endpoint-groups create "$NAME-neg" --region="$REGION" \
  --network-endpoint-type=serverless --cloud-run-service="$SERVICE"
g compute backend-services create "$NAME-backend" --global --load-balancing-scheme=EXTERNAL_MANAGED
g compute backend-services add-backend "$NAME-backend" --global \
  --network-endpoint-group="$NAME-neg" --network-endpoint-group-region="$REGION"
g compute url-maps create "$NAME-urlmap" --default-service="$NAME-backend"
g compute ssl-certificates create "$NAME-cert" --domains="$DOMAIN" --global
g compute target-https-proxies create "$NAME-https" --url-map="$NAME-urlmap" --ssl-certificates="$NAME-cert"
g compute addresses create "$NAME-ip" --global
g compute forwarding-rules create "$NAME-fr" --global --load-balancing-scheme=EXTERNAL_MANAGED \
  --address="$NAME-ip" --target-https-proxy="$NAME-https" --ports=443

# 2. Security policy with rate-based bans (lower priority number = evaluated first).
g compute security-policies create "$POLICY" --description="Kohra deployment-wide abuse limits"

rule() { # priority expression count interval ban
  g compute security-policies rules create "$1" --security-policy="$POLICY" \
    --expression="$2" --action=rate-based-ban \
    --rate-limit-threshold-count="$3" --rate-limit-threshold-interval-sec="$4" --ban-duration-sec="$5" \
    --conform-action=allow --exceed-action=deny-429 --enforce-on-key=IP
}
# AI endpoints spend provider quota: app allows AI_RATE_PER_MIN (8) per instance.
rule 1000 "request.path.matches('^/api/(ask|plan)')"            30  60   600
# Community writes: app allows 3 check-ins / 10 min and 10 reports / hour per instance.
rule 1100 "request.path.matches('^/api/community/(checkins|report)') && request.method == 'POST'" 20 600 3600
# Everything else under /api (conditions, geocode, og.png): app allows 60/min per instance.
rule 1200 "request.path.matches('^/api/')"                       300 60   300
# Static assets: generous ceiling against scraping floods.
rule 1300 "true"                                                 1200 60  120

g compute backend-services update "$NAME-backend" --global --security-policy="$POLICY"

# 3. Close the bypass: only the load balancer may reach the service (no direct *.run.app traffic).
g run services update "$SERVICE" --region="$REGION" --ingress=internal-and-cloud-load-balancing

# 4. Behind Google's external ALB the header is 'X-Forwarded-For: <client-ip>, <lb-ip>', so the real
#    client is 2 hops from the right. TRUST_PROXY=1 would make every visitor share the LB's IP.
g run services update "$SERVICE" --region="$REGION" --update-env-vars=TRUST_PROXY=2

echo
if [[ "${APPLY:-0}" == "1" ]]; then
  echo "Done. Point $DOMAIN's A record at: $(gcloud --project="$PROJECT" compute addresses describe "$NAME-ip" --global --format='value(address)')"
else
  echo "Dry run only. Re-run with APPLY=1 to execute."
fi

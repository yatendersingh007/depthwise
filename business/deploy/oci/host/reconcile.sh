#!/bin/bash
# Runs every 2 minutes (systemd timer, root). Pulls the approved release, checks that CI signed it, and applies it.
# Nothing is pushed to this machine: it only reaches out. A release is approved when the owner approves the
# "production" run in GitHub; that run signs the images and moves the `prod` tag. This script refuses any image
# whose cosign signature was not made by release.yml on main of this repository.
#
# Steps, each skipped when nothing changed:
#   1. ops bundle (compose file and these scripts) from ghcr.io/<owner>/depthwise-ops:prod, signature checked
#   2. api and web images by digest, signature checked
#   3. secrets from OCI Vault
#   4. apply: compose up, wait for health, roll back to the previous images if the API does not come up
set -euo pipefail
umask 077
. /etc/depthwise/instance.env  # REGION, COMPARTMENT_ID, VAULT_ID, IMAGE_PREFIX, SIGNER_IDENTITY, REGISTRY_USER, CLOUDFLARED_IMAGE
exec 9>/run/depthwise-reconcile.lock
flock -n 9 || exit 0
state=/var/lib/depthwise; mkdir -p "$state" /run/depthwise
issuer=https://token.actions.githubusercontent.com
log() { echo "reconcile: $*"; }

metric() { # name value
  oci monitoring metric-data post --auth instance_principal --region "$REGION" \
    --endpoint "https://telemetry-ingestion.$REGION.oraclecloud.com" \
    --metric-data "[{\"namespace\":\"depthwise\",\"name\":\"$1\",\"compartmentId\":\"$COMPARTMENT_ID\",\"dimensions\":{\"host\":\"prod\"},\"datapoints\":[{\"timestamp\":\"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)\",\"value\":$2}]}]" \
    >/dev/null 2>&1 || true
}

# Always report the cheap health facts, even when there is nothing to deploy.
metric DiskUsedPercent "$(df --output=pcent / | tail -1 | tr -dc 0-9)"
if [ -f "$state/last-backup" ]; then metric BackupAgeHours "$(( ( $(date +%s) - $(cat "$state/last-backup") ) / 3600 ))"; fi

token=$(oci secrets secret-bundle get-secret-bundle-by-name --auth instance_principal --region "$REGION" --vault-id "$VAULT_ID" \
  --secret-name depthwise-ghcr-read --stage CURRENT --query 'data."secret-bundle-content".content' --raw-output 2>/dev/null | base64 -d | tr -d '\r\n ' || true)
if [ -z "$token" ] || [ "${token#REPLACE_ME}" != "$token" ]; then log "registry token not filled in yet"; exit 0; fi
printf '%s' "$token" | docker login ghcr.io -u "$REGISTRY_USER" --password-stdin >/dev/null
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT

# Pull the :prod tag, then verify the signature on the exact digest that was pulled, and print that digest reference.
resolve() { # service -> ref@sha256:...
  local ref="$IMAGE_PREFIX-$1:prod" full
  docker pull -q "$ref" >/dev/null 2>&1 || return 4              # nothing released yet
  full=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$ref" | grep "^$IMAGE_PREFIX-$1@sha256:" | head -1)
  [[ $full =~ @sha256:[0-9a-f]{64}$ ]] || return 1
  cosign verify --certificate-identity "$SIGNER_IDENTITY" --certificate-oidc-issuer "$issuer" "$full" >/dev/null 2>&1 \
    || { log "SIGNATURE CHECK FAILED for $1 ($full); not deploying"; metric SignatureFailure 1; return 1; }
  echo "$full"
}

set +e
ops=$(resolve ops); rc=$?
set -e
if [ $rc -eq 4 ]; then log "no release published yet"; exit 0; fi
[ $rc -eq 0 ] || exit 1

if [ "$ops" != "$(cat "$state/ops.digest" 2>/dev/null || true)" ]; then
  cid=$(docker create "$ops" /noop); tmp=$(mktemp -d /var/tmp/dw-ops.XXXXXX)
  docker cp "$cid:/ops/." "$tmp/"; docker rm "$cid" >/dev/null
  for f in docker-compose.prod.yml reconcile.sh fetch-secrets.sh backup.sh; do [ -s "$tmp/$f" ] || { log "ops bundle is missing $f"; exit 1; }; done
  bash -n "$tmp/reconcile.sh" && bash -n "$tmp/fetch-secrets.sh" && bash -n "$tmp/backup.sh"
  install -d -m 755 /opt/depthwise
  for f in reconcile.sh fetch-secrets.sh backup.sh; do install -m 755 "$tmp/$f" "/opt/depthwise/$f.new"; mv "/opt/depthwise/$f.new" "/opt/depthwise/$f"; done
  install -m 644 "$tmp/docker-compose.prod.yml" /opt/depthwise/docker-compose.prod.yml
  rm -rf "$tmp"; echo "$ops" >"$state/ops.digest"; log "ops bundle updated to $ops"
fi

api=$(resolve api) || exit 1
web=$(resolve web) || exit 1
set +e; /opt/depthwise/fetch-secrets.sh; rc=$?; set -e
if [ $rc -eq 3 ]; then log "secrets not filled in yet"; exit 0; fi
[ $rc -eq 0 ] || { log "secrets invalid, keeping the running version"; metric DeployOk 0; exit 1; }

want=$(printf '%s\n%s\n%s\n' "$api" "$web" "$CLOUDFLARED_IMAGE" | cat - /run/depthwise/app.env /run/depthwise/tunnel.env | sha256sum | cut -d' ' -f1)
running=$(docker inspect -f '{{.State.Running}}' depthwise-api-1 2>/dev/null || echo false)
if [ "$want" = "$(cat "$state/applied.sha" 2>/dev/null || true)" ] && [ "$running" = true ]; then exit 0; fi
if [ "$want" = "$(cat "$state/failed.sha" 2>/dev/null || true)" ]; then exit 0; fi   # this exact combination already failed; wait for a new release or new settings

log "applying api=$api web=$web"
docker pull -q "$CLOUDFLARED_IMAGE" >/dev/null
[ -f "$state/images.env" ] && cp "$state/images.env" "$state/images.env.prev" || true
printf 'API_IMAGE=%s\nWEB_IMAGE=%s\nCLOUDFLARED_IMAGE=%s\n' "$api" "$web" "$CLOUDFLARED_IMAGE" >"$state/images.env"
cd /opt/depthwise
compose() { docker compose -f docker-compose.prod.yml --env-file "$state/images.env" "$@"; }
# The Dhan lock hands over by itself; the old process holds it for up to 30 s after it stops.
compose up -d --remove-orphans
ok=0
for _ in $(seq 1 40); do
  if docker exec depthwise-api-1 node -e "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null &&
     docker exec depthwise-web-1 node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then ok=1; break; fi
  sleep 3
done
if [ "$ok" != 1 ]; then
  log "health check FAILED; rolling back"; docker logs --tail 40 depthwise-api-1 >&2 || true
  echo "$want" >"$state/failed.sha"; metric DeployOk 0
  if [ -f "$state/images.env.prev" ]; then cp "$state/images.env.prev" "$state/images.env"; compose up -d --remove-orphans; fi
  exit 1
fi
echo "$want" >"$state/applied.sha"; rm -f "$state/failed.sha"; metric DeployOk 1
docker image prune -f >/dev/null
log "deploy OK"

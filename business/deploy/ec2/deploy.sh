#!/bin/bash
# Run by the SSM document "depthwise-deploy" (the only thing the CI role may run). Usage:
#   deploy.sh <api-image@sha256:...> <web-image@sha256:...>
# Pulls by digest, switches, waits for health, and rolls back to the previous digests if the API is not healthy.
set -euo pipefail
umask 077
api=${1:?api image ref}; web=${2:?web image ref}
re='^ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$'
[[ $api =~ $re && $web =~ $re ]] || { echo "refusing: images must be ghcr.io/...@sha256:<digest>" >&2; exit 2; }
. /etc/depthwise/instance.env
cf=${CLOUDFLARED_IMAGE:?CLOUDFLARED_IMAGE is not set in /etc/depthwise/instance.env}
[[ $cf =~ @sha256:[0-9a-f]{64}$ ]] || { echo "refusing: cloudflared image must be pinned by @sha256 digest" >&2; exit 2; }
cd /opt/depthwise
state=/var/lib/depthwise; mkdir -p "$state"
compose() { docker compose -f docker-compose.prod.yml --env-file "$state/images.env" "$@"; }

/opt/depthwise/fetch-secrets.sh
# Read-only registry token (packages:read) lives in SSM and is used only for the pull.
aws ssm get-parameter --region "$AWS_REGION" --name "$REGISTRY_TOKEN_PARAM" --with-decryption --query Parameter.Value --output text |
  docker login ghcr.io -u "$REGISTRY_USER" --password-stdin >/dev/null
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT   # the token never stays on disk, even when the pull fails
docker pull "$api" >/dev/null; docker pull "$web" >/dev/null

[ -f "$state/images.env" ] && cp "$state/images.env" "$state/images.env.prev" || true
cat >"$state/images.env" <<ENV
API_IMAGE=$api
WEB_IMAGE=$web
CLOUDFLARED_IMAGE=$cf
ENV

# The Dhan lock hands over by itself; the old process holds it for up to 30 s after it stops.
compose up -d --remove-orphans
ok=0
for _ in $(seq 1 40); do
  if docker exec depthwise-api-1 node -e "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null &&
     docker exec depthwise-web-1 node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then ok=1; break; fi
  sleep 3
done
if [ "$ok" != 1 ]; then
  echo "deploy FAILED health check; rolling back" >&2
  docker logs --tail 40 depthwise-api-1 >&2 || true
  if [ -f "$state/images.env.prev" ]; then cp "$state/images.env.prev" "$state/images.env"; compose up -d --remove-orphans; fi
  exit 1
fi
docker image prune -f >/dev/null
echo "deploy OK: api=$api web=$web"

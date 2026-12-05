#!/bin/bash
# Re-reads SSM parameters and recreates the containers so changed settings take effect (secret rotation, Dhan
# cut-over). Run it through Session Manager or Systems Manager Run Command by the owner. Not part of the CI role.
set -euo pipefail
cd /opt/depthwise
/opt/depthwise/fetch-secrets.sh
docker compose -f docker-compose.prod.yml --env-file /var/lib/depthwise/images.env up -d --force-recreate api web cloudflared
sleep 20
docker exec depthwise-api-1 node -e "fetch('http://127.0.0.1:4000/api/health/feeds').then(r=>r.text()).then(t=>console.log(t))"

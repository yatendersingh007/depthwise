#!/bin/bash
# Writes /run/depthwise/app.env (tmpfs, root 0600) from SSM Parameter Store. Runs at boot and before each deploy.
# Every parameter under $PARAM_PATH becomes NAME=value. Values must be single line (no quotes, no newlines).
set -euo pipefail
umask 077
. /etc/depthwise/instance.env            # AWS_REGION, PARAM_PATH
out=/run/depthwise/app.env
mkdir -p /run/depthwise
tmp=$(mktemp /run/depthwise/.app.env.XXXXXX)
ttmp=$(mktemp /run/depthwise/.tunnel.env.XXXXXX)
trap 'rm -f "$tmp" "$ttmp"' EXIT
aws ssm get-parameters-by-path --region "$AWS_REGION" --path "$PARAM_PATH" --with-decryption --recursive \
  --query 'Parameters[].[Name,Value]' --output text |
while IFS=$'\t' read -r name value; do
  key=${name##*/}
  [[ "$key" =~ ^[A-Z][A-Z0-9_]*$ ]] || { echo "skipping parameter with odd name" >&2; continue; }
  # Compose interpolates $ inside env files; a value with one would be silently altered.
  case "$value" in *'$'*) echo "parameter $key contains a dollar sign, which Compose would rewrite; regenerate it without one" >&2; exit 1;; esac
  # The tunnel token goes to its own file so only cloudflared sees it, and the app never sees it.
  if [ "$key" = TUNNEL_TOKEN ]; then printf 'TUNNEL_TOKEN=%s\n' "$value" >>"$ttmp"; else printf '%s=%s\n' "$key" "$value" >>"$tmp"; fi
done
grep -q "^TUNNEL_TOKEN=." "$ttmp" || { echo "missing required parameter TUNNEL_TOKEN" >&2; exit 1; }
for must in JWT_SECRET KEY_ENCRYPTION_SECRET FRONTEND_ORIGIN PUBLIC_API_URL; do
  grep -q "^$must=." "$tmp" || { echo "missing required parameter $must" >&2; exit 1; }
done
# The app must never start with the local-development escape hatch.
! grep -q '^ALLOW_LOCALHOST_ORIGINS=' "$tmp" || { echo "ALLOW_LOCALHOST_ORIGINS must not be set in production" >&2; exit 1; }
chmod 600 "$tmp" "$ttmp"; mv "$ttmp" /run/depthwise/tunnel.env; mv "$tmp" "$out"; trap - EXIT
echo "app.env written: $(wc -l <"$out") entries"

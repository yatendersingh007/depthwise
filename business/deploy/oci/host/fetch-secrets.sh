#!/bin/bash
# Writes /run/depthwise/app.env and tunnel.env (tmpfs, root 0600) from OCI Vault secrets, using the instance's own
# identity (no keys on disk). Secrets used:
#   depthwise-prod-env      the app settings, one NAME=value per line (single line values, no quotes)
#   depthwise-tunnel-token  the Cloudflare tunnel token (kept apart so only cloudflared sees it)
# Exit 3 means the owner has not filled the secrets in yet (still the REPLACE_ME placeholder).
set -euo pipefail
umask 077
. /etc/depthwise/instance.env           # REGION, VAULT_ID
secret() {
  oci secrets secret-bundle get-secret-bundle-by-name --auth instance_principal --region "$REGION" \
    --vault-id "$VAULT_ID" --secret-name "$1" --stage CURRENT \
    --query 'data."secret-bundle-content".content' --raw-output | base64 -d
}
out=/run/depthwise
mkdir -p "$out"
tmp=$(mktemp "$out/.app.env.XXXXXX"); ttmp=$(mktemp "$out/.tunnel.env.XXXXXX")
trap 'rm -f "$tmp" "$ttmp"' EXIT
secret depthwise-prod-env >"$tmp"
tok=$(secret depthwise-tunnel-token | tr -d '\r\n ')
if grep -q '^REPLACE_ME' "$tmp" || [ -z "$tok" ] || [ "${tok#REPLACE_ME}" != "$tok" ]; then echo "secrets are still placeholders" >&2; exit 3; fi
printf 'TUNNEL_TOKEN=%s\n' "$tok" >"$ttmp"
# Compose interpolates $ inside env files, so a value with one would be silently altered.
! grep -q '\$' "$tmp" || { echo "depthwise-prod-env contains a dollar sign, which Compose would rewrite; regenerate that value without one" >&2; exit 1; }
! grep -qE '^[^#A-Z]|^[A-Z][A-Z0-9_]*[^A-Z0-9_=]' "$tmp" || { echo "depthwise-prod-env has a line that is not NAME=value (comments need #, no blank-name lines)" >&2; exit 1; }
for must in JWT_SECRET KEY_ENCRYPTION_SECRET FRONTEND_ORIGIN PUBLIC_API_URL; do
  grep -q "^$must=." "$tmp" || { echo "missing required setting $must" >&2; exit 1; }
done
! grep -q '^ALLOW_LOCALHOST_ORIGINS=' "$tmp" || { echo "ALLOW_LOCALHOST_ORIGINS must not be set in production" >&2; exit 1; }
chmod 600 "$tmp" "$ttmp"; mv "$ttmp" "$out/tunnel.env"; mv "$tmp" "$out/app.env"; trap - EXIT
echo "app.env written: $(wc -l <"$out/app.env") entries"

#!/bin/bash
# Usage: scan-image.sh <image> <api|web> [platform]
# Checks the contents of a built image without running it: no maps, docs, tests, env files, git data or databases,
# no key-shaped strings, non-root user, no secret-looking build args or environment. Exit 1 on any FAIL.
set -uo pipefail
img=${1:?image}; kind=${2:?api|web}; plat=${3:-}
fail=0
ok()   { echo "PASS  $*"; }
bad()  { echo "FAIL  $*"; fail=1; }
work=$(mktemp -d); trap 'rm -rf "$work"; docker rm -f dw-scan >/dev/null 2>&1 || true' EXIT
docker rm -f dw-scan >/dev/null 2>&1 || true
docker create ${plat:+--platform "$plat"} --name dw-scan "$img" >/dev/null
docker export dw-scan | tar -x -C "$work" --no-same-owner 2>/dev/null || true
app="$work/app"; [ -d "$app" ] || { bad "no /app in image"; exit 1; }

# 1. forbidden files outside node_modules
hits=$(find "$app" \( -path '*/node_modules' -prune \) -o -type f \( -name '*.map' -o -name '.env*' -o -name '*.md' -o -name '*.test.*' -o -name '*.sqlite' -o -name '*.db' -o -name '*.pem' -o -name '*.key' \) -print | sed "s|$work||" | head -20)
[ -z "$hits" ] && ok "no maps, docs, tests, env files, databases or keys in app files" || { bad "forbidden files:"; echo "$hits" | sed 's/^/        /'; }
for d in .git docs business e2e .github; do
  [ -e "$app/$d" ] && bad "$d present in image" || true
done
# maps inside dependencies are reported but do not fail (they are not our code)
n=$(find "$app" -path '*/node_modules/*' -name '*.map' 2>/dev/null | wc -l | tr -d ' ')
echo "INFO  $n .map files inside node_modules (dependencies, not served)"

# 2. key-shaped strings in our own files
pat='(sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abp]-[A-Za-z0-9-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|rzp_live_[A-Za-z0-9]{10,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})'
sec=$(grep -rIlE --exclude-dir=node_modules -e "$pat" "$app" 2>/dev/null | sed "s|$work||" | head -10)
[ -z "$sec" ] && ok "no key-shaped strings in app files" || { bad "key-shaped strings in:"; echo "$sec" | sed 's/^/        /'; }
dhan=$(grep -rIlE --exclude-dir=node_modules -e '(DHAN_PIN|DHAN_TOTP_SECRET)=[^ ]{4,}' "$app" 2>/dev/null | head -3)
[ -z "$dhan" ] && ok "no Dhan credential assignments" || bad "Dhan credential assignment in image"

# 3. web only: client bundle must carry no source map reference and no server-only modules
if [ "$kind" = web ]; then
  st=$(find "$app" -path '*/.next/static' -type d | head -1)
  if [ -n "$st" ]; then
    grep -rIl 'sourceMappingURL' "$st" >/dev/null 2>&1 && bad "sourceMappingURL in client bundle" || ok "client bundle has no sourceMappingURL"
    grep -rIlE 'node:sqlite|backend/src|JWT_SECRET|KEY_ENCRYPTION_SECRET' "$st" >/dev/null 2>&1 && bad "server-only reference in client bundle" || ok "client bundle has no server-only references"
  else bad "no .next/static in web image"; fi
fi

# 4. image configuration
user=$(docker inspect -f '{{.Config.User}}' "$img"); [ -n "$user" ] && [ "$user" != root ] && [ "$user" != 0 ] && ok "runs as $user" || bad "image runs as root"
envs=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$img" | grep -iE '^[A-Z_]*(KEY|SECRET|TOKEN|PASS|PIN)[A-Z_]*=.' || true)
[ -z "$envs" ] && ok "no secret-looking ENV values baked in" || { bad "secret-looking ENV:"; echo "$envs" | sed 's/=.*/=<value>/;s/^/        /'; }
hist=$(docker history --no-trunc --format '{{.CreatedBy}}' "$img" | grep -iE '(ARG|ENV) +[A-Z_]*(KEY|SECRET|TOKEN|PASS|PIN)[A-Z_]*=' || true)
[ -z "$hist" ] && ok "no secret-looking ARG or ENV in layer history" || bad "secret-looking ARG/ENV in history"

[ $fail = 0 ] && echo "scan $kind: all checks passed" || { echo "scan $kind: FAILED"; exit 1; }

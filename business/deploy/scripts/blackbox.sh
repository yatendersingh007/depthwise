#!/bin/bash
# Black-box check of the live site. Usage:
#   blackbox.sh https://app.<domain> https://api.<domain> [instance-public-ip] [--ws-minutes N]
# curl only, plus nc -z for at most ~14 TCP connects against the one instance address (if you pass it) and a Node
# one-liner for the optional WebSocket hold. Prints PASS/FAIL per line; exit 1 on any FAIL. Run it only when the
# owner has said go (it sends about 14 bad logins from your address, which uses that address's login budget for 15 minutes).
set -uo pipefail
app=${1:?app url}; api=${2:?api url}; shift 2
ip=""; ws_min=0
while [ $# -gt 0 ]; do
  case $1 in --ws-minutes) ws_min=${2:?minutes}; shift 2;; *) ip=$1; shift;; esac
done
app=${app%/}; api=${api%/}
fail=0
ok()  { echo "PASS  $*"; }
bad() { echo "FAIL  $*"; fail=1; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$@"; }
hdr()  { curl -sI --max-time 15 "$@"; }
low()  { tr '[:upper:]' '[:lower:]'; }

echo "== J1 transport"
for u in "$app" "$api"; do
  h=${u#https://}
  c=$(code "http://$h/"); case $c in 301|302|307|308) ok "http://$h redirects ($c)";; *) bad "http://$h answered $c, expected a redirect";; esac
  for v in tls1 tls1_1; do
    if echo | openssl s_client -"$v" -servername "$h" -connect "$h:443" 2>&1 | grep -q 'Cipher is [A-Za-z0-9]'; then bad "$h accepts $v"; else ok "$h refuses $v"; fi
  done
  exp=$(echo | openssl s_client -servername "$h" -connect "$h:443" 2>/dev/null | openssl x509 -noout -checkend $((14*86400)) 2>&1)
  echo "$exp" | grep -q 'will not expire' && ok "$h certificate valid for 14+ days" || bad "$h certificate expires within 14 days or cannot be read"
done

echo "== J2 headers"
for u in "$app/" "$api/api/health"; do
  H=$(hdr "$u" | low)
  for want in 'content-security-policy:' 'x-content-type-options: nosniff' 'referrer-policy:'; do
    echo "$H" | grep -q "^$want" && ok "$u has $want" || bad "$u missing $want"
  done
  echo "$H" | grep -q '^strict-transport-security:' && ok "$u has HSTS" || bad "$u has no HSTS (set it at Cloudflare)"
  echo "$H" | grep -qE '^(x-powered-by|server: (express|next|node))' && bad "$u leaks server software" || ok "$u does not leak server software"
done
hdr "$app/" | low | grep -q '^content-security-policy:.*frame-ancestors' && ok "page CSP has frame-ancestors" || bad "page CSP lacks frame-ancestors"

echo "== J3 source maps"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
curl -s --max-time 20 "$app/" -o "$tmp/home.html"
scripts=$(grep -oE '/_next/static/[^"'"'"' ]+\.js' "$tmp/home.html" | sort -u)
n=0; maps=0
for s in $scripts; do
  n=$((n+1))
  [ "$(code "$app$s.map")" = 200 ] && { bad "map served: $s.map"; maps=$((maps+1)); }
  curl -s --max-time 20 "$app$s" | grep -q 'sourceMappingURL' && { bad "sourceMappingURL in $s"; maps=$((maps+1)); }
done
[ "$n" -gt 0 ] && [ "$maps" = 0 ] && ok "checked $n scripts, no source maps" || { [ "$n" = 0 ] && bad "found no scripts on the home page to check"; }

echo "== J4 exposed paths"
for base in "$app" "$api"; do
  for p in /.git/HEAD /.git/config /.env /.env.local /README.md /DEPLOY.md /docs/ /business/ /package.json /backend/ /data/tradeview.db /server.js /_next/static/../../package.json /.next/server/app/page.js /Dockerfile; do
    c=$(code --path-as-is "$base$p")
    case $c in 200|206) bad "$base$p answered $c";; 5*) bad "$base$p answered $c (error page)";; *) ok "$base$p -> $c";; esac
  done
done
c=$(code -X POST "$api/api/billing/dev-upgrade"); case $c in 404|401|403) ok "dev-upgrade absent or refused ($c)";; *) bad "dev-upgrade answered $c";; esac

echo "== J6 cross-origin and cookies"
c=$(code -X POST -H 'Origin: https://evil.example' -H 'Content-Type: application/json' -d '{"email":"a@b.c","password":"x"}' "$api/api/auth/login")
case $c in 403|400|401) ok "foreign Origin login refused ($c)";; 429) ok "rate limited ($c)";; *) bad "foreign Origin login answered $c";; esac
c=$(code --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'Origin: https://evil.example' "$api/ws")
[ "$c" = 101 ] && bad "WebSocket accepted a foreign Origin" || ok "WebSocket refused a foreign Origin ($c)"
acao=$(hdr -H 'Origin: https://evil.example' "$api/api/health" | low | grep '^access-control-allow-origin:' || true)
echo "$acao" | grep -q 'evil.example\|\*' && bad "CORS echoes a foreign origin" || ok "CORS does not allow a foreign origin"

echo "== J9 error shapes"
b=$(curl -s --max-time 15 "$api/api/does-not-exist"); echo "$b" | grep -qiE 'stack|at .*\.js|/app/' && bad "404 body leaks internals" || ok "unknown route gives a clean body"
c=$(code -X POST -H 'Content-Type: application/json' -d '{bad json' "$api/api/auth/login"); [ "$c" = 400 ] && ok "malformed JSON gives 400" || bad "malformed JSON gave $c"
c=$(head -c 700000 /dev/zero | tr '\0' 'a' | curl -s -o /dev/null -w '%{http_code}' --max-time 20 -X POST -H 'Content-Type: application/json' --data-binary @- "$api/api/auth/login"); [ "$c" = 413 ] && ok "oversized body gives 413" || bad "oversized body gave $c"

if [ -n "$ip" ]; then
  echo "== J5 ports on $ip (timeouts mean closed or filtered)"
  for p in 21 22 23 25 80 443 3000 4000 5432 6379 8080 8443 9000 2000; do
    nc -z -w 3 "$ip" "$p" 2>/dev/null && bad "port $p is OPEN on the instance address" || ok "port $p closed"
  done
fi

if [ "$ws_min" -gt 0 ]; then
  echo "== J7 WebSocket held for $ws_min minute(s) through Cloudflare"
  host=${api#https://}
  node -e '
    const ms=Number(process.argv[2])*60000, url="wss://"+process.argv[1]+"/ws"; let opens=0, closes=0;
    const ws=new WebSocket(url); const t0=Date.now();
    ws.onopen=()=>{opens++;}; ws.onclose=(e)=>{closes++; console.log("closed",e.code,Math.round((Date.now()-t0)/1000)+"s");};
    ws.onerror=()=>{};
    setTimeout(()=>{ const alive=ws.readyState===1; console.log(alive?"WS_ALIVE":"WS_DEAD",opens,closes); process.exit(alive?0:1); }, ms);
  ' "$host" "$ws_min" && ok "socket stayed open $ws_min minute(s)" || bad "socket dropped before $ws_min minute(s)"
fi

echo "== J5b forged X-Forwarded-For does not defeat the login limit (limit is 10 per 15 min per address)"
got429=0
for i in $(seq 1 14); do
  c=$(code -X POST -H "X-Forwarded-For: 203.0.113.$((i+10))" -H "Origin: $app" -H 'Content-Type: application/json' -d '{"email":"blackbox@invalid.example","password":"wrong-password-1"}' "$api/api/auth/login")
  [ "$c" = 429 ] && got429=1
done
[ $got429 = 1 ] && ok "limiter keyed on the real address (got 429 despite forged headers)" || bad "no 429 after 14 attempts with forged X-Forwarded-For: check TRUST_PROXY and the tunnel"

[ $fail = 0 ] && { echo "ALL CHECKS PASSED"; exit 0; } || { echo "SOME CHECKS FAILED"; exit 1; }

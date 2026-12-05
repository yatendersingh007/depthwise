# Depthwise: production security checklist

Written 5 Dec 2026 by Depthwise Deploy. Every item must be PASS before go-live. Go-live is blocked until the "Gate" column reads PASS for all of sections A to I. Section J is run against the live site right after go-live and any failure there means roll back to the maintenance page.

Inputs read: `DEPLOY.md` (section 6 checklist), `backend/src/startup/preflight.ts`, `~/security-audit-skill/depthwise/run-1/REPORT-consolidated.md` and `github-recon.md`, `HOSTING.md` (this folder).

Status key: **PASS** (verified, evidence given), **FAIL** (found a problem, fix named), **TODO** (cannot be verified until the host exists or a build runs in CI), **OWNER** (needs the owner), **LIVE** (verified by the black-box run in section J).

Docker is not installed on this Mac and I will not install it without the owner's approval (`~/CORTEX_RULES.md` rule 4), so image checks (A3, B3, B4) run in CI, not locally.

## Findings from the static pass (5 Dec 2026)

| # | Finding | Severity | Owner of fix |
| --- | --- | --- | --- |
| F1 | `npm audit --omit=dev` reports **1 high**: `ws` 8.0.0 to 8.22.2, GHSA-37g9-w4hg-h9qr (memory exhaustion by unbounded automatic pong replies). `ws` is the backend's WebSocket server, so this is internet-facing. `npm audit fix` is offered. CI's audit job is non-blocking, which is why it did not stop a push | High | **Fixed** in `f50560c` (ws 8.23.1): `npm audit --omit=dev` reports 0 vulnerabilities on 5 Dec, and CI's audit job is now blocking. `release.yml` runs its own blocking audit too |
| F2 | The existing local `frontend/.next` holds 210 `.map` files. Client output (`static/`) has one empty placeholder map (`"sources": []`) and no `sourceMappingURL` in any client chunk. The rest are server-side maps under `.next/server`. They are not served over HTTP, but the standalone image copies `.next/server`, so the maps would sit inside the image | Medium (image contents) | **Fixed**: `productionBrowserSourceMaps: false` and `poweredByHeader: false` are set in `next.config.ts` (`f50560c`); the web Dockerfile now deletes `*.map`, `*.test.*` and `*.md` after the build, and `scan-image.sh` fails the release if any remain |
| F3 | `.dockerignore` excludes secrets and build output but not `docs/`, `*.md`, `e2e/`, `business/`. Only `backend/` and `frontend/` are copied into the build stages and the runtime stages copy built output only, so nothing leaks today, but build stages hold `frontend/DESIGN.md`, `AGENTS.md` and test files | Low | **Fixed** (uncommitted in the working tree): `.dockerignore` now excludes `docs`, `business`, `e2e`, markdown, tests and test config |
| F4 | The page responses carry no `Strict-Transport-Security` (`frontend/src/lib/securityHeaders.ts` says HSTS is awaiting an owner decision). The API sets it in production | Medium until decided | Owner decision, then Cloudflare edge (recommended) or the header file |
| F5 | GitHub Actions secret names show five `DHAN_*` secrets on the repo. DEPLOY.md says they are for the deploy. With the plan in HOSTING.md they never need to leave the AWS secret store, and a GitHub secret is one more place a Dhan login could leak from or be used by a workflow run | Medium | Owner: after the production secret store holds them, delete the GitHub copies (no workflow reads them) |
| F6 | GitHub recon: private repo on a plan where branch protection and rulesets return 403, Dependabot alerts and secret scanning are off, actions are not pinned by SHA, no CODEOWNERS or dependabot.yml | Medium | Deploy: actions are SHA-pinned in `release.yml` and `blackbox.yml`; `dependabot.yml` already exists (Product). Owner: enable Dependabot alerts and security updates (free) |
| F7 | `auth/rateLimit` keys per address and the audit left "is the API reachable over IPv6" open. Behind Cloudflare the origin sees whatever address the edge reports in `X-Forwarded-For`, so one IPv6 /64 can hold many addresses | Low (accepted residual) | Verified in section J (what address does the limiter see) |

No tracked or historical secret, `.env`, `.db`, key or token file exists in the repo (GitHub recon, 232 commits scanned). I also scanned the existing local client build (55 files in `.next/static`) for the value of every setting in `backend/.env` (10 values) and for key shapes (`sk-`, AWS, PEM, JWT): **0 hits**. The scan printed no values. It is repeated in CI on the production build (B3).

## A. Source code exposure

| ID | Requirement | How verified | Gate |
| --- | --- | --- | --- |
| A1 | Production Next build, `productionBrowserSourceMaps` off (explicit) | `next.config.ts` has the flag set to false; build log shows no source map step | PASS (`next.config.ts` line 14, `f50560c`) |
| A2 | No `.map` file in anything served; no `sourceMappingURL` in client JS | CI step: `find frontend/.next/static -name '*.map'` empty (the empty placeholder must also be gone or ignored); `grep -R sourceMappingURL frontend/.next/static` empty. Live: A2 repeated by crawling every script URL in the home page (J3) | TODO |
| A3 | Server maps and tests removed from the image | `business/deploy/scripts/scan-image.sh` in the release workflow (before any push): no `.map`, `*.md`, `*.test.*`, `.env*`, databases, keys, `.git`, `docs`, `business` or `e2e` outside `node_modules` in either image | TODO (CI scan) |
| A4 | `.git`, `.env`, README, docs, `DEPLOY.md`, `business/` unreachable | Not in the image (A3). Live: 404 for `/.git/HEAD`, `/.env`, `/README.md`, `/DEPLOY.md`, `/docs/`, `/package.json`, `/_next/static/../..` traversal, on both hostnames. Cloudflare WAF custom rule blocks `/.git`, `/.env`, `*.map`, `*.sql`, `*.db` as a second layer | LIVE |
| A5 | Server code never in client bundles | `NEXT_PUBLIC_*` in the code are only `API_URL`, `WS_URL`, `ENABLE_NONCOMMERCIAL_VENUES`, `SHOW_PLAN_PRICES`, `SITE_URL` (grep, 5 names, all non-secret). Client bundle contains no `backend/` module paths or `node:sqlite` (CI grep) | PASS (names), TODO (bundle grep in CI) |
| A6 | Minimal images, built from the repo in CI, non-root, read-only filesystem | Both Dockerfiles are multi-stage, runtime has built output only, user `node`, compose uses `read_only` and `no-new-privileges`. Production keeps `read_only` and adds `cap_drop: [ALL]` | PASS (design), TODO (cap_drop in compose.prod) |
| A7 | No source tree on the server | Images are built in CI and pulled by digest; the instance has no git, no checkout, no build tools | TODO |
| A8 | `.dockerignore` covers docs, markdown, tests, e2e, business, secrets | Extend per F3, confirm with `docker build` context size and `COPY` listing in CI | TODO (CI scan) |

## B. Secret leakage

| ID | Requirement | How verified | Gate |
| --- | --- | --- | --- |
| B1 | All secrets live in the host secret store (SSM Parameter Store SecureString), nothing in repo, image, logs or client bundle | Repo history scan clean (recon). `fetch-secrets.sh` writes `/run/depthwise/app.env` (tmpfs, 0600) from SSM parameters under `/depthwise/prod/`, with the instance role; it is never on EBS. `docker history` and layer scan (B3) | TODO (host) |
| B2 | `JWT_SECRET` and `KEY_ENCRYPTION_SECRET` rotated for production | New values generated on the instance (`openssl rand -base64 48`), never the local ones; the production database starts empty (no copy of the local DB, since stored keys are bound to `KEY_ENCRYPTION_SECRET`). Local values stay untouched | TODO |
| B3 | Client bundle and image layers scanned for keys before every release | Release workflow runs `scan-image.sh` on both freshly built images before pushing: key-shape regex (`sk-`, `sk-ant-`, `AKIA`, GitHub tokens, PEM, JWT, live Razorpay), Dhan credential assignments, secret-looking ENV or ARG in image config and layer history, server-only strings in the client bundle. A push happens only if all pass. Local pre-check on today's build against all 10 `backend/.env` values: 0 hits | PASS (local pre-check), TODO (CI) |
| B4 | Build args carry only public values | Web image build args are `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL`, `NEXT_PUBLIC_SITE_URL`, the two search-console verification tokens (meta-tag values, public by nature) and `REQUIRE_SITE_URL`; none matches the secret-name pattern, and `scan-image.sh` fails the release if one ever does. Backend image has no build args. `ARG` secrets would show in `docker history`, so CI also fails if any `ARG` name contains KEY, SECRET, TOKEN, PIN or PASS | TODO |
| B5 | Dhan credentials only in the production secret store; none in GitHub secrets after cut-over (F5) | Owner deletes the five GitHub `DHAN_*` secrets after the SSM copies exist | OWNER |
| B6 | Logs never contain secrets | `LOG_REQUESTS=1` logs path, status, timing and IP only (DEPLOY.md, code-reviewed 29 Nov). Live: grep container logs after the smoke run for the strings of every secret (J8) | LIVE |
| B7a (Oracle host) | No cloud credentials in GitHub | Releases are pulled, not pushed: the VM verifies a cosign keyless signature made by `release.yml` on `main` of this repository, after the owner approves the `production` environment, before it starts any image. The VM's own identity (instance principal) may only read four Vault secrets, write the backup bucket and post its own metrics. | PASS by design, LIVE check after first release (a deliberately unsigned image must be refused: push an unsigned `:prod` tag to a scratch name and confirm `signature-failure`) |
| B7 | Least-privilege deploy credentials | No long-lived deploy token. GitHub OIDC role `depthwise-deploy` trusted only for `repo:yatendersingh007/depthwise:environment:production` (the deploy job runs under that GitHub environment, which needs the owner's approval) and for `job_workflow_ref` = `release.yml` on `main`, allowed `ssm:SendCommand` on one instance and the one `depthwise-deploy` document (whose parameters are pattern-checked: images must be `ghcr.io/...@sha256:<digest>`), `ssm:GetCommandInvocation`, and `s3:PutObject` on the ops bundle prefix (no SSM parameter read, no EC2 changes). The instance role may read only `/depthwise/prod*` parameters, write only `daily/*` in the backup bucket, and read the ops bundle prefix | TODO |
| B8 | Image registry pull is read-only | GHCR token `read:packages` on that one package, stored in SSM; CI pushes with the workflow `GITHUB_TOKEN` (`packages: write`, job-scoped) | TODO |

## C. Injection, headers, input handling

| ID | Requirement | How verified | Gate |
| --- | --- | --- | --- |
| C1 | CSP on pages | `frontend/src/lib/csp.ts`: `default-src 'self'`, no wildcard origins, payment hosts listed one by one, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`. Known weakness: `script-src` and `style-src` allow `'unsafe-inline'` (Next App Router bootstrap). A nonce-based policy is a Product follow-up, not a go-live blocker | PASS (with noted residual), LIVE (header present) |
| C2 | API headers | `backend/src/http/security.ts`: restrictive CSP (`default-src 'none'`), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, COOP/CORP, no `X-Powered-By`, HSTS when `NODE_ENV=production` | PASS (code), LIVE |
| C3 | Page security headers | `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` present. HSTS missing on pages (F4) | FAIL until F4 decided |
| C4 | SQL parameterisation | Audit run 1 covered all repos; no injection finding. CI grep guard: no template-literal SQL passed to `prepare`/`exec` outside migrations (to be added; today verified by the audit only) | PASS (audit), TODO (CI guard) |
| C5 | Input validation | Strict schemas on routes, 512 KB body cap, 8 KB URLs, WS frame cap 1 KB (DEPLOY.md "already enforces", unit-tested) | PASS |
| C6 | SSRF guards | `providers/netGuard.ts` (https only, no IP literals, no private, loopback, link-local or metadata addresses, DNS check at save and at connect, no redirects, size and time caps). On AWS the instance must use IMDSv2 only with hop limit 1, so a guard bypass still cannot reach instance credentials | PASS (code), TODO (IMDSv2 hop limit 1) |
| C7 | Dependency audit clean at high and above | `npm audit --omit=dev` at `f50560c`: 0 vulnerabilities. CI and `release.yml` both run the audit as a blocking step | PASS |
| C8 | CORS, CSRF origin check, WS origin allowlist derive from `FRONTEND_ORIGIN` | Preflight refuses localhost origins in production (read). Live: request with a foreign `Origin` to a state-changing route and to `/ws` is refused (J6) | PASS (preflight), LIVE |
| C9 | `/api/billing/dev-upgrade` absent | Only mounted when the context flag is set, never in production (`routes/plans.ts`, `context.ts`) | PASS (code), LIVE (404) |
| C10 | Audit run 1 follow-ups | All 26 source-confirmed findings and 12 of 22 leads were fixed on 29 Nov. Open items needing deploy facts, answered by this design: XFF spoofing on a published port (answered by tunnel plus empty security group, J5), IPv6 keying (F7), memory and bcrypt cost on the real host (measure in J7), edge caching in front of `/api/klines` (Cloudflare cache rule). Remaining leads are owner decisions already listed in the handoff | PASS, with J checks |
| C11 | Analytics does not weaken the CSP more than necessary and is not blocked | The page policy must be extended by Product for exactly these origins, listed host by host, and only when the matching id is set. GA4 (Google's CSP table): `script-src` `https://*.googletagmanager.com`; `connect-src` `https://*.google-analytics.com`, `https://*.analytics.google.com`, `https://*.googletagmanager.com`; `img-src` `https://*.google-analytics.com`, `https://*.googletagmanager.com`. Clarity (Microsoft's CSP page): `script-src` `https://www.clarity.ms`, `https://scripts.clarity.ms`; `connect-src` and `img-src` `https://*.clarity.ms`, `https://c.bing.com`. Cloudflare Web Analytics: `script-src` `https://static.cloudflareinsights.com`; the beacon posts to `/cdn-cgi/rum` on our own host, covered by `connect-src 'self'` (add `https://cloudflareinsights.com` only for a manual snippet). Not allowed: Google Signals hosts (`pagead2.googlesyndication.com`, `www.googleadservices.com`, `ad.doubleclick.net`), no wildcard beyond the vendor subdomains above, `frame-src` unchanged. Residual: the vendor wildcards are unavoidable because GA4 and Clarity pick regional hosts at run time | TODO (Product CSP change, then J11) |

## D. Transport

| ID | Requirement | How verified | Gate |
| --- | --- | --- | --- |
| D1 | TLS everywhere, HTTP redirects to HTTPS, modern TLS only | Cloudflare: Always Use HTTPS, minimum TLS 1.2, TLS 1.3 on, Automatic HTTPS Rewrites. Origin legs are inside the tunnel (encrypted) | LIVE |
| D2 | HSTS on `app.` and `api.` | Owner decision F4. Start with `max-age=604800`, raise to `31536000; includeSubDomains` after J passes, add `preload` only after the owner agrees (hard to undo) | OWNER |
| D3 | WebSockets are `wss://` only | `NEXT_PUBLIC_WS_URL` derived from an https API URL gives `wss://`; CSP `connect-src` lists the exact `wss` origin. Live: a `ws://` attempt is redirected or refused | LIVE |
| D4 | Cookies `Secure`, `HttpOnly`, `SameSite`, first-party across `app.` and `api.` | DEPLOY.md and code. Live: inspect `Set-Cookie` on sign-in (J6) | LIVE |

## E. Origin protection

| ID | Requirement | How verified | Gate |
| --- | --- | --- | --- |
| E0 (Oracle host) | Oracle equivalents of E1 to E8 | Security list `depthwise-no-ingress` has no `ingress_security_rules` (CI lint guards this) and the VCN default list is emptied; no SSH daemon (`sshd` disabled at first boot) and no SSH key in the instance; legacy metadata endpoint disabled; boot volume encrypted by Oracle at rest and in transit (`is_pv_encryption_in_transit_enabled`); `dnf-automatic` security updates; instance principal limited by one policy. Live check: from outside, `nc -z` to the public IP on 22, 80, 443, 3000 and 4000 all fail (blackbox J5) | TODO (after first apply) |
| E1 | EC2 security group has **no inbound rules** | `aws ec2 describe-security-groups` shows empty `IpPermissions`. Egress limited to 443, 53 and 123 | TODO |
| E2 | Port 4000 never public | No inbound rule (E1); compose binds `127.0.0.1:4000`; `API_BIND` stays default so the preflight warning cannot fire. Live from outside: connection to `<instance IP>:4000` times out (J5) | TODO, LIVE |
| E3 | Origin reachable only through Cloudflare | Tunnel is outbound only; no DNS record points at the instance address; the instance IP is not published anywhere. Cloudflare Access is not needed for the public app, but is required for any admin path (none exist) | TODO, LIVE |
| E4 | No SSH, no remote shell exposed | Access through SSM Session Manager (IAM-gated, logged). If a break-glass SSH rule is ever opened it is limited to the owner's `/32` and removed the same day | TODO |
| E5 | IMDSv2 required | `HttpTokens=required`, `HttpPutResponseHopLimit=1` | TODO |
| E6 | `TRUST_PROXY=1` matches the real hop count | With the tunnel, the backend's direct peer is `cloudflared`, which sets the client address Cloudflare saw as the last `X-Forwarded-For` entry. J5 sends a forged `X-Forwarded-For` and confirms the rate limiter keys on the real address | LIVE |
| E7 | EBS volumes and snapshots encrypted | `Encrypted=true` on the root and data volumes | TODO |
| E8 | OS patching | Amazon Linux 2023 with automatic security updates on (`dnf-automatic`), reboot window written in RUNBOOK.md | TODO |

## F. Backups and recovery

| ID | Requirement | How verified | Gate |
| --- | --- | --- | --- |
| F1b | Automated, encrypted, off-site database backup | systemd timer (02:10 IST) runs `backup.sh`: the shipped `backup.js` (online copy plus `integrity_check`), then `openssl smime` encrypts with the owner's PUBLIC certificate (tested round trip with 4096 bit RSA and AES-256) and uploads to the S3 bucket in ap-south-1, versioned, 35 day expiry. The private key stays with the owner, never on the server. A CloudWatch heartbeat alarm fires after 26 hours without a good backup | TODO |
| F2b | Restore tested end to end | Before go-live: restore the latest off-site file on a scratch machine (Mac or temporary instance, `DHAN_*` blank), decrypt with the owner's private key (`openssl smime -decrypt -binary -inform DER`), run `restore.js`, start on a throwaway port, check `/api/health/feeds`. Repeat monthly (RUNBOOK) | TODO |
| F3b | EBS snapshots daily, 7 kept | DLM policy | TODO |
| F4b | Secrets backup | `JWT_SECRET` and `KEY_ENCRYPTION_SECRET` are recoverable from the owner's password manager. Losing `KEY_ENCRYPTION_SECRET` makes stored exchange and AI keys unreadable | OWNER |
| F5b | Bucket is private, versioned, write-only for the instance role | Policy has `s3:PutObject` only on the backup prefix; no list, get or delete | TODO |

## G. Monitoring and alerts

| ID | Requirement | How verified | Gate |
| --- | --- | --- | --- |
| G1 | Uptime monitor on `GET /api/health/feeds` and on the home page, from outside AWS | Cloudflare health check or a free external monitor, alert to the owner's channel. 503 means database down; `degraded` is a warning | TODO |
| G2 | Error alerts | `ERROR_WEBHOOK_URL` set (crash and Dhan login failure); a test message is received | OWNER |
| G3 | Host alarms | CloudWatch: status check failed, CPU credit balance low, disk above 80%, memory above 85% (agent) to SNS | TODO |
| G4 | Dhan plan expiry | The app already logs a warning 7 days before expiry; the plan runs to 12 Dec 2026 and Main reports renewal is confirmed. Calendar reminder for the next renewal date | OWNER |
| G5 | Backup freshness alarm | `BackupSuccess` heartbeat metric alarm (26 hours without one) | TODO |

## H. Account, GitHub and release controls

| ID | Requirement | How verified | Gate |
| --- | --- | --- | --- |
| H1 | Deploy runs only from `main` after CI is green | `workflow_run` trigger on CI `completed` with `conclusion == 'success'` and `head_branch == 'main'`, plus an explicit check that the SHA is still the tip of `main`. The AWS trust policy independently accepts only the `refs/heads/main` OIDC subject, so a branch workflow cannot assume the role even if the file is edited. Branch protection is unavailable on this plan (403), so this is the enforcement | TODO |
| H2 | Third-party actions pinned by SHA, workflow permissions minimal | Release workflow: `permissions: {}` at top, per-job `id-token: write`, `contents: read`, `packages: write` only where needed | TODO |
| H3 | Dependabot alerts and security updates on; secret scanning if available | Owner switches them on in repo settings. `dependabot.yml` added for npm, Docker and Actions | OWNER |
| H4 | MFA on GitHub, AWS root and IAM users, Cloudflare; root account has no access keys | Owner confirms | OWNER |
| H5 | Cloudflare API tokens scoped | Tunnel is created with the dashboard (no API token stored). If DNS automation is wanted later, a token with Zone DNS edit on one zone only | OWNER |

## I. Application settings for production

| ID | Requirement | Gate |
| --- | --- | --- |
| I1 | `NODE_ENV=production`; preflight prints no error and, ideally, no warning. Expected warnings today: none if `KEY_ENCRYPTION_SECRET`, `TRUST_PROXY`, mail and Dhan variables are all set | TODO |
| I2 | `FRONTEND_ORIGIN=https://app.<domain>`, `PUBLIC_API_URL=https://api.<domain>`, `ALLOW_LOCALHOST_ORIGINS` unset | TODO |
| I3 | `TRUST_PROXY=1`, `API_BIND` unset, `WS_MAX_TOPICS_PER_IP=300` default kept | TODO |
| I4 | `BILLING_ENABLED` unset, `BILLING_SANDBOX` default (checkout off, "Coming soon" shown, prices hidden) | TODO |
| I5 | `DHAN_PUBLIC_FEED_LICENSED=true` only together with the five `DHAN_*` values and only after the owner confirms the cut-over; until then Dhan variables are absent and Indian symbols show the unavailable state. The local Mac must not log in afterwards (`DHAN_ENV_LOGIN` unset locally) | OWNER |
| I6 | `MAIL_PROVIDER` configured on a verified domain; a real reset mail reaches a real inbox; `console` not used | OWNER |
| I7 | Binance reachable from the instance (no 451); `binance.vision` mirrors not configured | TODO |
| I8 | `DISABLED_SOURCES`, keyed data sources (`CMC_API_KEY`, `FRED_API_KEY`, `EIA_API_KEY`, `SEC_USER_AGENT`, `COINALYZE_API_KEY`) set or knowingly left off; panels hide themselves when unset | OWNER |
| I9 | `TELEGRAM_*`: either unset, or token plus `TELEGRAM_WEBHOOK_SECRET` and the `setWebhook` call done from the deploy job | OWNER |
| I9b | The free AI answer uses its own small prepaid key (`AI_API_KEY`, auto top-up off, provider-side spend limit if offered) with `AI_FREE_MAX_TOKENS` and `AI_FREE_MONTHLY_CAP` set. Worst-case spend is the prepaid balance | OWNER |
| I10 | Google OAuth redirect `https://api.<domain>/api/auth/google/callback` registered exactly, or Google sign-in left off | OWNER |

## J. Black-box check of the live site (after go-live)

Run `business/deploy/scripts/blackbox.sh` through the manual GitHub workflow "Black-box check (live site)" (a clean runner, not the Mac, because Zscaler on this Mac terminates TLS and would distort the TLS checks). It uses `curl`, `openssl s_client`, and `nc -z` for 14 TCP connects against the one instance address. It prints PASS or FAIL per line and exits non-zero on any FAIL.

| ID | Check | Expected |
| --- | --- | --- |
| J1 | HTTP to HTTPS on both hostnames; TLS 1.0 and 1.1 refused; certificate valid and not expiring within 14 days | 301 or 308 to https; handshake failure on old TLS |
| J2 | Response headers on `/` and `/api/health`: CSP, HSTS (after D2), `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, frame protection; no `Server` version, no `X-Powered-By` | All present, none leaking |
| J3 | Every script in the home page: no `.map` URL answers 200, no `sourceMappingURL` in the body | 0 maps |
| J4 | Exposed paths on both hostnames: `/.git/HEAD`, `/.git/config`, `/.env`, `/.env.local`, `/README.md`, `/DEPLOY.md`, `/docs/`, `/business/`, `/package.json`, `/backend/`, `/api/billing/dev-upgrade` (POST), `/data/tradeview.db`, `/_next/static/../../package.json`, `/server.js` | 404 or 403, never 200 and never a stack trace |
| J5 | Open ports on the instance public address: 21, 22, 23, 25, 80, 443, 3000, 4000, 5432, 6379, 8080, 8443, 9000 and the tunnel metrics port; plus `x-forwarded-for` forgery test: ten rapid requests to a rate-limited route with a forged `X-Forwarded-For` | Every TCP connect refused or timing out; the forged header does not reset the limit |
| J6 | Cross-origin: state-changing request and `/ws` upgrade with `Origin: https://evil.example` refused; `Set-Cookie` carries `Secure; HttpOnly; SameSite`; CORS does not echo arbitrary origins | Refused / flags present |
| J7 | WebSocket held open 15 minutes through Cloudflare with the 30 s ping, subscribed to BTCUSDT; measure message rate, reconnects (expected 0), memory of the api container | No drop |
| J8 | After the run, grep container logs for the value of every production secret and for `Bearer `, `PIN`, `TOTP` | 0 matches |
| J9 | Backend error shape: unknown route, malformed JSON, oversized body | JSON 404, 400, 413; no stack, no path |
| J10 | `robots.txt` and `sitemap.xml` behave (Phase 4); API hostname answers `X-Robots-Tag: noindex` or a robots disallow | As designed |
| J11 | With the analytics ids set and consent given, a real browser loads GA4, Clarity and the Cloudflare beacon with no CSP violation in the console, and none loads before consent or after it is withdrawn | Zero blocked requests; no analytics request before consent |

Sign-off: when A to I show PASS and J shows no FAIL, Deploy reports to Main with the filled table. Until then the DNS record for `app.<domain>` points at a static maintenance page, not at the tunnel.

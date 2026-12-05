# Depthbeam production runbook (Oracle Always Free + Cloudflare Tunnel; EC2 is the paid fallback)

The product is called Depthbeam; internal names (`depthwise-*` stack, volume, images, secrets, paths) keep the old spelling on purpose, because renaming the data volume on a running host would orphan the database.

Audience: the owner, or any Claude session working for the owner. Read `HOSTING.md` for why the design is what it is and `SECURITY_CHECKLIST.md` for the gates. The first-time setup, click by click, is in `OWNER_ACTIONS.md`.

## 0. The Oracle host (default). Sections 1 to 11 below were written for the AWS fallback; this section is the Oracle version

Files: `business/deploy/oci/` (Terraform, host scripts, ops image) and `.github/workflows/release.yml` (job `promote`).

```
browser ─▶ Cloudflare ─▶ tunnel ─▶ cloudflared ─▶ web:3000 / api:4000      (same as below)
OCI Always Free VM.Standard.A1.Flex (2 OCPU, 12 GB), Oracle Linux 9, home region (Mumbai or Hyderabad)
network: security list with NO ingress rules, outbound only; no SSH daemon; no NAT gateway or load balancer
secrets: OCI Vault, four secrets, read with the VM's own identity (instance principal), written to tmpfs only
releases: PULL. The VM runs /opt/depthwise/reconcile.sh every 2 minutes. GitHub holds no Oracle credentials.
```

**Release.** CI is green on main, then Release builds and scans three images (api, web, ops bundle) and pushes them by digest. The `promote` job waits for the owner to press **Approve** (GitHub environment `production`). After approval it signs the three digests with cosign (keyless, GitHub identity) and moves their `prod` tags. Within about 2 minutes the VM pulls `:prod`, checks with cosign that the signature was made by `release.yml` on `main` of this repository, and only then installs the ops bundle, starts the images and waits for health. If the API is not healthy within two minutes it goes back to the previous images and raises the `deploy-failed` alarm; that exact combination is not retried until something new is released or a secret changes. A failed signature check never deploys and raises `signature-failure`.

**Look at it.** Console: Compute, Instances, `depthwise-prod`, **Run command** (needs the Compute Instance Run Command plugin, enabled by Terraform; output is limited to the last 1 KB). Useful one-liners: `systemctl status depthwise-reconcile.timer`, `journalctl -u depthwise-reconcile -n 40 --no-pager`, `docker ps`, `docker logs --tail 50 depthwise-api-1`. The text of a Run Command script is kept for 7 days, so never put a secret in one.

**Rollback.** Re-run the previous good Release run (Actions, Re-run all jobs, approve); it re-signs and moves `prod` back. For an emergency, in Cloudflare enable the `dark-launch` rule first.

**Secrets and settings.** Console, Identity and Security, Vault, `depthwise-prod`, Secrets. Four secrets: `depthwise-prod-env` (NAME=value lines), `depthwise-tunnel-token`, `depthwise-ghcr-read`, `depthwise-backup-cert`. Change one with **Create new secret version**. The VM sees the new version within 2 minutes and recreates the containers by itself (no command to run). A bad `depthwise-prod-env` (missing required name, a `$`, a `ALLOW_LOCALHOST_ORIGINS` line) is refused and the running version stays; the `deploy-failed` alarm tells you. To go back, set the previous version as current in the console.

**Dhan cut-over (section 6 below, with these differences).** Add the three `DHAN_*` lines and `DHAN_PUBLIC_FEED_LICENSED=true` to `depthwise-prod-env` as a new version instead of Parameter Store, and skip `apply-secrets.sh` (the timer applies it). Everything else, including the local copy never logging in again, is unchanged.

**Backups.** 02:10 IST: `backup.sh` makes an online SQLite copy, encrypts it with the owner's public certificate, uploads to Object Storage bucket `depthwise-backups` (kept 35 days by a lifecycle rule; Always Free gives 20 GB in total, so watch the size once the database grows) and notes the time. The `backup-stale` alarm fires when the last good backup is older than 26 hours. Boot volume backups: one a day, 4 kept (Always Free allows 5). Restore drill as in section 7, with `oci os object get` in Cloud Shell instead of `aws s3 cp`.

**Alarms** (e-mail from the `depthwise-alerts` topic): `memory-high`, `cpu-high`, `disk-high`, `backup-stale`, `deploy-failed`, `signature-failure`, plus the budget alert for any spend. A dead VM sends no metrics, so the Cloudflare health check (OWNER_ACTIONS G1) is the "site is down" alarm.

**Oracle-specific risks.**
- *Idle reclamation.* Oracle may reclaim an Always Free instance when, over 7 days, CPU p95 and network are both under 20% and (on A1) memory is under 20%. Depthwise is light, so it can look idle. Oracle's pages do not say that Pay As You Go removes this rule; they only say Always Free resources stay free after upgrading. The plan is to upgrade the account to Pay As You Go (card on file, nothing charged for Always Free shapes, budget alert at 1 USD equivalent), which is commonly reported to stop reclamation but is not confirmed in Oracle's own pages, so the real protection is the backups: reclamation then costs only the time to rebuild. If an instance is reclaimed: run the stack apply again, restore the newest backup (section 7).
- *No capacity at creation* ("Out of host capacity"). Run `oci/scripts/retry-apply.sh` in Cloud Shell, which re-applies every 5 minutes until it works; try the other time of day; a Pay As You Go account usually gets capacity sooner. Mumbai and Hyderabad each have one availability domain, so there is no other domain to try there.
- *Allowance cut.* Oracle's current page says 2 OCPU and 12 GB for the whole tenancy. The stack uses exactly that. If Oracle lowers it again, resize through the stack variables `ocpus` and `memory_gbs`; the app needs about 0.5 GB.
- *Transparency log.* Keyless cosign signing writes the repository and workflow name to the public Sigstore log. The code stays private; only that the signature exists is public.
- *No SSH.* Nobody can log in to the VM. Recovery is Run Command, the serial console (needs a user password, which none has) or rebuilding from the stack and a backup. That is deliberate.

## 1. The picture

```
browser ─▶ Cloudflare (TLS, HSTS, WAF, DDoS, cache) ─▶ tunnel ─▶ cloudflared ─▶ web:3000  (app.<APP_DOMAIN>)
                                                                              └▶ api:4000  (api.<APP_DOMAIN>)
EC2 t4g.small, ap-south-1, security group with no inbound rules; no SSH; shell only through Session Manager
secrets:  SSM Parameter Store /depthwise/prod/*  ─▶ /run/depthwise/app.env (tmpfs)  and  tunnel.env (cloudflared only)
data:     docker volume depthwise-data (/data: tradeview.db, dhan.lock, token file) on the encrypted root EBS
deploys:  GitHub Actions release.yml ─OIDC─▶ role depthwise-deploy ─▶ SSM document depthwise-deploy ─▶ deploy.sh
backups:  02:10 IST systemd timer ─▶ backup.sh ─▶ openssl-encrypted file ─▶ S3 (ap-south-1) ; EBS snapshots daily, 7 kept
```

Files on the host: `/opt/depthwise/{docker-compose.prod.yml,deploy.sh,fetch-secrets.sh,apply-secrets.sh,backup.sh}` (delivered by each release), `/etc/depthwise/instance.env` (non-secret settings), `/var/lib/depthwise/images.env` (current and previous image digests).

Names to remember: stack `depthwise` (CloudFormation), SSM document `depthwise-deploy`, role `depthwise-deploy`, containers `depthwise-api-1`, `depthwise-web-1`, `depthwise-cloudflared-1`, systemd units `depthwise.service` and `depthwise-backup.timer`.

## 2. Getting a shell (you rarely need one)

AWS Console, region Asia Pacific (Mumbai), Systems Manager, Session Manager, Start session, pick `depthwise-prod`. Then `sudo -i`. Everything is logged. There is no SSH key and no inbound port; do not add either. Useful commands:

```
docker ps                                        # three containers, all "healthy" or Up
docker logs --tail 100 depthwise-api-1           # api log (one JSON line per request, no query strings or bodies)
docker exec depthwise-api-1 node -e "fetch('http://127.0.0.1:4000/api/health/feeds').then(r=>r.text()).then(console.log)"
systemctl status depthwise.service depthwise-backup.timer
journalctl -u depthwise-backup.service --since yesterday
```

## 3. Routine release

Nothing to do by hand. A push to `main` runs CI. When CI is green for that push, `release.yml` runs: gate, blocking dependency audit, build both images, `scan-image.sh` on both, push by digest, upload the ops bundle, run `depthwise-deploy` on the instance, then smoke test the public URLs. A failed audit, scan, or health check stops the release before or during the switch; `deploy.sh` rolls back to the previous digests if the API is not healthy within two minutes.

Expect about two minutes without the Indian feed on every release: the old process holds the Dhan lock until it stops, the new one retries every 30 s, and Dhan allows one login per two minutes. Prefer releases outside 09:15 to 15:30 IST.

Never run `docker compose build` on the host and never copy source there.

## 4. Rollback

1. Fast, no build: Session Manager, then
   ```
   cd /opt/depthwise && cp /var/lib/depthwise/images.env.prev /var/lib/depthwise/images.env
   docker compose -f docker-compose.prod.yml --env-file /var/lib/depthwise/images.env up -d
   ```
2. Or revert the bad commit on `main`; CI and `release.yml` redeploy the previous code.
3. Database changes: migrations run on start and a database from a newer release stops an older build. If a release ran a migration and must go back, restore the pre-release backup (section 7) instead of just redeploying.

Take a manual backup before any risky release: `systemctl start depthwise-backup.service`.

## 5. Secrets and settings

All settings live in Parameter Store under `/depthwise/prod/`. Console: Systems Manager, Parameter Store. Secrets are type SecureString, plain settings may be String. The parameter name after the last `/` becomes the environment variable name.

After creating or changing any parameter, apply it:

Session Manager, then `/opt/depthwise/apply-secrets.sh`. It re-reads the parameters, recreates the containers and prints `/api/health/feeds`. A value may not contain `$`, a quote, or a newline (the script refuses).

| Rotation | How | Effect |
| --- | --- | --- |
| `JWT_SECRET` | New value, apply | Everyone is signed out. Accounts survive |
| `KEY_ENCRYPTION_SECRET` | Do not rotate casually | Stored exchange and AI keys become unreadable; users must add them again |
| `TUNNEL_TOKEN` | Cloudflare Zero Trust, Tunnels, `depthwise-prod`, refresh token; paste into the parameter; apply | A few seconds of downtime |
| GHCR read token (`/depthwise/prod-meta/GHCR_READ_TOKEN`) | Classic token with only `read:packages`, 90 day expiry. New value, no apply needed (used at next deploy) | Calendar a reminder 10 days before expiry |
| Backup certificate (`/depthwise/prod-meta/BACKUP_CERT_PEM`) | New key pair on the Mac, paste the new certificate. Keep the OLD private key for old backups | Next backup uses it |
| Provider keys (AI, mail, data sources) | Change at the provider, update the parameter, apply | None |

Never paste a secret value into a chat, a ticket, or a command line that is saved in shell history. In the console the value field is the safe place.

## 6. Dhan: the one-login rule

Only one process in the world may log in with the owner's Dhan credentials. Production takes the login only after the owner says so, and the Mac must then never log in again.

Cut-over (owner confirms first; Dhan plan renewal must be done):

1. On the Mac: make sure no Depthwise backend is running (`lsof -nP -iTCP:3100 -iTCP:4100 -sTCP:LISTEN`), then blank `DHAN_CLIENT_ID`, `DHAN_PIN` and `DHAN_TOTP_SECRET` in `backend/.env` (keep the values in the password manager). In this codebase the login happens whenever those three are set; there is no separate switch. The saved token file `backend/data/dhan-owner-token.json` is stale after production logs in and may stay.
2. Wait two minutes (Dhan allows one login per two minutes).
3. Create the parameters `DHAN_CLIENT_ID`, `DHAN_PIN`, `DHAN_TOTP_SECRET` (SecureString), `DHAN_PUBLIC_FEED_LICENSED=true` and `DHAN_OWNER_EMAILS` (String), then run `/opt/depthwise/apply-secrets.sh`.
4. Check: `https://api.<APP_DOMAIN>/api/health/feeds` shows `dhan.lock: "held"` and no `error`; `docker logs depthwise-api-1 | grep "dhan owner login"` says "now held by this process".
5. After steps 3 and 4 work, delete the five `DHAN_*` GitHub Actions secrets (no workflow reads them).

To stop the production feed: delete or blank those parameters and run `apply-secrets.sh`. The Dhan plan warning is logged 7 days before expiry; the current plan ends 12 Dec 2026 and the owner has said it will be renewed.

If the log says "NOT held ... retrying every 30 s", another process (usually a leftover local backend) holds a login. Find and stop it; production picks the login up within 30 s of the old process exiting.

## 7. Backups and restore

Nightly at 02:10 IST: `backup.sh` makes an online copy with `integrity_check`, encrypts it with the owner's certificate, uploads to `s3://<BackupBucket>/daily/<date>/`, verifies the object, and sends a CloudWatch heartbeat. No heartbeat for 26 hours raises an alarm e-mail. S3 keeps 35 days; EBS snapshots keep 7 days.

Restore drill (do it once before go-live and then monthly; never on the production instance, never with `DHAN_*` set):

1. Download the newest object from S3 (console, Download).
2. On the Mac: `openssl smime -decrypt -binary -inform DER -inkey ~/Documents/depthwise-keys/depthwise-backup-private.pem -in <file>.enc -out restored.db`
3. Scratch copy of the repo build: `DATA_DIR=$(mktemp -d)`, copy `restored.db` to `$DATA_DIR/tradeview.db`, `npm run restore -w backend -- restored.db` (or start on throwaway ports 3104/4104 with every `DHAN_*` blank), then `curl localhost:4104/health`.
4. Record the date and result at the bottom of this file.

Real restore on the instance: Session Manager, `docker compose -f docker-compose.prod.yml --env-file /var/lib/depthwise/images.env stop api`, copy the decrypted file into the volume, `docker run --rm -v depthwise-data:/data -v /tmp:/in <api image> node backend/dist/scripts/restore.js /in/restored.db` as user `node`, start `api`. The restore script keeps the old database as `tradeview.db.pre-restore-<stamp>`.

Whole-instance loss: the EBS volume is kept on termination protection and snapshotted daily. Recover by creating a volume from the newest snapshot (console, EC2, Snapshots, Create volume) and attaching it to a replacement instance made with the same stack, or by re-creating the stack, running a release, and restoring the newest S3 backup into `/data`.

## 8. Alarms and what to do

All alarms mail the `AlarmEmail` address.

| Alarm | Meaning | First action |
| --- | --- | --- |
| StatusAlarm | EC2 status check failing (host or OS) | Console, EC2, reboot; if it stays red for 15 min, replace from snapshot |
| CpuCreditAlarm | Burstable credits under 20 | Check `docker stats`; if it is steady load, change `InstanceType` to `t4g.medium` (stack update, brief stop) |
| MemAlarm | Memory above 85% | `docker stats --no-stream`; look for a leak in the api log; consider a larger type |
| DiskAlarm | Root above 80% | `docker system df`; the candle cache is capped (`CANDLE_CACHE_MAX_ROWS`); grow the volume in the console if needed |
| BackupFreshnessAlarm | No good backup for 26 h | `journalctl -u depthwise-backup.service`; run it by hand |

The external uptime monitor (Cloudflare health check or a free service on `https://api.<APP_DOMAIN>/api/health/feeds` and the home page) is configured in `OWNER_ACTIONS.md`. 503 means the database is down; a body with `"status":"degraded"` means Binance is unreachable or Dhan has an error.

## 9. Emergency switches

| Need | Switch |
| --- | --- |
| Take the whole site dark immediately | Cloudflare, Security, WAF, Custom rules, enable the rule `dark-launch` (block everyone but the owner's addresses). No deploy needed; undo by disabling it |
| Stop one data source (licence, outage) | Parameter `DISABLED_SOURCES` (for example `cmc,gdelt`, or `binance`), apply |
| Stop paid features | `BILLING_ENABLED` stays unset (off) |
| Suspected key leak | Rotate that key at the provider first, then update the parameter, then apply. If `JWT_SECRET` may have leaked, rotate it too |
| Binance answers 451 from this instance | AWS Mumbai range is blocked for the feed: move the stack to ap-southeast-1 (Singapore) by creating the stack there, then restore the newest backup |

## 10. Patching and housekeeping

- OS security updates install automatically (`dnf-automatic`, security only). Reboot monthly in a quiet window: Session Manager, `needs-restarting -r`, then `reboot`; services come back through systemd (`depthwise.service` fetches secrets, then starts the stack). Expect two minutes without the Indian feed.
- Container base images: Dependabot proposes Node image bumps; merge after CI is green and the next release picks them up.
- Pinned by hand: `cloudflared` (`CloudflaredImage` stack parameter, currently 2026.12.0) and Docker Compose (`ComposeVersion`). Check quarterly; update through a stack update and `apply-secrets.sh`.
- Cost: AWS Budgets alert is set in `OWNER_ACTIONS.md`. Data transfer out is the only line that grows with use.
- Dependabot alerts and the blocking audit in `release.yml` are the early warning for vulnerable packages.

## 11. Drill log

| Date | What | Result | By |
| --- | --- | --- | --- |
| | Restore drill before go-live | | |
| | Black-box check after go-live | | |

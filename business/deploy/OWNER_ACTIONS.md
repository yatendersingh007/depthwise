# Owner actions to take Depthwise live

One list, in order. Everything here needs you because it creates an account, enters payment details, buys something, logs in, changes DNS, or goes live. Deploy (session 4) and the other Claude sessions will not do any of it for you. Labels in the AWS, Cloudflare and GitHub consoles move around now and then; if a button is named slightly differently, pick the one that matches the meaning.

Rules for the whole list: never paste a password, token, key or TOTP secret into a chat with any Claude session. Secrets are typed or pasted only into the console field named in the step. Use the same e-mail for AWS and Cloudflare only if it is a mailbox you control (not a shared one).

Two names used below: `DOMAIN` is the registrable domain you choose after the rename (for example `example.com`), so the site is `https://app.DOMAIN` and the API is `https://api.DOMAIN`. `<repo>` is github.com/yatendersingh007/depthwise.

Time: about 2 to 3 hours in total, mostly waiting for verification e-mails. Money: about 22 USD a month (about Rs 1,900 plus GST) plus the domain (about 10 to 15 USD a year).

## Part A: before anything else (decisions)

| # | Action | Why |
| --- | --- | --- |
| A1 | Finish the product name decision (the `depthwise.net` clash). No domain is bought until you have a name | The domain, the e-mail sender, the Google OAuth redirect and the Paddle and Razorpay settings all use it |
| A2 | Tell Main the final name and `DOMAIN` | Product and Marketing will rename the app, and the release workflow reads `DOMAIN` from a variable |
| A3 | Decide who reads alarm e-mails (one mailbox) | Used in step C5 and G1 |

## Part B: accounts (payment gate)

### B1. AWS account (about 20 minutes, needs a card and a phone)

1. Go to aws.amazon.com, press **Create an AWS account**. Enter your e-mail, an account name (for example `depthwise`), then verify the e-mail code.
2. Choose a strong password (store it in your password manager).
3. Account type **Personal** or **Business** as you prefer. Enter name, address and phone. A phone verification follows.
4. Add a payment card (an Indian card works; AWS India bills in INR with a GST invoice). Complete any bank 3-D Secure prompt.
5. Choose the **Basic support, free** plan.
6. Sign in to the console with the **root user**. Top right, set the region to **Asia Pacific (Mumbai) ap-south-1** and keep it there for everything.
7. **Turn on MFA for root** (do this before anything else): top right account name, **Security credentials**, **Multi-factor authentication (MFA)**, **Assign MFA device**, authenticator app, scan, enter two codes.
8. **Billing alarm**: search **Budgets**, **Create budget**, **Customize (advanced)**, **Cost budget**, monthly, amount **35 USD**, add alert thresholds at 80% of actual and 100% of forecast, to your alarm e-mail. Also in **Billing preferences** switch on **Receive Billing Alerts** and **Free Tier usage alerts**.
9. **Daily-use user (do not work as root)**: search **IAM**, **Users**, **Create user** named `owner`, tick **Provide user access to the AWS Management Console**, set a password, **Attach policies directly**, choose `AdministratorAccess`. After creating, open the user, **Security credentials**, **Assign MFA device**. Sign out of root and sign in as `owner` from now on (use the account sign-in URL shown on the IAM dashboard). Create no access keys for either user.

### B2. Cloudflare account (about 10 minutes)

1. dash.cloudflare.com, **Sign up** with your e-mail, verify it.
2. Profile (top right), **Authentication**, turn on **Two-factor authentication** (authenticator app) and save the recovery codes.
3. Open **Zero Trust** (left menu). On first use it asks for a team name (anything, for example `depthwise`) and a plan: choose **Free** (it may ask for a card; you are not charged on Free).

### B3. Domain (payment gate, after A1)

Easiest: Cloudflare dashboard, **Domain Registration**, **Register Domains**, search `DOMAIN`, buy (sold at cost; the domain is added to your account automatically with Cloudflare DNS). If you buy elsewhere: Cloudflare **Add a domain**, choose the Free plan, then in the registrar replace the nameservers with the two Cloudflare gives you; wait until Cloudflare shows **Active**. Turn on **Auto-renew** and registrar lock.

## Part C: create the AWS stack (about 15 minutes)

1. Sign in as `owner`, region **Mumbai**. Search **CloudFormation**, **Create stack**, **With new resources**, **Upload a template file**, choose `business/deploy/ec2/depthwise-stack.yaml` from the repo (the Mac has it at `~/my-project/tradeview/business/deploy/ec2/`). **Next**.
2. Stack name `depthwise`. Parameters: `AlarmEmail` = your alarm mailbox, `RegistryUser` = `yatendersingh007`. Leave the others as they are (`t4g.small`, 30 GiB, the Arm AMI). If this AWS account already has a GitHub OIDC provider (unlikely for a new account) set `CreateGitHubOidcProvider` to false and paste its ARN. **Next**.
3. On the options page keep the defaults. On the review page tick **I acknowledge that AWS CloudFormation might create IAM resources with custom names**. **Submit**.
4. Wait for `CREATE_COMPLETE` (about 5 minutes). If it fails, press **Events**, copy the first red message and give it to Deploy.
5. Open your alarm mailbox and press **Confirm subscription** in the AWS message.
6. Open the stack's **Outputs** tab and note `InstanceId`, `DeployRoleArn`, `OpsBucketName`, `PublicIp` (none of these is secret; do not publish `PublicIp`).

If the stack gives an error that `t4g.small` is not available in the zone, update the stack with `InstanceType` = `t3.small` and `AmiSsmPath` = `/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64`, and later set the GitHub variable `IMAGE_PLATFORM` to `linux/amd64`.

## Part D: Cloudflare tunnel (about 15 minutes)

1. Zero Trust, **Networks**, **Tunnels**, **Create a tunnel**, **Cloudflared**, name `depthwise-prod`, **Save tunnel**.
2. On the install page you see a command containing a long token after `--token`. **Do not run the command anywhere.** Copy only the token (the long string) and keep the page open until step E4 is done, or copy it to your password manager. Treat it like a password.
3. Press **Next**. Do not add public hostnames yet (they go live in Part J). Save.
4. Left menu, **Settings**, in your domain: **SSL/TLS**, **Overview**, set encryption mode **Full (strict)**. **Edge Certificates**: **Always Use HTTPS** on, **Minimum TLS Version** `TLS 1.2`, **TLS 1.3** on, **Automatic HTTPS Rewrites** on.
5. **Dark-launch rule** (keeps the site invisible to everyone but you until go-live): domain, **Security**, **WAF**, **Custom rules**, **Create rule**. Name `dark-launch`. Expression (use the editor): `(http.host in {"app.DOMAIN" "api.DOMAIN"}) and not (ip.src in {YOUR.IP.1 YOUR.IP.2})` with your own addresses (search "what is my IP" from each place you will test; your office and home differ). Action **Block**. Deploy. Leave it enabled.
6. **Block sensitive paths** (second layer): another custom rule `block-sensitive-paths`, expression `(http.request.uri.path contains "/.git") or (http.request.uri.path contains "/.env") or (http.request.uri.path.extension in {"map" "sql" "db" "sqlite" "bak"})`, action **Block**.
7. **Managed rules**: **Security**, **WAF**, **Managed rules**, turn on **Cloudflare Managed Ruleset** (free) if it is not on already.
8. **Cache rule for candle history**: **Caching**, **Cache Rules**, **Create rule**, name `klines`, expression `(http.host eq "api.DOMAIN") and (starts_with(http.request.uri.path, "/api/klines"))`, **Eligible for cache**, Edge TTL **Use cache-control header if present, bypass cache if not**. Save.
9. **Network** (domain settings), confirm **WebSockets** is on (it is by default).
10. **HSTS**: domain, **SSL/TLS**, **Edge Certificates**, **HSTS**, **Enable**, max-age **1 week**, **Include subdomains** on, **Preload off**, **No-Sniff header** on. (After the black-box run passes, come back and raise max-age to 12 months; never turn Preload on.)

## Part E: secrets in AWS (about 30 minutes)

Make the secret values on your Mac in Terminal, copy each into the AWS field, then clear the clipboard. Region Mumbai, **Systems Manager**, **Parameter Store**, **Create parameter**. For every row: Tier **Standard**, Type as listed, KMS key **alias/aws/ssm** for SecureString, Value as listed.

E1. Generate the two core secrets (Terminal on the Mac), one at a time, copy the output, never save it in a file:

```
openssl rand -base64 48 | tr -d '\n' | tr '+/=' 'AB_' ; echo
```
(That form avoids characters that need escaping.) Run it twice, once for each.

E2. Parameters (the full name starts with `/depthwise/prod/`):

| Name | Type | Value |
| --- | --- | --- |
| `JWT_SECRET` | SecureString | first generated value |
| `KEY_ENCRYPTION_SECRET` | SecureString | second generated value. Also store it in your password manager: losing it makes saved exchange and AI keys unreadable |
| `TUNNEL_TOKEN` | SecureString | the token from D2 |
| `FRONTEND_ORIGIN` | String | `https://app.DOMAIN` |
| `PUBLIC_API_URL` | String | `https://api.DOMAIN`. This must be the real public API address, never localhost: the server builds the OpenRouter connect callback, the Google sign-in redirect and payment webhook addresses from it, and a production start refuses a localhost value |
| `ERROR_WEBHOOK_URL` | SecureString | a Telegram or Slack webhook that accepts a JSON POST (see E4) |
| `AI_PROVIDER` | String | the provider of the free-answer key (see E2b; Main confirms the value) |
| `AI_MODEL` | String | a Flash-class (cheap, fast) model of that provider. Main confirms the exact id; `zai-org/glm-5.3` in older notes is a placeholder |
| `AI_API_KEY` | SecureString | a NEW key made only for this (see E2b) |
| `AI_FREE_MAX_TOKENS` | String | the cap per free answer, value from Product (Main passes it on) |
| `AI_FREE_MONTHLY_CAP` | String | the monthly cap on free answers, value from Product (Main passes it on) |
| `MAIL_PROVIDER` | String | `resend` |
| `MAIL_FROM` | String | `Name <no-reply@DOMAIN>` (a sender on a domain verified at Resend, see E5) |
| `MAIL_API_KEY` | SecureString | Resend API key |
| `SEC_USER_AGENT` | String | `AppName you@yourdomain` (the SEC wants a name and a contact) |
| `CMC_API_KEY`, `FRED_API_KEY`, `EIA_API_KEY`, `COINALYZE_API_KEY` | SecureString | optional; each data panel stays hidden until its key exists |

Do not create `BILLING_ENABLED`, `BILLING_SANDBOX`, `ALLOW_LOCALHOST_ORIGINS`, or any `DHAN_*` now. Dhan is added only at the cut-over (Part K). Do not create Telegram parameters unless you want Telegram alerts (then `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` and the `setWebhook` step from `DEPLOY.md` are needed; ask Deploy).

E2b. The free AI answer key (a separate, small, prepaid key; this is what limits the worst-case bill):

1. In the AI provider's dashboard create a **new** API key named `depthwise-free`. Do not reuse any key you use elsewhere or have given to anyone.
2. Add a small prepaid balance (a few dollars is plenty to start).
3. Turn **auto top-up / auto-recharge OFF**. If the provider offers a per-key or monthly spend limit, set it too.
4. Paste the key into `AI_API_KEY` (E2). When the balance runs out, the free answer simply stops until you top up; nothing else is affected.
5. Put a calendar reminder to check the balance weekly in the first month.

E3. Two more parameters under the other path `/depthwise/prod-meta/`:

| Name | Type | Value |
| --- | --- | --- |
| `GHCR_READ_TOKEN` | SecureString | a GitHub classic token with only `read:packages` (see F2) |
| `BACKUP_CERT_PEM` | String | the public backup certificate (see E6) |

E4. Alert webhook: for Telegram create a bot with @BotFather and use a small relay, or simply use a Slack incoming webhook (Slack, **Apps**, **Incoming Webhooks**). If you do not want either now, leave `ERROR_WEBHOOK_URL` out; Deploy will list it as an open item, not a blocker.

E5. Mail: resend.com, sign up, **Domains**, **Add domain** `DOMAIN`, add the DNS records it shows in Cloudflare DNS (type, name and value exactly as given; leave the orange proxy cloud off for these mail records), press **Verify**, then **API Keys**, **Create** a sending-only key. Free tier is enough to start.

E6. Backup key pair (Mac Terminal):

```
mkdir -p ~/Documents/depthwise-keys && chmod 700 ~/Documents/depthwise-keys && cd ~/Documents/depthwise-keys
openssl req -x509 -newkey rsa:4096 -nodes -keyout depthwise-backup-private.pem -out depthwise-backup-cert.pem -days 7300 -subj "/CN=depthwise-backup"
chmod 600 depthwise-backup-private.pem
cat depthwise-backup-cert.pem
```
Copy the whole `-----BEGIN CERTIFICATE-----` block into `BACKUP_CERT_PEM`. Store `depthwise-backup-private.pem` in your password manager as an attachment and on an offline USB stick. Never put it in the repo, in AWS, or in a chat. Without it no backup can be read.

## Part F: GitHub settings (about 20 minutes)

F1. Repository variables (not secrets): `<repo>` **Settings**, **Secrets and variables**, **Actions**, **Variables** tab, **New repository variable**. Add: `AWS_ROLE_ARN` (stack output `DeployRoleArn`), `INSTANCE_ID`, `OPS_BUCKET` (stack output `OpsBucketName`), `APP_DOMAIN` = `DOMAIN`, and (only for a t3 instance) `IMAGE_PLATFORM` = `linux/amd64`. Optional now, needed for the search work later (Phase 4): `SITE_URL` (the canonical address, default `https://app.DOMAIN`), `GOOGLE_SITE_VERIFICATION` and `BING_SITE_VERIFICATION` (the verification tokens Google Search Console and Bing Webmaster Tools show you; they are public meta-tag values, not secrets). The release build sets `REQUIRE_SITE_URL=1`, so it refuses to build a web image without a site address.

F2. GHCR read token: GitHub, your avatar, **Settings**, **Developer settings**, **Personal access tokens**, **Tokens (classic)**, **Generate new token (classic)**, name `depthwise-ghcr-read`, expiration **90 days**, tick **only** `read:packages`. Copy it straight into the AWS field `GHCR_READ_TOKEN` (E3). Put a calendar reminder 10 days before it expires.

F3. **Dependabot**: `<repo>` **Settings**, **Code security**, turn on **Dependabot alerts** and **Dependabot security updates**. (`dependabot.yml` for version updates is already in the repo.) Turn on **Secret scanning** if it is offered for private repos on your plan.

F4. **Actions permissions**: **Settings**, **Actions**, **General**: Workflow permissions **Read repository contents** (not read and write), keep **Allow GitHub Actions to create and approve pull requests** off.

F5. **MFA** on your GitHub account if it is not on already (Settings, Password and authentication).

F6. **Delete the five `DHAN_*` Actions secrets**, but only after Part K step 3 works (Settings, Secrets and variables, Actions, Secrets, bin icon next to `DHAN_API_KEY`, `DHAN_API_SECRET`, `DHAN_CLIENT_ID`, `DHAN_PIN`, `DHAN_TOTP_SECRET`). Nothing reads them.

## Part G: monitoring (about 10 minutes)

G1. Uptime: Cloudflare dashboard, domain, **Traffic**, **Health Checks**, **Create** (free plan has one): address `api.DOMAIN`, path `/api/health/feeds`, HTTPS, expected code 200, notify your alarm mailbox. Alternatively use any free external uptime service on the same URL and on `https://app.DOMAIN/`.

G2. Calendar: Dhan plan end date, GHCR token expiry, monthly restore drill, quarterly `cloudflared` check.

## Part H: first deploy (needs your OK to push)

1. Main will tell you when the infrastructure files may be pushed to `main` (pushing is outward-facing, so it waits for you). After the push, CI runs; when it is green, **Release** runs by itself, builds, scans, pushes, deploys. Watch it on `<repo>` **Actions**.
2. The first release stops at the gate with a notice until the variables from F1 exist. Add them and push any small commit (or ask Main to).
3. If Release fails, open the failed step and copy its message to Deploy (never any token).

## Part I: pre-go-live checks (Deploy does these; you approve)

- Restore drill (RUNBOOK section 7) passes.
- `SECURITY_CHECKLIST.md` sections A to I all PASS (the `ws` update and `productionBrowserSourceMaps: false` from Product must be in).
- From the Session Manager shell, Binance answers without 451: `curl -s -o /dev/null -w '%{http_code}' https://api.binance.com/api/v3/ping` prints `200`.

To open a Session Manager shell: AWS console, Mumbai, **Systems Manager**, **Session Manager**, **Start session**, `depthwise-prod`, **Start session**, then `sudo -i`.

## Part J: go-live (your decision, with Main's clearance)

1. Zero Trust, **Networks**, **Tunnels**, `depthwise-prod`, **Configure**, **Public Hostname**, **Add a public hostname**:
   - Subdomain `app`, domain `DOMAIN`, Service type **HTTP**, URL `web:3000`. Save.
   - Subdomain `api`, domain `DOMAIN`, Service type **HTTP**, URL `api:4000`. Save.
   Cloudflare creates the two DNS records itself (orange cloud on). This is the DNS change. The tunnel shows **Healthy** when the instance is connected.
2. While the `dark-launch` rule is still on, open `https://app.DOMAIN` from one of your allowed addresses and click through: chart, sign-up, sign-in, password-reset mail arrives.
3. When happy, **disable** the `dark-launch` rule (WAF, Custom rules, toggle off). The site is public from this moment.
4. Run the black-box check: `<repo>` **Actions**, **Black-box check (live site)**, **Run workflow**, `instance_ip` = the stack output `PublicIp`, `ws_minutes` = `15`. Every line must PASS. If any FAIL, enable `dark-launch` again and send the failed lines to Deploy.
5. When it passes: Cloudflare HSTS max-age to **12 months** (D10), and tell Main.
6. Kill switch at any time: enable `dark-launch` again.

## Part K: Indian market feed cut-over (only after you confirm, plan renewed)

Follow RUNBOOK section 6 exactly. In short: stop any local Depthwise backend, blank the three `DHAN_*` values in `~/my-project/tradeview/backend/.env`, wait two minutes, create the `DHAN_*` parameters and `DHAN_PUBLIC_FEED_LICENSED=true` in Parameter Store, run `/opt/depthwise/apply-secrets.sh` in a Session Manager shell, check `https://api.DOMAIN/api/health/feeds`, then do F6.

## Part L: later (not needed for launch)

- Google sign-in: a redirect URI `https://api.DOMAIN/api/auth/google/callback` must be registered at Google, and the client id and secret go in Parameter Store.
- Payments stay off (`BILLING_ENABLED` unset) until Binance's written permission is on file.
- Search engine and AI visibility (Phase 4) needs account verification at Google Search Console and Bing Webmaster Tools; Deploy will send those steps after go-live.

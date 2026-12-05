# Owner actions to take Depthbeam live

One list, in order. Everything here needs you because it creates an account, enters payment details, buys something, logs in, changes DNS, or goes live. Deploy (session 4) and the other Claude sessions will not do any of it for you. Labels in the Oracle, Cloudflare and GitHub consoles move around now and then; if a button is named slightly differently, pick the one that matches the meaning.

Rules for the whole list: never paste a password, token, key or TOTP secret into a chat with any Claude session. Secrets are typed or pasted only into the console field named in the step. Use the same e-mail for Oracle and Cloudflare only if it is a mailbox you control (not a shared one).

The product is called Depthbeam and the domain is `depthbeam.com`, so the site is `https://app.depthbeam.com` and the API is `https://api.depthbeam.com`. Only this one domain is bought for now (no extra redirect domains). `<repo>` is github.com/yatendersingh007/depthwise. Internal names keep their old spelling on purpose (the repository, the CloudFormation stack `depthwise`, the role and SSM document `depthwise-deploy`, the tunnel `depthwise-prod`, the parameter path `/depthwise/prod/`, the container and image names), because renaming them adds risk and nobody sees them. Only what visitors see uses the product name.

Time: about 2 to 3 hours in total, mostly waiting for verification e-mails. Money: hosting is Rs 0 (Oracle Always Free). The only costs are the domain `depthbeam.com` (about 10 to 12 USD a year, about Rs 1,000) and the free-answer key at Novita (about 5 USD prepaid). If Oracle will not give a free machine, the paid fallback is AWS at about 18 to 19 USD a month (appendix at the end).

## Part A: before anything else (decisions)

| # | Action | Why |
| --- | --- | --- |
| A1 | The name Depthbeam and the domain `depthbeam.com` are decided (Main, 5 Dec). Check that the name is free to use before buying anything (the lawyer's screen, A1b) | The domain, the e-mail sender, the Google OAuth redirect and the Paddle and Razorpay settings all use it |
| A1b | Buy the domains (B3) **only after the lawyer's trademark screen on the final name is back and clear** | A bought domain cannot be returned, and a name change after go-live means redoing the e-mail sender, Google sign-in, payment settings and search listings. Nothing before Part B3 needs the domain, so the rest of the list can go ahead |
| A2 | Nothing to send: the release workflow reads the domain from the `APP_DOMAIN` variable (F1), set to `depthbeam.com` | Product and Marketing rename the app |
| A3 | Decide who reads alarm e-mails (one mailbox) | Used in step C5 and G1 |

## Part B: accounts (payment gate)

### B1. Oracle Cloud account (about 20 minutes, needs a card and a phone)

Hosting is Oracle's Always Free tier: no hosting charge. The card is for identity checks and for the Pay As You Go upgrade in step 6; nothing is billed while only Always Free resources are used.

1. Go to oracle.com/cloud/free, press **Start for free**. Enter your e-mail, country India, name. Verify the e-mail.
2. **Home region**: choose **India West (Mumbai)**. It cannot be changed later, and Always Free VMs can only be created in the home region. (Hyderabad is the second choice; pick it only if Mumbai is not offered.)
3. Add the card. Oracle makes a small temporary authorisation to check it (Oracle's pages I could read do not state the amount; it is released, not billed). A debit or credit card enabled for online international payments works; prepaid and virtual cards are often refused. Complete any bank prompt.
4. Wait for the "account is ready" e-mail (a few minutes, sometimes up to a day), then sign in at cloud.oracle.com with your tenancy name and choose the **Default** identity domain.
5. **Turn on MFA** for your user: top right profile icon, your user name, **Enable multi-factor authentication**, authenticator app.
6. **Upgrade to Pay As You Go** (recommended): menu, **Billing and cost management**, **Upgrade and manage payment**, **Upgrade your account**. Oracle states that Always Free resources stay free after upgrading and that only usage above the Always Free limits is charged. Reasons to do it: Always Free instances can be reclaimed when idle, and upgraded accounts are commonly reported to get Ampere capacity more easily and to be safer from reclamation (Oracle's pages do not promise either, so backups still matter). The stack creates a budget alert that mails you at any spend.
7. Do not create anything else by hand in the console. The stack in Part C creates it all.

### B2. Cloudflare account (about 10 minutes)

1. dash.cloudflare.com, **Sign up** with your e-mail, verify it.
2. Profile (top right), **Authentication**, turn on **Two-factor authentication** (authenticator app) and save the recovery codes.
3. Open **Zero Trust** (left menu). On first use it asks for a team name (anything, for example `depthwise`) and a plan: choose **Free** (it may ask for a card; you are not charged on Free).

### B3. Domain (payment gate, after A1)

Buy `depthbeam.com` only after step A1b, and no other domain for now. Where to buy:

- Easiest is Cloudflare: dashboard, **Domain Registration**, **Register Domains**, search the name, buy (sold at cost; the domain joins your account with Cloudflare DNS already set). Cloudflare does not sell every ending. If the search says an ending is not available there, buy it at another registrar that lets you change nameservers, then in Cloudflare choose **Add a domain**, pick the Free plan, and in the registrar replace the nameservers with the two Cloudflare shows. Wait until Cloudflare says **Active**.
- Turn on **Auto-renew** and the registrar lock, use two-factor on the registrar account, and use a mailbox you control as the registrant contact.
- Budget: a `.com` is roughly 10 to 12 USD a year (about Rs 950). Check the price at checkout, because first-year promotions at other registrars renew higher.

## Part C: create the Oracle host (about 20 minutes, plus capacity retries)

1. On the Mac, in Terminal (the repo is `~/my-project/tradeview`; do this after Main has pushed the Oracle files):
   ```
   cd ~/my-project/tradeview/business/deploy && zip -qr ~/Downloads/depthwise-oci.zip oci -x 'oci/terraform/.terraform/*'
   ```
2. Oracle console, menu, **Developer services**, **Resource Manager**, **Stacks**, **Create stack**. Choose **My configuration**, **.Zip file**, upload `depthwise-oci.zip`. In **Working directory** pick `oci/terraform`. Name `depthwise`, any compartment (the root is fine), **Next**.
3. Variables: `alarm_email` = your alarm mailbox; `region` = your home region id (`ap-mumbai-1`); `budget_amount` = `85` if your account bills in rupees, `1` if in dollars (it should alert at the first rupee or cent of spend). Leave the rest. `tenancy_ocid` fills itself. **Next**, **Create**.
4. On the stack page press **Plan**, wait for **Succeeded**, then **Apply**. It takes about 5 to 10 minutes.
5. If Apply fails with **Out of host capacity** (common for free Arm machines): open **Cloud Shell** (the terminal icon top right), use the gear menu, **Upload**, choose `business/deploy/oci/scripts/retry-apply.sh`, then run `bash retry-apply.sh <stack OCID> 5` (the stack OCID is on the stack page, **Copy**). It re-applies every 5 minutes until it works; leave the tab open. If a whole day passes, tell Main: the fallback is the AWS stack, about 18 USD a month.
6. When Apply succeeds, open the **Outputs** and note `vault_id`. Nothing in them is secret.
7. Open the alarm mailbox and press **Confirm subscription** in the Oracle message.

## Part D: Cloudflare tunnel (about 15 minutes)

1. Zero Trust, **Networks**, **Tunnels**, **Create a tunnel**, **Cloudflared**, name `depthwise-prod`, **Save tunnel**.
2. On the install page you see a command containing a long token after `--token`. **Do not run the command anywhere.** Copy only the token (the long string) and keep the page open until step E4 is done, or copy it to your password manager. Treat it like a password.
3. Press **Next**. Do not add public hostnames yet (they go live in Part J). Save.
4. Left menu, **Settings**, in your domain: **SSL/TLS**, **Overview**, set encryption mode **Full (strict)**. **Edge Certificates**: **Always Use HTTPS** on, **Minimum TLS Version** `TLS 1.2`, **TLS 1.3** on, **Automatic HTTPS Rewrites** on.
5. **Dark-launch rule** (keeps the site invisible to everyone but you until go-live): domain, **Security**, **WAF**, **Custom rules**, **Create rule**. Name `dark-launch`. Expression (use the editor): `(http.host in {"app.depthbeam.com" "api.depthbeam.com"}) and not (ip.src in {YOUR.IP.1 YOUR.IP.2})` with your own addresses (search "what is my IP" from each place you will test; your office and home differ). Action **Block**. Deploy. Leave it enabled.
6. **Block sensitive paths** (second layer): another custom rule `block-sensitive-paths`, expression `(http.request.uri.path contains "/.git") or (http.request.uri.path contains "/.env") or (http.request.uri.path.extension in {"map" "sql" "db" "sqlite" "bak"})`, action **Block**.
   Add a third custom rule `block-admin`: expression `(http.host eq "api.depthbeam.com") and starts_with(http.request.uri.path, "/api/admin/")`, action **Block**. The admin and funnel endpoints are protected by a token, but they are meant to be called from the instance or by you through Session Manager, never from the open internet.
   None of these custom rules touch analytics: GA4, Clarity and the Cloudflare script load from the vendors' own hosts (not behind your zone), and the Cloudflare beacon posts to `/cdn-cgi/rum` on your host, which contains none of the blocked strings or extensions. While `dark-launch` is on, only your own addresses reach the site at all, so analytics sees you and nobody else; that is expected.
7. **Managed rules**: **Security**, **WAF**, **Managed rules**, turn on **Cloudflare Managed Ruleset** (free) if it is not on already.
8. **Cache rule for candle history**: **Caching**, **Cache Rules**, **Create rule**, name `klines`, expression `(http.host eq "api.depthbeam.com") and (starts_with(http.request.uri.path, "/api/klines"))`, **Eligible for cache**, Edge TTL **Use cache-control header if present, bypass cache if not**. Save.
9. **Network** (domain settings), confirm **WebSockets** is on (it is by default).
10. **HSTS**: domain, **SSL/TLS**, **Edge Certificates**, **HSTS**, **Enable**, max-age **1 week**, **Include subdomains** on, **Preload off**, **No-Sniff header** on. (After the black-box run passes, come back and raise max-age to 12 months; never turn Preload on.)

### D-redirects. Send the bare name to the app (after the zone is Active)

Cloudflare applies redirect rules only to traffic it proxies, so the bare domain needs a placeholder DNS record. Skip this block if the bare `depthbeam.com` does not need to open the app.

1. In the `depthbeam.com` zone, **DNS**, **Records**, **Add record**: type `A`, name `@`, IPv4 `192.0.2.1` (a reserved address that nothing uses), **Proxy status: Proxied (orange cloud)**. Add a second record named `www`, same type and address, proxied. This does not touch the `app` and `api` records Part J creates.
2. **Rules**, **Redirect Rules**, **Create rule**, name `apex-to-app`, **Custom filter expression** `(http.host in {"depthbeam.com" "www.depthbeam.com"})`, then **Dynamic**: Expression `concat("https://app.depthbeam.com", http.request.uri.path)`, status **301**, tick **Preserve query string**. Deploy. Remove it when a marketing site takes over the bare domain (Marketing will say).
3. Check with `curl -sI https://depthbeam.com/markets`: the answer is `301` and `location: https://app.depthbeam.com/markets`.

## Part E: secrets in OCI Vault (about 30 minutes)

Make the secret values on your Mac in Terminal, copy each into the Oracle field, then clear the clipboard. The stack already created four secrets in the Vault, each holding the placeholder `REPLACE_ME`. To fill one: menu, **Identity and security**, **Vault**, `depthwise-prod`, **Secrets**, the secret name, **Create secret version**, Secret type template **Plain-text**, paste the value, **Create secret version**.

The four secrets: `depthwise-prod-env` (E2: all the settings, one `NAME=value` per line, no quotes, no `$`), `depthwise-tunnel-token` (the token from D2 alone), `depthwise-ghcr-read` (F2), `depthwise-backup-cert` (E6). Until all four are filled the VM waits quietly and starts nothing.

E1. Generate the two core secrets (Terminal on the Mac), one at a time, copy the output, never save it in a file:

```
openssl rand -base64 48 | tr -d '\n' | tr '+/=' 'AB_' ; echo
```
(That form avoids characters that need escaping.) Run it twice, once for each.

E2. Lines for `depthwise-prod-env` (each row below is one line `NAME=value`; ignore the Type column, it is a leftover from the AWS version):

| Name | Type | Value |
| --- | --- | --- |
| `JWT_SECRET` | SecureString | first generated value |
| `KEY_ENCRYPTION_SECRET` | SecureString | second generated value. Also store it in your password manager: losing it makes saved exchange and AI keys unreadable |
| (not here) | | the tunnel token goes into its own secret `depthwise-tunnel-token`, not into this one |
| `FRONTEND_ORIGIN` | String | `https://app.depthbeam.com` |
| `PUBLIC_API_URL` | String | `https://api.depthbeam.com`. This must be the real public API address, never localhost: the server builds the OpenRouter connect callback, the Google sign-in redirect and payment webhook addresses from it, and a production start refuses a localhost value |
| `ERROR_WEBHOOK_URL` | SecureString | a Telegram or Slack webhook that accepts a JSON POST (see E4) |
| `AI_PROVIDER` | String | `novita` |
| `AI_MODEL` | String | copy the id of the GLM Flash-class model from the Novita model page (novita.ai, Models): the cheapest Flash-class model that answers acceptably. Read the exact id there at setup; do not type it from memory. Budget assumption: about $0.003 per answer |
| `AI_API_KEY` | SecureString | a NEW Novita key made only for this (see E2b) |
| `AI_FREE_MAX_TOKENS` | String | `8000` |
| `AI_FREE_MONTHLY_CAP` | String | `3000` |
| `MAIL_PROVIDER` | String | `resend` |
| `MAIL_FROM` | String | `Name <no-reply@depthbeam.com>` (a sender on a domain verified at Resend, see E5) |
| `MAIL_API_KEY` | SecureString | Resend API key |
| `SEC_USER_AGENT` | String | `AppName you@yourdomain` (the SEC wants a name and a contact) |
| `CMC_API_KEY`, `FRED_API_KEY`, `EIA_API_KEY`, `COINALYZE_API_KEY` | SecureString | optional; each data panel stays hidden until its key exists |

Do not create `BILLING_ENABLED`, `BILLING_SANDBOX`, `ALLOW_LOCALHOST_ORIGINS`, or any `DHAN_*` now. Dhan is added only at the cut-over (Part K). Do not create Telegram parameters unless you want Telegram alerts (then `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` and the `setWebhook` step from `DEPLOY.md` are needed; ask Deploy).

E2b. The free AI answer key (a separate, small, prepaid key; this is what limits the worst-case bill):

1. In the Novita dashboard (novita.ai, Key Management) create a **new** API key named `depthwise-free`. Do not reuse any key you use elsewhere or have given to anyone.
2. Add the smallest prepaid balance the provider allows (about **$5**). That is the most the free answer can ever cost you; top up later only if the free answers are being used.
3. Turn **auto top-up / auto-recharge OFF**. If the provider offers a per-key or monthly spend limit, set it too.
4. Paste the key into `AI_API_KEY` (E2). When the balance runs out, the free answer simply stops until you top up; nothing else is affected.
5. Put a calendar reminder to check the balance weekly in the first month.

E3. The other two secrets: `depthwise-ghcr-read` = a GitHub classic token with only `read:packages` (see F2); `depthwise-backup-cert` = the public backup certificate (see E6).

E4. Alert webhook: for Telegram create a bot with @BotFather and use a small relay, or simply use a Slack incoming webhook (Slack, **Apps**, **Incoming Webhooks**). If you do not want either now, leave `ERROR_WEBHOOK_URL` out; Deploy will list it as an open item, not a blocker.

E5. Mail: resend.com, sign up, **Domains**, **Add domain** `depthbeam.com`, add the DNS records it shows in Cloudflare DNS (type, name and value exactly as given; leave the orange proxy cloud off for these mail records), press **Verify**, then **API Keys**, **Create** a sending-only key. Free tier is enough to start.

E6. Backup key pair (Mac Terminal):

```
mkdir -p ~/Documents/depthwise-keys && chmod 700 ~/Documents/depthwise-keys && cd ~/Documents/depthwise-keys
openssl req -x509 -newkey rsa:4096 -nodes -keyout depthwise-backup-private.pem -out depthwise-backup-cert.pem -days 7300 -subj "/CN=depthwise-backup"
chmod 600 depthwise-backup-private.pem
cat depthwise-backup-cert.pem
```
Copy the whole `-----BEGIN CERTIFICATE-----` block into the secret `depthwise-backup-cert`. Store `depthwise-backup-private.pem` in your password manager as an attachment and on an offline USB stick. Never put it in the repo, in Oracle, or in a chat. Without it no backup can be read.

## Part F: GitHub settings (about 20 minutes)

F1. Repository variables (not secrets): `<repo>` **Settings**, **Secrets and variables**, **Actions**, **Variables** tab, **New repository variable**. Add: `APP_DOMAIN` = `depthbeam.com`. (`DEPLOY_TARGET` defaults to `oci`; set it to `aws` only for the paid fallback. There are no Oracle or AWS credentials in GitHub at all.) Optional now, needed for the search work later (Phase 4): `SITE_URL` (the canonical address, default `https://app.depthbeam.com`), `CLARITY_ID` and `GA4_ID` (from Part G2; **leave them unset until Main says Product's consent banner and CSP update are on main**, because the build bakes them in and the tools must only load after consent; leave them unset to ship without that tool), `GOOGLE_SITE_VERIFICATION` and `BING_SITE_VERIFICATION` (the verification tokens Google Search Console and Bing Webmaster Tools show you; they are public meta-tag values, not secrets). The release build sets `REQUIRE_SITE_URL=1`, so it refuses to build a web image without a site address.

F1b. **Production environment (approval click before every deploy)**: `<repo>` **Settings**, **Environments**, **New environment**, name exactly `production`, **Configure environment**, tick **Required reviewers**, add yourself, **Save protection rules**. Under **Deployment branches and tags** choose **Selected branches and tags** and add `main`. The `promote` job runs in this environment, so nothing is signed, and therefore nothing deploys, until you press **Approve** on the run page. (On a private repo of a free personal account GitHub may say environment protection needs a paid plan. Tell Main: the fallback is that signing runs only from a manual workflow run that only you can start.)

F2. GHCR read token: GitHub, your avatar, **Settings**, **Developer settings**, **Personal access tokens**, **Tokens (classic)**, **Generate new token (classic)**, name `depthwise-ghcr-read`, expiration **90 days**, tick **only** `read:packages`. Copy it straight into the Oracle secret `depthwise-ghcr-read` (E3). Put a calendar reminder 10 days before it expires.

F3. **Dependabot**: `<repo>` **Settings**, **Code security**, turn on **Dependabot alerts** and **Dependabot security updates**. (`dependabot.yml` for version updates is already in the repo.) Turn on **Secret scanning** if it is offered for private repos on your plan.

F4. **Actions permissions**: **Settings**, **Actions**, **General**: Workflow permissions **Read repository contents** (not read and write), keep **Allow GitHub Actions to create and approve pull requests** off.

F5. **MFA** on your GitHub account if it is not on already (Settings, Password and authentication).

F6. **Delete the five `DHAN_*` Actions secrets**, but only after Part K step 3 works (Settings, Secrets and variables, Actions, Secrets, bin icon next to `DHAN_API_KEY`, `DHAN_API_SECRET`, `DHAN_CLIENT_ID`, `DHAN_PIN`, `DHAN_TOTP_SECRET`). Nothing reads them.

## Part G: monitoring (about 10 minutes)

G1. Uptime: Cloudflare dashboard, domain, **Traffic**, **Health Checks**, **Create** (free plan has one): address `api.depthbeam.com`, path `/api/health/feeds`, HTTPS, expected code 200, notify your alarm mailbox. Alternatively use any free external uptime service on the same URL and on `https://app.depthbeam.com/`.

G2. Calendar: Dhan plan end date, GHCR token expiry, monthly restore drill, quarterly `cloudflared` check.

## Part G2: analytics (about 30 minutes; the app loads GA4 and Clarity only after a visitor consents)

All three tools below only need an account of yours. The ids they give you are public values (they sit in the page source), so they go into GitHub repository variables, not secrets.

G2.1. **Microsoft Clarity** (session recordings and heatmaps):
1. Go to clarity.microsoft.com and sign in with a Microsoft, Google or Facebook account (use the one you want to own the project).
2. **New project**. Name it for the product, website URL `https://app.depthbeam.com`, pick the closest category (Finance or Other). **Create**.
3. In the project, **Settings**, **Overview**: copy the **Project ID** (about 10 characters). It goes into the GitHub variable `CLARITY_ID` (step F1).
4. **Settings**, **Masking**: choose **Strict** (the app shows account, settings and paper-trading screens; strict masking keeps text and inputs out of recordings). Under **IP blocking** add your own addresses so your testing is not recorded.
5. Skip the "install tracking code" page: the app installs Clarity itself after consent.

G2.2. **Google Analytics 4**:
1. analytics.google.com, sign in, **Admin** (gear, bottom left), **Create**, **Account** (name it for the product, leave the data-sharing boxes unticked), **Next**.
2. **Create property**: name it, reporting time zone **India**, currency **Indian Rupee**. **Next**, answer the business questions, **Create**.
3. **Data collection**: choose **Web**, website URL `https://app.depthbeam.com`, stream name `app`. Leave **Enhanced measurement** on. **Create stream**.
4. Copy the **Measurement ID** (looks like `G-XXXXXXXXXX`). It goes into the GitHub variable `GA4_ID` (step F1).
5. **Admin**, **Data collection and modification**, **Data retention**: set event data retention to **14 months**. **Data collection**: leave **Google signals** off (the app asks for consent and does not need ad features).
6. Do not paste the tracking snippet into anything: the app installs the tag itself after consent.

G2.3. **Cloudflare Web Analytics** (free, no cookies, edge traffic numbers that do not depend on consent):
1. Cloudflare dashboard, **Analytics and Logs**, **Web Analytics**, **Add a site**.
2. Choose `app.depthbeam.com` from the list (it works for sites proxied through Cloudflare, so it needs the hostname from Part J step 1 to exist first; do this step right after go-live).
3. Pick **Enable** (automatic setup). Cloudflare inserts its small script into pages itself. The page policy must allow it (`https://static.cloudflareinsights.com` for scripts); Product adds that, and the black-box run checks it.
4. Only `app.depthbeam.com` is needed. `api.depthbeam.com` serves no pages.
5. Do not paste a snippet. Numbers appear after the first visits.

G2.4. **Privacy page**: Marketing's privacy text must list GA4, Clarity and Cloudflare Web Analytics, say that GA4 and Clarity start only after a visitor accepts, and name where to withdraw consent. Ask Main to confirm this is in the legal pages before go-live.

## Part H: first deploy (needs your OK to push)

1. Main will tell you when the infrastructure files may be pushed to `main` (pushing is outward-facing, so it waits for you). After the push, CI runs; when it is green, **Release** runs by itself: it builds and scans the images, then stops at the **promote** job and waits for you.
2. The first release stops at the gate with a notice until `APP_DOMAIN` (F1) exists. Add it and push any small commit (or ask Main to).
3. Open the run on `<repo>` **Actions**, press **Review deployments**, tick `production`, **Approve and deploy**. The job signs the images. Within about 2 minutes the Oracle machine picks them up, checks the signature and starts them. (The machine only starts them once the four Vault secrets in Part E are filled and the tunnel exists.)
4. If Release fails, open the failed step and copy its message to Deploy (never any token). If the site does not come up, Deploy reads the machine's log through Run Command (see RUNBOOK section 0).

## Part I: pre-go-live checks (Deploy does these; you approve)

- Restore drill (RUNBOOK section 7) passes.
- `SECURITY_CHECKLIST.md` sections A to I all PASS (the `ws` update and `productionBrowserSourceMaps: false` from Product must be in).
- From a Run Command on the instance, Binance answers without 451: `curl -s -o /dev/null -w '%{http_code}' https://api.binance.com/api/v3/ping` prints `200`.

To run a command on the machine: Oracle console, **Compute**, **Instances**, `depthwise-prod`, **Run command** (under the instance details), choose **Script**, paste the one-line command, **Create**. Output shows the last 1 KB. Never put a secret in a command.

## Part J: go-live (your decision, with Main's clearance)

1. Zero Trust, **Networks**, **Tunnels**, `depthwise-prod`, **Configure**, **Public Hostname**, **Add a public hostname**:
   - Subdomain `app`, domain `depthbeam.com`, Service type **HTTP**, URL `web:3000`. Save.
   - Subdomain `api`, domain `depthbeam.com`, Service type **HTTP**, URL `api:4000`. Save.
   Cloudflare creates the two DNS records itself (orange cloud on). This is the DNS change. The tunnel shows **Healthy** when the instance is connected.
2. While the `dark-launch` rule is still on, open `https://app.depthbeam.com` from one of your allowed addresses and click through: chart, sign-up, sign-in, password-reset mail arrives.
3. When happy, **disable** the `dark-launch` rule (WAF, Custom rules, toggle off). The site is public from this moment.
4. Run the black-box check: `<repo>` **Actions**, **Black-box check (live site)**, **Run workflow**, `instance_ip` = the **Public IP** shown on the instance page (Compute, Instances, `depthwise-prod`; do not publish it), `ws_minutes` = `15`. Every line must PASS. If any FAIL, enable `dark-launch` again and send the failed lines to Deploy.
5. When it passes: Cloudflare HSTS max-age to **12 months** (D10), and tell Main.
6. Kill switch at any time: enable `dark-launch` again.

## Part K: Indian market feed cut-over (only after you confirm, plan renewed)

Follow RUNBOOK section 6 exactly. In short: stop any local Depthwise backend, blank the three `DHAN_*` values in `~/my-project/tradeview/backend/.env`, wait two minutes, add the `DHAN_*` lines and `DHAN_PUBLIC_FEED_LICENSED=true` to `depthwise-prod-env`, save them as a new version of `depthwise-prod-env` in the Vault (the machine applies it within 2 minutes), check `https://api.depthbeam.com/api/health/feeds`, then do F6.

## Part L: later (not needed for launch)

- Google sign-in: a redirect URI `https://api.depthbeam.com/api/auth/google/callback` must be registered at Google, and the client id and secret go in `depthwise-prod-env`.
- Payments stay off (`BILLING_ENABLED` unset) until Binance's written permission is on file.
- Search engine and AI visibility (Phase 4) needs account verification at Google Search Console and Bing Webmaster Tools; Deploy will send those steps after go-live.
- **Link GA4 to Search Console** (after the Search Console property is verified): analytics.google.com, **Admin**, **Product links**, **Search Console links**, **Link**, choose the verified property, pick the `app` web stream, **Submit**. Search queries then appear in GA4 under Reports, Acquisition.

## Appendix: the paid AWS fallback (only if Oracle cannot give a machine)

Use this instead of B1 and C. Everything else stays, except: secrets go in AWS Parameter Store (names in `RUNBOOK.md` sections 1 to 11), set the GitHub variables `DEPLOY_TARGET=aws`, `AWS_ROLE_ARN`, `INSTANCE_ID`, `OPS_BUCKET`, and the AWS trust accepts the `production` environment. Cost about 18 to 19 USD a month, less if a brand-new AWS account's sign-up credits apply (up to 200 USD, only for an account that never existed before).

### AWS B1. AWS account (about 20 minutes, needs a card and a phone)

Credits: AWS gives a **new** customer 100 USD on sign-up and up to 100 USD more for trying services (launching an EC2 instance is one). They only apply to an account that has never existed before, so tell Main first if you already have an AWS account. The 6-month Free Plan clock starts at sign-up, so create the account when you are ready to do Part C the same day. After the stack is running, open the console **Billing and Cost Management**, **Account**, **Upgrade plan**, and move to the Paid plan: unused credits stay usable for up to 12 months from sign-up, and the free plan would otherwise block some services. Check **Credits** in the console to see what you actually received. After credits end, expect about 18 to 19 USD a month plus GST.

1. Go to aws.amazon.com, press **Create an AWS account**. Enter your e-mail, an account name (for example `depthwise`), then verify the e-mail code.
2. Choose a strong password (store it in your password manager).
3. Account type **Personal** or **Business** as you prefer. Enter name, address and phone. A phone verification follows.
4. Add a payment card (an Indian card works; AWS India bills in INR with a GST invoice). Complete any bank 3-D Secure prompt.
5. Choose the **Basic support, free** plan.
6. Sign in to the console with the **root user**. Top right, set the region to **Asia Pacific (Mumbai) ap-south-1** and keep it there for everything.
7. **Turn on MFA for root** (do this before anything else): top right account name, **Security credentials**, **Multi-factor authentication (MFA)**, **Assign MFA device**, authenticator app, scan, enter two codes.
8. **Billing alarm**: search **Budgets**, **Create budget**, **Customize (advanced)**, **Cost budget**, monthly, amount **10 USD**, add alert thresholds at 80% of actual and 100% of forecast, to your alarm e-mail. Also in **Billing preferences** switch on **Receive Billing Alerts** and **Free Tier usage alerts**.
9. **Daily-use user (do not work as root)**: search **IAM**, **Users**, **Create user** named `owner`, tick **Provide user access to the AWS Management Console**, set a password, **Attach policies directly**, choose `AdministratorAccess`. After creating, open the user, **Security credentials**, **Assign MFA device**. Sign out of root and sign in as `owner` from now on (use the account sign-in URL shown on the IAM dashboard). Create no access keys for either user.


### AWS C. create the AWS stack (about 15 minutes)

1. Sign in as `owner`, region **Mumbai**. Search **CloudFormation**, **Create stack**, **With new resources**, **Upload a template file**, choose `business/deploy/ec2/depthwise-stack.yaml` from the repo (the Mac has it at `~/my-project/tradeview/business/deploy/ec2/`). **Next**.
2. Stack name `depthwise`. Parameters: `AlarmEmail` = your alarm mailbox, `RegistryUser` = `yatendersingh007`. Leave the others as they are (`t4g.small`, 30 GiB, the Arm AMI). If this AWS account already has a GitHub OIDC provider (unlikely for a new account) set `CreateGitHubOidcProvider` to false and paste its ARN. **Next**.
3. On the options page keep the defaults. On the review page tick **I acknowledge that AWS CloudFormation might create IAM resources with custom names**. **Submit**.
4. Wait for `CREATE_COMPLETE` (about 5 minutes). If it fails, press **Events**, copy the first red message and give it to Deploy.
5. Open your alarm mailbox and press **Confirm subscription** in the AWS message.
6. Open the stack's **Outputs** tab and note `InstanceId`, `DeployRoleArn`, `OpsBucketName`, `PublicIp` (none of these is secret; do not publish `PublicIp`).

If the stack gives an error that `t4g.small` is not available in the zone, update the stack with `InstanceType` = `t3.small` and `AmiSsmPath` = `/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64`, and later set the GitHub variable `IMAGE_PLATFORM` to `linux/amd64`.


# Depthbeam: hosting decision (Phase 1)

> **Update 5 Dec 2026 (Main's decision after the budget fell to about Rs 2,000 to 4,000):** the primary host is now **Oracle Cloud Always Free** (Ampere A1, 2 OCPU and 12 GB, India home region), Rs 0 a month, with the same security design (no inbound rules, Cloudflare Tunnel only). Releases are pulled by the machine and checked with a cosign signature, so GitHub holds no cloud credentials. Details: `RUNBOOK.md` section 0 and `business/deploy/oci/`. The AWS EC2 design below stays in the repo as the documented paid fallback (about 18 to 19 USD a month). Reason AWS credits do not help: they are for new AWS customers only and the owner already has an account. Oracle's own pages say the free Ampere allowance is now 2 OCPU and 12 GB in total, enough for this stack (about 0.35 GB measured).


Written 5 Dec 2026 by Depthwise Deploy (session 4). Status: recommendation for the owner, nothing created or paid for yet.

## 1. What the stack forces on the host

These come from the repo (DEPLOY.md, `docker-compose.yml`, both Dockerfiles, `backend/src/startup/preflight.ts`), not from taste.

| Fact | Consequence |
| --- | --- |
| Backend holds one upstream Binance socket, many browser sockets for hours, and a SQLite file (`node:sqlite`, WAL) on local disk | A long-running VM or container with a real disk. No serverless. Exactly one backend instance per database file |
| One Dhan login at a time; `DATA_DIR/dhan.lock` protects only processes that share one `DATA_DIR` | One host, one volume, one backend. No blue/green overlap on a second machine with its own disk. A restart hands the login over within about 30 s but Dhan allows 1 login per 2 minutes, so plan about 2 minutes of Indian feed gap per release |
| Binance answers HTTP 451 to US addresses; the `binance.vision` mirrors are non-commercial | Backend egress must be an Indian or Singapore address. The frontend and the edge can sit anywhere, but nothing that proxies the backend's outbound calls may leave Asia |
| Frontend is Next.js 16 and Phase 4 needs server-rendered symbol and market pages | The frontend needs a Node runtime, not a static export |
| Frontend and API must share a registrable domain (`app.` and `api.`) for first-party cookies; the preflight refuses localhost origins in production | One domain we own, two hostnames |
| `TRUST_PROXY` must match proxy depth and port 4000 must be unreachable except through the proxy | Origin with no public listener is the cleanest answer: Cloudflare Tunnel (outbound only) |
| Both images run non-root, `read_only` root filesystem, `/data` is the only writable path, `/health` healthcheck | Any Docker host works. No source on the server if the images are built in CI |
| Backup script has a `BACKUP_UPLOAD_CMD` hook; off-site destination is an owner decision | Host must be able to run a nightly job and reach an object store |

Memory: backend about 250 to 400 MB, Next standalone about 150 to 250 MB, cloudflared about 30 MB. Plan for a 2 GB machine with headroom. Disk: 20 to 30 GB covers the candle cache cap (about 2 GB at 20 M bars) plus on-box backups.

## 2. Options compared

Scores are 1 to 5 (5 is best). "Lock-in" is scored so that 5 means easy to leave. Prices are USD per month and come from the searches listed in section 8; every figure marked (v) must be re-checked in the provider's calculator at signup because several 2026 price pages disagreed.

| Option (region) | Cost | Security | WS + disk | Secret store | Backups | India latency | Lock-in | Total /35 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **AWS EC2 Mumbai** (`ap-south-1`) | 3 | 5 | 5 | 5 | 5 | 5 | 3 | **31** |
| AWS Lightsail Mumbai | 4 | 4 | 5 | 2 | 4 | 5 | 4 | 28 |
| Oracle Cloud Always Free (Mumbai or Hyderabad) | 5 | 3 | 5 | 3 | 3 | 5 | 5 | 29, but see reliability flag |
| DigitalOcean Bangalore (`blr1`) or Singapore | 4 | 3 | 5 | 2 | 3 | 5 | 5 | 27 |
| Vultr Mumbai or Bangalore | 4 | 3 | 5 | 2 | 3 | 5 | 5 | 27 |
| Hetzner Singapore | 3 | 3 | 5 | 2 | 3 | 3 | 5 | 24 |
| Fly.io Mumbai (`bom`) | 3 | 4 | 4 | 5 | 3 | 5 | 4 | 28 |
| Render (Singapore only) | 3 | 3 | 4 | 4 | 3 | 4 | 4 | 25 |
| Railway (Singapore) | 3 | 2 | 4 | 4 | 2 | 4 | 3 | 22 |
| Google Cloud Run + a VM (Mumbai) | 2 | 4 | 3 | 4 | 4 | 5 | 3 | 25 |
| Vercel (frontend only) | 2 | 4 | 1 | 4 | n/a | 4 | 2 | not a backend host |
| Cloudflare Workers or Pages (frontend only) | 4 | 5 | 1 | 4 | n/a | 5 | 2 | not a backend host |

### Notes per option

- **AWS EC2 Mumbai.** Security group with zero inbound rules; deploy and shell access through SSM Session Manager and SSM Run Command, so no SSH port and no SSH key. GitHub Actions authenticates with OIDC to an IAM role limited to one instance and one document: no long-lived deploy token exists. Secrets in SSM Parameter Store (SecureString, KMS), read by an instance role. EBS encrypted at rest, scheduled snapshots (Data Lifecycle Manager), CloudWatch alarms to SNS. Costs more than a plain VPS (about $8 to $11 a month) and AWS billing for an Indian account is in INR with GST invoices. Data transfer out is free for the first 100 GB a month and then about $0.11 per GB (v), which matters only if live traffic grows into the hundreds of GB. Lock-in is moderate only because of SSM and IAM glue; the workload itself is plain Docker.
- **AWS Lightsail Mumbai.** 2 GB plan is $12 with a public IPv4 and 3 TB transfer, and the Asia Pacific regions get half the transfer allowance (Mumbai about 1.5 TB, inference) (v). Default-deny firewall, encrypted disks, automatic daily snapshots. No native secret store and no keyless deploy path: it needs a root-only env file and a Cloudflare Access SSH route with a service token. A valid fallback if the owner wants the lowest bill. CPU is burstable; watch the CPU credit alarm.
- **Oracle Always Free.** Free 4 OCPU / 24 GB Arm is attractive on paper. Oracle's docs allow reclaiming Always Free compute that sits under 20% CPU at the 95th percentile for 7 days, and "out of host capacity" errors on Arm shapes are common. Forum posts from Aug 2026 mention a tighter Arm cap (2 OCPU / 12 GB), which I could not confirm officially. A revenue-bearing feed that Oracle may stop or reclaim is the wrong place for the single Dhan login. Keep it as an optional free staging box (staging must never hold Dhan credentials).
- **DigitalOcean Bangalore or Singapore, Vultr Mumbai or Bangalore.** Both about $6 for 1 GB and about $10 to $12 for 2 GB (v), 1 to 2 TB transfer included, per-second billing at DigitalOcean. Cheap and simple, no managed secret store, USD billing on an international card, no keyless deploy. Choose one of these if the owner does not want an AWS account.
- **Hetzner Singapore.** Singapore opened in 2024. A June 2026 price adjustment raised Singapore prices sharply and a September 2026 article reports cost-optimised plans showing "currently not available". Latency from India is higher than Mumbai. Not recommended.
- **Fly.io Mumbai.** Best developer experience: native secret store, per-app deploy tokens, encrypted volumes, WebSockets work. Problems for this stack: a volume attaches to one machine, so no HA either way; no free tier for new organisations; India egress is listed at $0.12 per GB (v), which is the real cost driver for a tick-streaming product; and the 2026 price pages disagree on per-GB memory pricing. A sound three-app layout exists (api, web, and a cloudflared edge app over the private network, no public services at all), about $13 a month before egress. Second choice if the owner prefers a managed platform.
- **Render.** Singapore only (no Mumbai). A web service with a disk is $7 plus $0.25 per GB, but a disk-backed service cannot scale out or deploy with zero downtime, the origin stays publicly addressable (no tunnel), and the frontend would be a second $7 service. The free tier sleeps and would drop sockets.
- **Railway.** Usage-based, Singapore region, volumes available. One 2026 source reports a security incident in October 2026 and a pause in new registrations. Not where a trading data product's secrets should live.
- **Cloud Run + a VM.** Cloud Run has no persistent disk, caps a WebSocket session at the 60 minute request timeout, and rolls instances during deploys, so it cannot host the backend. It could host the frontend, but then there are two clouds, an extra bill and a public origin. Rejected.
- **Vercel (frontend).** The Hobby plan is non-commercial only; Pro is $20 a month. It works with Next 16 but puts server rendering outside Mumbai unless the function region is pinned, adds a second vendor in the request path, and the cookie and CSP model then depends on custom domains on both sides. Not needed when the frontend fits on the same box.
- **Cloudflare Workers or Pages (frontend).** Cloudflare now points Next.js users to OpenNext or vinext on Workers; Pages is aimed at static exports. That ties the app to a Workers runtime and its compatibility gaps for a small saving. Revisit only if traffic outgrows one box.
- **Cloudflare in front of everything (all options).** Free plan: TLS termination, managed WAF ruleset, DDoS protection, caching of the immutable `/api/klines` ranges and of `/_next/static`. Tunnel supports WebSockets on the free plan, so `wss://api.<domain>/ws` works through it. I could not confirm the free-plan WebSocket idle timeout from the docs; the backend pings every 30 s, which is well below any value Cloudflare documents, and the black-box test in the checklist holds a socket open for 15 minutes to prove it.

## 3. Recommendation

**One EC2 instance in Mumbai running both containers, with Cloudflare Tunnel as the only way in.** Budget fallback: Lightsail Mumbai ($12 plan). Managed fallback: Fly.io Mumbai.

```
browser ──HTTPS/WSS──▶ Cloudflare (TLS, WAF, DDoS, cache)
                              │  outbound-only tunnel (cloudflared)
                              ▼
        EC2 t4g.small or t3.small, ap-south-1, security group: NO inbound rules
        ┌─────────────────────────────────────────────────────────────┐
        │ cloudflared ─▶ web:3000  (app.<domain>, Next standalone)     │
        │             └▶ api:4000  (api.<domain>, Express + ws)        │
        │ api ── /data (encrypted EBS) ── tradeview.db, dhan.lock      │
        └─────────────────────────────────────────────────────────────┘
   deploy: GitHub Actions ──OIDC──▶ AWS SSM Run Command (no SSH, no stored keys)
   secrets: SSM Parameter Store (SecureString) ──instance role──▶ env file in tmpfs
   backups: nightly VACUUM INTO ▶ age-encrypted ▶ off-site bucket; EBS snapshots daily
```

Why this one:

1. It meets each non-negotiable with a native feature instead of homemade glue: no open ports (empty security group plus tunnel), a real secret store (SSM Parameter Store), least-privilege keyless deploys (OIDC to an IAM role scoped to one instance and one command document), encrypted disks and scheduled snapshots, alarms and notifications (CloudWatch and SNS).
2. Single machine, single volume, single backend matches the Dhan and SQLite constraints exactly. Nothing in this design can start a second Dhan-connected process by accident.
3. Mumbai keeps chart, socket and alert latency lowest for the Indian majority and gives Indian egress for Binance. Singapore (`ap-southeast-1`) is a one-line change if the audience shifts.
4. The Docker images are built in CI and pulled by digest, so no source tree, `.git`, `.env`, README or docs ever exists on the server.
5. If the owner would rather not use AWS, the same Docker, tunnel and backup design runs unchanged on a DigitalOcean Bangalore Droplet, and only the secret store and deploy transport change.

Sizing: start with `t4g.small` (2 vCPU, 2 GB, Arm) if the arm64 image builds and the test suite pass in CI; otherwise `t3.small` (x86, about $4 more). Both are burstable, so alarm on CPU credit balance. Move to a 4 GB size if memory use stays above 70%.

## 4. Monthly cost (USD, estimate)

| Item | Low | Note |
| --- | --- | --- |
| EC2 `t4g.small` Mumbai (on demand) | 12 | `t3.small` is about 16. A 1 year Savings Plan lowers this about 30% (v) |
| EBS gp3 30 GB, encrypted | 3 | (v) |
| Public IPv4 address | 4 | AWS charges per hour for any public IPv4 (v) |
| EBS snapshots, daily, 7 kept | 1 | Incremental |
| Off-site backup bucket (Cloudflare R2, 10 GB free) | 0 | Backups are age-encrypted before upload, so provider location is not a confidentiality issue. Owner must choose the destination (see section 6) |
| CloudWatch alarms and SNS (5 alarms) | 1 | |
| Cloudflare Free (DNS, TLS, WAF managed rules, DDoS, Tunnel, Access for 1 user) | 0 | |
| Domain, `.com` or `.in` | 1 | About $10 to $15 a year, bought through Cloudflare Registrar at cost, or any Indian registrar |
| Transactional mail (Resend free tier) | 0 | Needed for password reset; a paid tier only if volume grows |
| Uptime and error alerts (Cloudflare health checks, or a free uptime service, plus `ERROR_WEBHOOK_URL` into Telegram or Slack) | 0 | |
| **Total** | **about 22 (about Rs 1,900 plus GST)** | `t3.small` variant about 26 |

Variable cost to watch: data transfer out is free for the first 100 GB and about $0.11 per GB after that (v). Rough guide: 100 daily users watching charts 30 minutes each is on the order of 100 GB a month. Cloudflare caches the immutable kline ranges and static assets, which do not count against the instance, but live socket traffic does. If the transfer line ever passes about $20 a month, move to a Lightsail or DigitalOcean plan with an included terabyte; the container setup is identical.

Budget fallback (Lightsail Mumbai 2 GB): $12 plus about $2 for snapshots and $1 for the domain, about **$15 a month**, with the secret-store and deploy gaps described above.

Not in this table: Dhan Data API plan (owner's existing subscription, renewal confirmed by Main on 5 Dec), Novita AI usage (pay as you go), payment provider fees (billing stays off).

## 5. What is outside the host decision

- **Cloudflare account, domain, DNS and the tunnel** are owner gates (see the owner-actions list that goes to Main).
- **Dhan.** Production takes the Dhan login only after the owner confirms the cut-over. Until then the instance runs with every `DHAN_*` unset. After the cut-over the local Mac must never log in (`DHAN_ENV_LOGIN` unset locally). The Dhan Data API needs no static IP, but confirm this on the Dhan console before the first production login, because the EC2 public address will be the only egress.
- **Binance reachability** must be tested from the instance before go-live (`curl -s -o /dev/null -w '%{http_code}' https://api.binance.com/api/v3/ping` and the futures and websocket hosts). A 451 means the AWS Mumbai range is blocked and the move is to Singapore.
- **Billing stays off** (`BILLING_ENABLED` unset) unless Main says otherwise.

## 6. Decisions the owner must make

1. Host: EC2 Mumbai (recommended), Lightsail Mumbai (cheaper, weaker secret and deploy story), or Fly.io (managed, costlier at scale). A DigitalOcean or Vultr box is the no-AWS option.
2. Domain name and registrar.
3. Off-site backup destination: Cloudflare R2 (free tier, its location hint is Asia Pacific but no Mumbai guarantee) or an S3 bucket in `ap-south-1` (about 15 cents a month, stays in India). Recommendation: S3 in Mumbai, since the owner already has the AWS account.
4. Whether to accept HSTS with `includeSubDomains` and preload. The frontend header file says HSTS is deliberately absent pending the owner's decision. Recommendation: set it at Cloudflare for both hostnames, start with a one-week max-age, then raise it to one year after the black-box check passes.
5. Error and uptime channel for `ERROR_WEBHOOK_URL` and alarms (Telegram bot, Slack, or email through SNS).
6. Mail provider for account mail (Resend free tier recommended; needs a verified sending domain).

## 7. Open facts to verify before go-live

- Current EC2 `t4g.small` and `t3.small` hourly prices in `ap-south-1`, gp3 price, the public IPv4 hourly fee, and the data transfer rate. I quoted rounded numbers.
- Whether the arm64 images build and pass the 2630 unit tests in CI (the dependency list has no native modules that stand out: `bcryptjs` is pure JavaScript).
- Whether Cloudflare's free plan keeps a Depthwise WebSocket open across 15 idle-ish minutes with the 30 s server ping (black-box test in the checklist).
- Dhan: static IP requirement for the Data API (expected none) and that one production login does not collide with a local one.

## 8. Sources

Searches run on 5 Dec 2026. Where sources disagreed, the price is marked (v) above.

- Fly.io: [resource pricing](https://fly.io/docs/about/pricing/), [2026 pricing update](https://fly.io/pricing-update/), [third-party breakdown](https://www.activepieces.com/blog/fly-io-pricing-in-2026-for-machines-volumes-and-ips)
- Oracle: [Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm), [InfoQ on limits](https://infoq.com/news/2026/07/oracle-cloud-free-tier-limits/)
- Cloudflare: [Tunnel FAQ (WebSockets supported)](https://developers.cloudflare.com/cloudflare-one/faq/cloudflare-tunnels-faq/index.md), [WebSockets](https://developers.cloudflare.com/network/websockets/), [Next.js on Workers](https://developers.cloudflare.com/workers/framework-guides/web-apps/opennext/)
- Hetzner: [price adjustment](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/), [Singapore](https://www.hetzner.com/cloud-singapore/)
- DigitalOcean: [Droplet pricing](https://www.digitalocean.com/pricing/droplets), [Bangalore region](https://www.digitalocean.com/blog/introducing-our-bangalore-region-blr1)
- Vultr: [Regular Performance](https://www.vultr.com/products/regular-performance-compute/), [India price table](https://valebyte.com/en/vps/india/?provider=vultr)
- AWS Lightsail: [bundles](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-bundles.html), [pricing](https://aws.amazon.com/lightsail/pricing)
- Render: [pricing](https://render.com/pricing), [compute plans update](https://render.com/docs/compute-plans-update)
- Railway: [plans](https://docs.railway.com/pricing/plans)
- Vercel: [Hobby plan](https://vercel.com/docs/plans/hobby), [Pro plan](https://vercel.com/docs/plans/pro-plan)
- Google Cloud Run: [WebSockets](https://docs.cloud.google.com/run/docs/triggering/websockets)

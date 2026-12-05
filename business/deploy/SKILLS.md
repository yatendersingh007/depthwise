# Claude Code skills for deployment, security, SEO, AEO and GEO (Phase 3)

Done 5 Dec 2026 by Depthwise Deploy. Vetting rule (`~/CORTEX_RULES.md` rule 4): install only markdown or prompt skills from reputable sources, after reading their files. Anything that ships binaries or scripts that scan the system, keychains, browser profiles or launch agents is listed for the owner's approval and is not installed.

How I searched: the `find-skills` skill points at `npx skills find` and `npx skills add`. That runs an unsigned npm package that downloads and executes code, so I did not run it. I searched skills.sh and GitHub read-only instead (web search, `gh api` tree listings, and a shallow `git clone` into a fresh temp directory, never running anything from it), and I install by copying folders of markdown. Because of that, `~/.agents/.skill-lock.json` has no entry for the two new skills; their source and commit are recorded here.

## 1. Installed by me

| Skill | Source | Commit | Files | Why | Checks |
| --- | --- | --- | --- | --- | --- |
| `cloudflare` | github.com/cloudflare/skills `skills/cloudflare` (Cloudflare, Apache-2.0, 3.6k stars, CODEOWNERS, Semgrep in CI) | `47dfc2c` (2 Dec 2026) | 130 markdown, 0 other | Reference pages for Tunnel (including gotchas and networking), WAF custom rules and patterns, Pages, Secrets Store, caching and Workers, for the Cloudflare side of the deploy and for Phase 4 edge work | All 130 files searched for shell-pipe, `base64 -d`, keychain, launch agent, `osascript`, `~/.ssh`, `curl` and hidden-instruction phrases: no matches. `SKILL.md` and the feedback file read in full; the feedback file only drafts a public GitHub issue after the user approves the exact text |
| `cloudflare-one` | same repository, `skills/cloudflare-one` | `47dfc2c` | 2 markdown | Zero Trust, Access policies, service tokens, tunnels. Tells the agent to read Access service-token credentials from a secret store and never to ask for them in chat, which matches our rules | `SKILL.md` read in full |

Location: `~/.claude/skills/cloudflare` and `~/.claude/skills/cloudflare-one`. Remove with `rm -r` on those two folders.

## 2. Already installed before I started (not installed by me), read and accepted

These 13 appeared in `~/.claude/skills` on 5 Dec at 13:37, from another session. All are markdown only (0 scripts, 0 binaries). I read the front matter, listed every file, and searched all of them for shell, network and hidden-instruction patterns. The only commands in them are advice for the reader to run (for example `npx lighthouse` and `npm install -g @axe-core/cli` in `accessibility`), and none runs by itself. Provenance from their metadata: `seo`, `performance`, `core-web-vitals`, `best-practices`, `accessibility` are the "web-quality-skills" set (MIT); `ai-seo`, `seo-audit`, `schema`, `programmatic-seo`, `site-architecture`, `content-strategy`, `marketing-loops`, `analytics` are the marketing skills set (no author field, versioned).

| Skill | Use in this project |
| --- | --- |
| `seo` | Meta tags, sitemap, robots, structured data basics (Phase 4) |
| `ai-seo` | AEO and GEO: AI citations, `llms.txt` evaluation, agent readiness, answer accuracy (Phase 4) |
| `schema` | JSON-LD for the market and symbol pages (Phase 4) |
| `programmatic-seo` | Per-market and per-symbol page sets without thin pages (Phase 4) |
| `seo-audit` | Technical audits and the scheduled report (Phase 4) |
| `site-architecture` | URL structure and internal linking for markets and symbols |
| `core-web-vitals`, `performance` | LCP, INP and CLS checks, field and lab |
| `best-practices` | Security and code-quality sweep of the frontend (headers, CSP, dependencies) |
| `accessibility` | WCAG 2.2 pass on public pages |
| `content-strategy`, `marketing-loops`, `analytics` | Marketing's tools; I use `marketing-loops` and `analytics` only for the shape of the scheduled SEO report |

Notes on use: these skills are written for general sites. Where they conflict with the owner's rulings, the rulings win (no em or en dashes in copy, no AI-sounding copy, no third-party data credits, design and logo final, no licence-sensitive claims). `ai-seo` itself says no major AI crawler is confirmed to use `llms.txt`; the Phase 4 plan treats `llms.txt` as cheap and optional, not as a ranking lever.

Already present and unchanged: `security-audit` (Cloudflare, installed 28 Nov, lock file entry `c1c8a8c`), `find-skills`, `web-design-guidelines`, `react-best-practices`, `composition-patterns`.

## 3. Reviewed and rejected

| Candidate | Why not |
| --- | --- |
| `stakpak/community-paks` `cloudflare-tunnel-ec2-deployment` (markdown only, MIT) | Its advice contradicts our design and our checklist: it opens SSH to `0.0.0.0/0`, builds on the server from a `git clone`, writes a `.env` file on the host and passes an API key as a Docker build `ARG`. Following it would fail E1, E4, A7 and B4 in `SECURITY_CHECKLIST.md`. Four stars, no review process |
| `aws/agent-toolkit-for-aws` `aws-deployment` (AWS, Apache-2.0, markdown only) | Reputable, but it covers CodePipeline, CodeBuild and CodeDeploy. We deploy with GitHub OIDC and SSM Run Command, so it would steer the agent toward a different system. The repository is also large (5,847 files, 1,964 of them not markdown), so only that one folder could ever be installed |
| `cloudflare/skills` `web-perf` | Markdown only and reputable, but it duplicates `core-web-vitals` and `performance`, and tells the agent how to add a `chrome-devtools-mcp` server through `npx`. Not needed |
| Other skills.sh and Tessl listings for Docker or devops (`infra-engineer`, `devops-kit` and similar) | Listings carry third-party audit flags (Medium risk, "modifies system services"), broad personal bundles, and no proven fit. Not installed |

## 4. Ships scripts or binaries: owner approval needed (NOT installed)

| Candidate | What it ships | Why it is on this list | Recommendation |
| --- | --- | --- | --- |
| `zubair-trabzada/geo-seo-claude` (MIT, about 12k stars) | 71 files, 34 not markdown: `install.sh`, `install-win.sh`, `uninstall.sh`, `requirements.txt`, Python scripts (`brand_scanner.py`, `citability_scorer.py`, `fetch_page.py`, `llmstxt_generator.py`, `crm_dashboard.py`) and a Flask web app under `scripts/webapp` | An installer script, Python dependencies pulled from PyPI, and a local web server. The scripts fetch pages and scan brand mentions, which is the kind of tool rule 4 says to ask about | Do not install. The `ai-seo`, `schema` and `seo-audit` skills already cover its audit and `llms.txt` work. If the owner wants its citability scorer, read the three scripts first and run them from a throwaway directory |
| `AgriciDaniel/claude-seo` (MIT, about 35k stars) | 633 files, 403 not markdown: 287 Python files, 24 shell scripts, 14 PowerShell scripts, YAML, JSON | Large script surface (installers for macOS, Linux and Windows) that cannot be fully read here | Do not install |

Neither is needed: the engine in Phase 4 will be our own small scripts in the repo (`business/deploy/seo/`), which the owner can read in one sitting and which run in CI, not on the Mac.

## 5. Gaps, and how they are covered

- Deployment and Docker hardening: no skill I could vet. The substitute is `SECURITY_CHECKLIST.md`, `RUNBOOK.md`, the lint workflow (shellcheck, cfn-lint) and `scan-image.sh`, which are specific to this stack.
- Security hardening: `security-audit` (Cloudflare), `best-practices`, the built-in `security-review`, and the audit report from 29 Nov.
- If Cloudflare's `web-perf` or the AWS `aws-deployment` skill is wanted later, both are markdown only and can be copied in the same way.

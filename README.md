# OpsHub — ParadisLabs command centre

OpsHub is the central control plane for ParadisLabs' studios and operational projects. It combines a Cloudflare Worker, D1, R2, Convex scheduling, GitHub Actions and the shared Telegram command channel.

## Production access

- **Operator dashboard:** https://opshub.landryparadis012.workers.dev/dashboard
- **Worker health:** https://opshub.landryparadis012.workers.dev/
- Dashboard username: `operator`
- Dashboard password: the existing `DASHBOARD_PASSWORD` secret. Never put it in a URL, source file, screenshot, issue or chat message.

The root path intentionally returns machine-readable health JSON. Open `/dashboard` for the browser command centre. The dashboard is Basic-Auth protected and uses `cache-control: no-store`.

The six dashboard views are **Overview**, **Jobs**, **Trading & ICC**, **Business Flip**, **Publishing**, and **Connections**. The browser surface reads the D1-backed snapshot; repository cards report GitHub workflow signals, not proof that an external broker, marketplace or provider is healthy.

## Runtime architecture

| Component | Responsibility |
|---|---|
| Cloudflare Worker | Authenticated API, dashboard, Telegram webhook, signed ingest/dispatch routes, global stop, D1 job/event/approval ledger |
| D1 | Durable operational state, production QA/approval records, reminders and publishing-request queue |
| R2 | File and media storage |
| Convex | Scheduled studio orchestration and the 5-minute Worker sweep/report pings |
| GitHub Actions | Isolated project workflows, CI, synthetic renders and reviewed deployments |
| Telegram | Single inbound webhook owner for operator commands and callbacks; project engines send outbound status through the shared control plane |

The Worker deploy workflow verifies Cloudflare credentials, idempotently provisions or verifies the existing D1/R2 resources, deploys the Worker, installs runtime secrets and performs live HTTP checks. The downstream Convex deployment workflow generates and synchronizes the separate HMAC cron credential before deploying Convex functions. The Telegram webhook registration workflow is separate and verifies the canonical Worker URL.

## Connected project repositories

OpsHub monitors the current ParadisLabs project repositories:

| Project | Role | Authority boundary |
|---|---|---|
| [TrendScope / English Studio](https://github.com/ParadisLabs/trendscope-studio) | Trends and general-interest video production | Synthetic QA by default; real production remains explicitly gated |
| [Turkish True Crime Studio](https://github.com/ParadisLabs/turkish-true-crime-studio) | Turkish true-crime/documentary pipeline | Evidence-led research and synthetic QA; live production gated |
| [Deep History](https://github.com/ParadisLabs/deep-history-studio) | Historical storytelling with native stick-figure rendering | Synthetic-only smoke tests; editorial and source checks remain separate |
| [ICC Engine](https://github.com/ParadisLabs/icc-engine) | Market-data research, alerts, shadow and paper experiments | No live orders; cTrader adapter is demo/read-only and order methods fail closed |
| [Business Flip](https://github.com/ParadisLabs/flip-broker) | Deal research and deal-state tracking | No purchases, seller messages or reposts; Apify discovery stays off unless explicitly budget-approved |
| [Rwanda Crypto Access](https://github.com/ParadisLabs/rwanda-crypto-access-platform) | RWF/mobile-money and wallet access prototype | Simulation-only; no real money or on-chain transactions |

The five repositories listed in `.gitmodules` are pinned as submodules. After cloning, run:

```sh
git submodule update --init --recursive
```

The superproject pins are advanced deliberately to the audited `main` commits; they are not live floating references. Rwanda remains monitored by OpsHub but is not a dispatch target or submodule.

## Safety and approval boundaries

- The global emergency stop blocks new dispatches. Resuming manual controls does not start jobs automatically and does not cancel workflows already running.
- Dashboard studio launches are deterministic synthetic QA renders, marked non-publishable.
- Real studio production requires its separate research, rights/compliance and operator gates. A successful render is not editorial approval.
- Publishing is **disabled**. The dashboard records idempotent, approval-gated requests only; it does not upload or publicly publish. YouTube private/unlisted and TikTok inbox are request constraints, not enabled upload capabilities.
- ICC remains research/shadow/paper only. The V2 cTrader foundation is demo-only/read-only; order submission, amendment and closing are disabled.
- Business Flip never purchases inventory or sends seller messages/reposts automatically. Its recurring discovery gate is separate from action-only OpsHub callbacks; an Apify result cap is not a dollar spend cap.
- Rwanda Crypto Access remains simulation-only.

## Useful operating documents

- [Dashboard access and troubleshooting](docs/DASHBOARD-ACCESS.md)
- [Current integration map and project boundaries](docs/INTEGRATION-MAP.md)
- [Approval-gated publishing request queue](docs/PUBLISHING-REQUEST-QUEUE.md)
- [Publishing architecture proposal](docs/SOCIAL_PUBLISHING_ARCHITECTURE.md)
- [Agent tooling setup](docs/AGENT-TOOLING-SETUP.md)

## Local verification

From `opshub/`:

```sh
npm ci
npm test
```

The GitHub Actions deployment workflow also runs the Worker regression suite and performs authenticated production checks for the dashboard HTML, live D1-backed snapshot and disabled safety capabilities. See `.github/workflows/deploy.yml` and `.github/workflows/deploy-convex.yml`.

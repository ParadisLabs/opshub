# API & Credentials Requirements — API-Integration Checkpoint

Status: the offline build phase is complete for the shared infrastructure.
Nothing below is required to build, test, or run mock productions. These are the
exact values needed to leave mock mode. **Do not paste secrets into chat or code.**

## Where each value goes

| Location | Used by | Notes |
| --- | --- | --- |
| GitHub Actions secrets (per studio repo) | studio workflows | production pipelines |
| Sites → Secrets (OpsHub preview + production) | OpsHub worker | hub runtime |
| GitHub organization secrets | OpsHub + project workflows | shared credentials; currently 17 org secrets are available to all seven repositories |
| OpsHub repository Actions secrets | Worker deployment and ops workflows | `DASHBOARD_PASSWORD`, `CONNECTIONS_ENCRYPTION_KEY`, `GEMINI_API_KEY_BACKUP`, `HUB_CRON_SECRET` (unique to OpsHub); `OPSHUB_GITHUB_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` shadow organization secrets |
| Convex deployment credentials | `deploy-convex.yml`, `convex-config-check.yml` | canonical `CONVEX_DEPLOY_KEY`; temporary `CONVEX_DEPLOY_KEY_1` is a preview key and is not production-safe |
| Convex URLs | deployment identity checks and studio quota ledger | canonical `CONVEX_URL`, `CONVEX_SITE_URL`; temporary `CONVEX_URL_1`, `CONVEX_SITE_URL_1` are mapped as fallbacks pending rename |
| Convex environment variables | `report.sweepPing`, `/flipwatches` | `HUB_URL` + `HUB_CRON_SECRET` + `HUB_WEBHOOK_SECRET` |

`HUB_WEBHOOK_SECRET` must be the **same value** in the Worker, Convex
(`/flipwatches` read auth), and every project that signs requests to OpsHub. `HUB_CRON_SECRET` is a separate key shared only
between the Worker and Convex for scheduled maintenance/report calls.
`DASHBOARD_PASSWORD` is a separate operator-only password and must never be
reused as either HMAC secret.

The GitHub organization-level Cloudflare credentials are deployment credentials.
They are not automatically copied into Worker runtime secrets.

## Required to run real productions

| Variable | Provider | Purpose / scope | Required by |
| --- | --- | --- | --- |
| `GROQ_API_KEY` | Groq | chat completions; no special scope | writing stage |
| `GEMINI_API_KEY` | Google AI | backup reasoning; generateContent | writing fallback |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare | account id (not a secret, but keep private) | images |
| `CLOUDFLARE_API_TOKEN` | Cloudflare | Worker deploy + D1/R2 provisioning; Workers AI permissions if studio image adapter uses it | deploy + images |
| `TELEGRAM_BOT_TOKEN` | Telegram (BotFather) | one bot may serve all projects | delivery |
| `TELEGRAM_CHAT_ID` | Telegram | numeric chat id | delivery |
| `TELEGRAM_WEBHOOK_SECRET` | Telegram | webhook secret token; required for inbound webhook requests | webhook auth |
| `HUB_URL` | OpsHub | `https://<worker-host>` | Worker callbacks, studio event feed and Telegram webhook registration (not Convex HTTP Actions) |
| `CONVEX_SITE_URL` | Convex | `https://<deployment>.convex.site` | Studio image-quota reservations at `/ai-usage/reserve` |
| `HUB_WEBHOOK_SECRET` | OpsHub | HMAC key for project webhooks, job writes and file operations | auth |
| `HUB_CRON_SECRET` | Operator-generated | HMAC key for Convex `/sweep` and `/report-tick` calls only | scheduled calls |
| `DASHBOARD_PASSWORD` | Operator-generated | HTTP Basic password for dashboard and private operator/read APIs; stored as an org secret and injected into Worker on deploy | dashboard access |
| `HUB_GITHUB_TOKEN` | GitHub | classic PAT with `repo` (or fine-grained: Contents read/write + Actions read/write) | dispatch + status |

## Required only for stock media

Consumed by the OpsHub Worker's media library gateway (`worker/media.js`), which
searches images and videos, caches results for 24 hours and stages chosen assets
into the R2 `FILES` bucket. Studios reach it through OpsHub.

| Variable | Provider | Scope |
| --- | --- | --- |
| `PIXABAY_API` | Pixabay | read-only API key |

Wikipedia needs no key.

## Scheduled jobs (default-off)

The Convex cron definitions remain present, but handlers return without doing
work unless explicitly enabled in the Convex environment:

| Variable | Effect when set to `true` |
| --- | --- |
| `STUDIO_SCHEDULING_ENABLED` | allows scheduled studio dispatches |
| `WEEKLY_DIGEST_ENABLED` | sends the weekly Telegram operations digest |
| `YOUTUBE_STATS_ENABLED` | polls the YouTube Data API and stores snapshots |

Business Flip's scheduled Apify scan is separately gated by the repository
variable `FLIP_SCHEDULING_ENABLED`; manual workflow dispatch remains available.
No workflow in this deployment sets any of these flags.

## Publishing (deliberately not wired)

| Variable | Provider | Scope | Gate |
| --- | --- | --- | --- |
| `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` / `YOUTUBE_REFRESH_TOKEN` | Google Cloud OAuth | `youtube.upload` | human approval + explicit enable |
| `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` / `TIKTOK_REFRESH_TOKEN` | TikTok Developers | `video.publish` | human approval + explicit enable |
| `META_APP_ID` / `META_APP_SECRET` / `META_ACCESS_TOKEN` | Meta Graph | `instagram_content_publish` | human approval + explicit enable |

Publishing stays disabled in code regardless of credentials
(`publishing_enabled: false`, `MockPublisher` requires `authorized=True`).

## Setup sequence

1. Keep one Telegram bot as the target for the OpsHub central interface.
2. Put genuinely shared credentials in GitHub organization secrets scoped to
   the public repositories; do not duplicate the same values in each public
   studio repository.
3. The private Rwanda repository is excluded by the current `Public repositories`
   secret scope. Do not assume it can read those secrets; keep its credentials
   separate unless the organization secret scope is deliberately changed.
4. Until legacy studio notifications are fully routed through OpsHub, retain
   only the repo-specific chat destination needed by each current workflow.
5. Generate `HUB_WEBHOOK_SECRET` once and store the same value in the Worker,
   Convex environment (for `/flipwatches`), and every project that signs requests.
6. Generate `TELEGRAM_WEBHOOK_SECRET` once and store it in the Worker and the
   OpsHub Actions secret used by `register-webhook.yml`.
7. Generate `DASHBOARD_PASSWORD` (at least 32 random characters) and store it
   as an OpsHub repository Actions secret (not an organization-wide secret). The deploy workflow
   injects it into the Worker; it is not a duplicate of any HMAC key.
8. Set `HUB_URL` to the deployed Worker origin and add `HUB_GITHUB_TOKEN`
   to the Worker runtime for repository dispatch.
9. If the Convex scheduled sweep is retained, set the matching `HUB_CRON_SECRET`
   in the Convex environment and Worker runtime. The scheduled caller signs
   `/sweep` and `/report-tick`; the Worker workflow does not deploy Convex.
9. Deploy the Worker from the OpsHub `main` branch, then verify:

```bash
curl -s https://<hub>/api-readiness | python3 -m json.tool   # names only, no values
```

## Verification checklist (run after credentials exist)

- `GET /api-readiness` shows each provider `configured` (not yet `operational`).
- Run one provider check per adapter (Groq models list, Gemini models list,
  Cloudflare AI models search) before trusting a production run.
- Trigger one `short` production in `test` mode; confirm the studio reports
  `running` → `quality_review` → `awaiting_approval` on `/jobs`.
- Confirm Telegram delivery of the render.
- Confirm `/api-readiness` still reports `publishing_enabled: false`.

## Known limitations at this checkpoint

- No live AI generation has been executed in this workspace (no credentials).
- No public publishing path is enabled, by design.
- Cloudflare deployment is separate from runtime provider setup. The deploy
  workflow provisions/reuses D1 and R2, but the Worker still needs its runtime
  secrets set before private routes and signed integrations become operational.

## Dashboard and verification tools

| Surface | Purpose |
| --- | --- |
| `GET /dashboard` | read-only operator view: studio cards, productions, API readiness, review queue |
| `npm run preflight` | deployment readiness: config, bindings, manifests, secret scan, env names |
| `python3 -m unittest discover -s opshub/shared/tests` | offline suites; render tests run only when ffmpeg/ffprobe are on PATH |

Dashboard writes are intentionally disabled: approvals remain signed actions via
Telegram `/approve <job_id>`, and publishing stays off even after approval.

FFmpeg without a system install (no root needed):

```bash
python3 -m venv /tmp/ffvenv
/tmp/ffvenv/bin/pip install static-ffmpeg
export PATH="$(/tmp/ffvenv/bin/python -c 'from static_ffmpeg import run; print(run.get_or_fetch_platform_executables_else_raise()[0].rsplit("/",1)[0])'):$PATH"
```

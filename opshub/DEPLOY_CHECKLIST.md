# OpsHub deployment checklist

Exact commands, in order. Nothing here publishes, trades, or spends money on its
own. Run every step yourself and read the output; a dispatch is not a finished
production.

## 0. Prerequisites

| Item | Value |
| --- | --- |
| Node | 20+ (this repo tested on 26) |
| Wrangler | 4.x via `npx wrangler@4` |
| Cloudflare account | with Workers, D1 and R2 available |
| Cloudflare API token | account-scoped Workers Scripts Write, D1 Read/Write, Workers R2 Storage Read/Write |
| GitHub org secrets | `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` available to `ParadisLabs/opshub` |
| Python (studios) | 3.11+ for `job_report.py` |

## 1. Local gate (must be green before touching production)

```bash
cd opshub
npm ci --no-audit --no-fund
npm run preflight
npm test
cd ..
python3 -m unittest discover -s opshub/shared/tests
```

The GitHub PR checks run the same Worker regression suite, syntax-check all
Worker modules and Convex TypeScript, lint every GitHub Actions workflow, and
check the Cloudflare provisioning script. The Cloudflare deploy workflow
performs resource provisioning and deployment only after merge to `main`.
FFmpeg is optional; render tests skip when it is unavailable.

## 2. Required secrets (names only — never paste values into chat or git)

Worker runtime secrets are separate from GitHub's deployment credentials. Set each required runtime secret with `npx wrangler@4 secret put <NAME>` from `opshub/` (or Workers & Pages → the `opshub` Worker → Settings → Variables and Secrets). Never copy a secret value into GitHub logs or chat.

| Secret | Purpose | Where it is set |
| --- | --- | --- |
| `HUB_WEBHOOK_SECRET` | HMAC key for project events, job writes, file operations and Convex Flip-watch reads | Worker + Convex + project secrets |
| `HUB_CRON_SECRET` | separate HMAC key for scheduled `/sweep` and `/report-tick` calls | Worker + Convex environment |
| `DASHBOARD_PASSWORD` | HTTP Basic password protecting dashboard and private operator APIs | OpsHub repository Actions secret; workflow installs it as Worker secret |
| `TELEGRAM_BOT_TOKEN` | commands, alerts and webhook registration | Worker + OpsHub Actions secret |
| `TELEGRAM_CHAT_ID` | chat allowed to approve | Worker |
| `TELEGRAM_WEBHOOK_SECRET` | required Telegram webhook request authentication | Worker + OpsHub Actions secret |
| `HUB_GITHUB_TOKEN` | repository_dispatch to the studios (repo scope) | Worker |
| `CONVEX_DEPLOY_KEY` | manual Convex deployment only | OpsHub GitHub Actions secret |
| `CLOUDFLARE_API_TOKEN` | GitHub Actions deploy + D1/R2 provisioning | GitHub organization secret; scoped to OpsHub |
| `CLOUDFLARE_ACCOUNT_ID` | same | GitHub organization secret; scoped to OpsHub |
| `GROQ_API_KEY`, `GEMINI_API_KEY` | studios (not the hub) | studio repos |
| `HUB_URL` | deployed hub origin for project callbacks and Telegram webhook registration | Worker + OpsHub Actions + studio GitHub secrets |

Repository variables already in `wrangler.jsonc`: `GITHUB_OWNER`, `FILES_BUCKET`.

Generate a unique dashboard password (do not reuse either HMAC secret), then
store the generated value as the repository Actions secret `DASHBOARD_PASSWORD`
in `ParadisLabs/opshub` only. The deploy workflow installs it into the
Worker after deployment and refuses to deploy if it is missing. Dashboard
login uses HTTP Basic username `operator` and this password:

```bash
openssl rand -hex 32
```

Generate a Telegram webhook secret if one does not already exist, and store the
same value as a Worker secret and an OpsHub GitHub Actions secret:

```bash
openssl rand -hex 32 | npx wrangler@4 secret put TELEGRAM_WEBHOOK_SECRET
```

## 3. Automated Cloudflare deployment

The `Deploy` workflow runs tests on pull requests, but it deploys only after a
push to `main` (or manual dispatch on `main`). It reads the existing
organization secrets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`.
Do not create duplicates.

The workflow idempotently reuses or creates the D1 database named `opshub`
and R2 bucket named `files`, writes the D1 UUID into the temporary checkout
for that run, then deploys the Worker. It never deletes or replaces storage.
The token must be scoped to the correct Cloudflare account and include:
- Worker upload/deployment: `Workers Scripts Write` (or a Workers Editor/Admin
  role that includes the required script-write permission)
- D1 list/create: `D1 Read` or `D1 Write` for listing, plus `D1 Write` to
  create a missing database
- R2 list/create: `Workers R2 Storage Read` or `Workers R2 Storage Write`
  for listing, plus `Workers R2 Storage Write` to create a missing bucket

A permission failure stops the workflow before Worker deployment. See the
official [Worker upload permissions](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/),
[D1 list/create permissions](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/list/),
and [R2 bucket list/create permissions](https://developers.cloudflare.com/api/resources/r2/subresources/buckets/).

This workflow deploys only the Cloudflare Worker. It does not deploy Convex
or alter the existing Convex cron configuration.

The workflow requires the OpsHub repository secret `DASHBOARD_PASSWORD` and
writes it to the Worker after deploy, so the dashboard never remains publicly open.
Project-to-hub calls use `HUB_WEBHOOK_SECRET`; scheduled Convex calls use the
separate `HUB_CRON_SECRET`; dispatch requires `HUB_GITHUB_TOKEN`. The
Cloudflare deployment token is not copied into Worker runtime secrets.
Other optional runtime integrations (Telegram, project webhooks and dispatch)
still need their respective Worker secrets set before those integrations are used.

## 4. Manual storage provisioning (fallback only)

The automated deploy workflow provisions or reuses D1 and R2. Do not run this
section after a successful automated deployment. Use it only if the workflow
cannot create resources because the existing token lacks write permissions:

```bash
cd opshub
npx wrangler@4 d1 list
npx wrangler@4 r2 bucket list

# Only if the database is absent:
npx wrangler@4 d1 create opshub
# Copy the returned UUID into d1_databases[0].database_id in wrangler.jsonc.

# Only if the bucket is absent:
npx wrangler@4 r2 bucket create files
```


after manual provisioning, rerun the workflow.

The schema is created by the worker on first request (`ensureTables`), proven
idempotent against a clean database. To inspect production tables:

```bash
npx wrangler@4 d1 execute DB --remote \
  --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
```

Expected: `dispatched, events, jobs, kv, productions, reminders, tgacks` plus
`sqlite_sequence`.

## 5. Manual Convex deployment (separate from the Worker)

Convex is deliberately not deployed by the Cloudflare Worker workflow. When
the Convex changes are ready to apply, use the separate
`Deploy Convex backend (manual)` workflow on `main` and type `DEPLOY`.
It requires `CONVEX_DEPLOY_KEY`. This is the only workflow that deploys
Convex; it does not set any schedule flags. Weekly digest, YouTube polling and
studio scheduling remain no-op unless their explicit flags are set to `true`.

## 6. Deploy the hub

```bash
cd opshub
npm run preflight
npm run deploy
```

Then verify against the deployed origin (`HUB` below):

```bash
curl -s $HUB/health                                   # ok:true
curl -s $HUB/api-readiness                            # publishing_enabled:false
curl -s -o /dev/null -w '%{http_code}\n' $HUB/jobs    # 401 without a signature
curl -s -o /dev/null -w '%{http_code}\n' $HUB/dashboard  # 200 html
```

Unsigned `/jobs` returning 401 is the correct result; a 200 would mean the
secret is missing and the hub is open.

## 7. Wire the studios

In each of `faceless-studio` (trendscope), `faceless-turkce-studio` (true-crime),
`deep-history-studio` (deep-history) set repo secrets `HUB_URL` and
`HUB_WEBHOOK_SECRET`, and confirm the workflow has:

```yaml
env:
  OPSHUB_JOB_ID: ${{ github.event.client_payload.job_id }}
  OPSHUB_STUDIO: <studio-id>
```

Steps `report start`, `report completion` and `report failure` call
`python job_report.py … || true`, so reporting can never abort a render, and a
manual run without `OPSHUB_JOB_ID` is a no-op.

## 8. Smoke test (one studio, one real job)

```bash
BODY='{"schema_version":"1.0","job_id":"smoke-1","studio":"trendscope","topic":"smoke"}'
SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$HUB_WEBHOOK_SECRET" | awk '{print $NF}')"
curl -s -X POST $HUB/jobs -H 'content-type: application/json' \
  -H "x-hub-signature-256: $SIG" -d "$BODY"
curl -s -X POST $HUB/dispatch -H 'content-type: application/json' \
  -H "x-hub-signature-256: $SIG" -d "$BODY"
```

Expect `{"status":"accepted","created":true,...}` and a `202`-style dispatch
receipt. **A dispatch only means GitHub accepted the request**; watch the
Actions run and the dashboard job row before calling it done.

## 9. R2 object round trip

```bash
KEY=media/smoke/a.txt; BODY=hello
H=$(printf '%s' "$BODY" | sha256sum | awk '{print $1}')
S=$(printf "POST\n$KEY\n$H" | openssl dgst -sha256 -hmac "$HUB_WEBHOOK_SECRET" | awk '{print $NF}')
curl -s -X POST $HUB/files/$KEY -H "x-hub-signature-256: sha256=$S" \
  -H 'content-type: text/plain' --data-binary "$BODY"
# read back: signature over GET + key + sha256(empty body)
E=$(printf '' | sha256sum | awk '{print $1}')
G=$(printf "GET\n$KEY\n$E" | openssl dgst -sha256 -hmac "$HUB_WEBHOOK_SECRET" | awk '{print $NF}')
curl -sD - $HUB/files/$KEY -H "x-hub-signature-256: sha256=$G" | head -12
```

Expect `x-checksum-ok: true` and the original bytes. Delete with a `DELETE`
signature over the same canonical string.

## 10. Rollback

```bash
cd opshub
npx wrangler@4 deployments list
npx wrangler@4 rollback <deployment-id>
```

Secrets survive a rollback. R2 objects and D1 rows are untouched; no step here
deletes data.

## 11. What stays off

- Dashboard is read-only: approvals are signed Telegram actions (`/approve <id>`).
- Studio dispatch schedules require `STUDIO_SCHEDULING_ENABLED=true`.
- Weekly digest requires `WEEKLY_DIGEST_ENABLED=true`.
- YouTube statistics polling requires `YOUTUBE_STATS_ENABLED=true`.
- Business Flip's 15-minute Apify schedule requires `FLIP_SCHEDULING_ENABLED=true`; manual runs remain possible.
- Publishing stays disabled even after approval (`publishing_enabled:false`).
- No live trading, no ICC scan, and no unattended paid/API workflows are enabled by this deployment.

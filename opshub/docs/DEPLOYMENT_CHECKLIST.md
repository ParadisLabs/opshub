# ParadisLabs — Deployment Checklist

Single checklist for the OpsHub Worker. Studios deploy by pushing their own
repos (GitHub Actions); they are not part of this procedure.

> **Current state:** nothing in this document has been executed. This workspace
> has no Cloudflare credentials, no `D1_DATABASE_ID` and no `R2_BUCKET_NAME`, so
> every step below is *ready to run*, not *done*. Do not report the Worker as
> deployed until `GET /` answers on a real origin.

---

## 0. Know which backend you are touching

| Workflow | Trigger | What it deploys |
|---|---|---|
| `.github/workflows/deploy.yml` | push / PR | runs the Worker test suite, then `npx convex deploy` (**legacy Convex**) |
| `.github/workflows/deploy-worker.yml` | manual dispatch | builds/validates the Worker; uploads only when `dry_run=false`, then syncs Worker secrets |

`deploy.yml` does **not** deploy the Worker. Nothing in this repo deploys the
Worker automatically.

## 1. Prerequisites (names only — never commit values)

| Name | Where | Needed for |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | GitHub secret / shell | provisioning + deploy |
| `CLOUDFLARE_ACCOUNT_ID` | GitHub secret / shell | provisioning + deploy |
| `D1_DATABASE_NAME` | env (optional) | database name during provisioning |
| `D1_DATABASE_ID` | env at deploy | injected into `wrangler.jsonc` (`database_id` is intentionally empty in the repo) |
| `R2_BUCKET_NAME` | env at deploy | bucket binding (`FILES`) |
| `HUB_WEBHOOK_SECRET` | Worker secret | signing/verification |
| `TELEGRAM_BOT_TOKEN` | Worker secret | bot |
| `TELEGRAM_CHAT_ID` | Worker secret | operator allowlist |
| `TELEGRAM_WEBHOOK_SECRET` | Worker secret | webhook authentication |
| `OPSHUB_GITHUB_TOKEN` | Worker secret | dispatch + telemetry |
| `GROQ_API_KEY` | Worker secret (optional) | conversational replies |
| `HUB_URL` | env at smoke time | smoke test origin |
| `CONVEX_DEPLOY_KEY` | GitHub secret | legacy Convex only |

Production requires the first five Telegram/HMAC names; the Worker refuses to
serve the webhook without them.

## 2. Pre-deploy (local, no credentials)

```bash
cd opshub
npm ci
npm test                     # must be 128/128
npm run preflight            # env-name readiness, no values printed
node scripts/deploy-worker.mjs --dry-run
```

- [ ] 128/128 Worker tests pass
- [ ] `preflight` shows no unexpected FAIL
- [ ] dry run builds without uploading
- [ ] `node --check worker/index.js` is clean
- [ ] every workflow YAML parses
- [ ] emergency stop verified: engage → `/run` refused → clear → dispatch attempted

## 3. Provision (once per environment)

```bash
export CLOUDFLARE_API_TOKEN=…        # never echo it
export CLOUDFLARE_ACCOUNT_ID=…
npm run provision:d1                 # idempotent; prints the database id
npm run provision:r2                 # idempotent; bucket for artifacts
```

- [ ] `D1_DATABASE_ID` captured into the deploy environment
- [ ] bucket name matches the `FILES` binding
- [ ] schema is created lazily by `ensureTables` on first request (no manual migration)

## 4. Deploy

```bash
node scripts/deploy-worker.mjs            # live upload
node scripts/sync-worker-secrets.mjs      # names only, values from env
```

Or the workflow: `Deploy OpsHub Worker` → `dry_run = false`.

- [ ] deploy succeeded
- [ ] secrets synced (names listed, no values in logs)
- [ ] `wrangler.jsonc` not modified with a real id in git

## 5. First-run verification

```bash
curl -s https://<origin>/                     # {"status":"ok"}
HUB_URL=https://<origin> npm run smoke        # 11 read-only checks (no writes)
```

- [ ] `/` returns 200
- [ ] `/dashboard` renders (HTML, no secrets)
- [ ] `/dashboard/snapshot` returns `ok:true`, six engines, `publishing.enabled:false`
- [ ] `/dashboard` shows all six views; on a phone-width screen the tables and
      buttons do not overflow
- [ ] unlock the dashboard with `HUB_WEBHOOK_SECRET`; a wrong value is rejected
      and the controls lock again
- [ ] Connections: required entries are CONNECTED after pressing Test, optional
      ones say OPTIONAL, unavailable ones say UNAVAILABLE
- [ ] Trading view loads the TradingView widget and states that no live feed is
      connected (that statement is correct, not a bug)
- [ ] `/dashboard/control` without the header returns 401
- [ ] `/utilities` lists the registry; `unavailable` entries are honest
- [ ] `/health` lists services and ledger counts
- [ ] register the Telegram webhook (`register-webhook.yml`), then send `/start`
- [ ] `/estop` → `/estop status` → `/estop off` round-trips
- [ ] an unsigned `POST /ingest` returns 401 (not 200)

## 6. Rollback

1. Cloudflare dashboard → Workers → the deployment → **Rollback** to the
   previous version.
2. If the failure is a secret rotation, re-run `sync-worker-secrets.mjs` with the
   previous values.
3. If the failure is schema-related: the schema is additive and idempotent; no
   drop path exists, so roll back code only.
4. Emergency stop can be cleared without a redeploy (`/estop off`).

## 7. Never in a deploy

- No production schedule enablement (`ICC_UNATTENDED_ENABLED`,
  `DEEP_HISTORY_PRODUCTION_ENABLED`, `FLIP_DISCOVERY_ENABLED`, `BRAINROT_*`).
- No publishing approval automation.
- No live trading, custody or payment credentials.
- No secrets in the repo, in workflow files, or in logs.

## 8. Studios (separate deploys)

| Repo | Deploy | Gate |
|---|---|---|
| faceless-studio | push to its own repo; `produce.yml` is manual/dispatch | none needed; tests workflow runs on push |
| faceless-turkce-studio | push; `produce.yml` gated | `BRAINROT_PRODUCTION_ENABLED` |
| deep-history-studio | push; `produce.yml` gated | `DEEP_HISTORY_PRODUCTION_ENABLED` |
| icc-engine | push; `engine.yml` schedule gated | `ICC_UNATTENDED_ENABLED` |
| business-flip- | push; `flip.yml` discovery gated | `FLIP_DISCOVERY_ENABLED` |

Each needs `HUB_URL`, `HUB_WEBHOOK_SECRET`, `OPSHUB_JOB_ID` (injected by the
dispatch payload) and its own provider keys to report status.

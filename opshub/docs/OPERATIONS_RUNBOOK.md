# ParadisLabs — Operations Runbook

For the operator. Everything below is either already wired in the repo or a
command you can run yourself. Nothing here requires a paid service.

---

## 1. Daily checks (2 minutes)

| Check | Where | Healthy looks like |
|---|---|---|
| Hub alive | `GET /` | `{"status":"ok","version":…}` |
| Dashboard | `GET /dashboard` | clock ticks; engines render; no blank page |
| Emergency stop | `GET /dashboard/snapshot` → `emergency_stop.on` | `false` |
| Telemetry | snapshot → `telemetry.github` | `cached` (not `unavailable`/`cached_stale`) |
| Job ledger | Telegram `/jobs` | recent rows with real timestamps |
| Utilities | Telegram `/utilities` or `GET /utilities` | `ok`/`idle`, `stale` only where expected |
| Connections | Dashboard → Connections, or Telegram `/connections` | every required entry is CONNECTED; no ERROR |

If the dashboard is blank, the snapshot failed. It is read-only and never
mutates: check D1 binding first, then `/health`.

## 2. Emergency stop

**Engage (Telegram):** `/estop`
**Check:** `/estop status` (shows when it was engaged and by which chat)
**Clear:** `/estop off`
**HTTP equivalent:** `POST /emergency-stop` with `x-ops-secret: …` and `{"on":true}`
(the secret is never accepted in a query string)

What it stops: every outbound GitHub dispatch — Telegram `/run`, signed
`/dispatch`, the sweep self-heal, the pre/post-news ICC guards, and the admin
debug routes.

What it does **not** do: it does not kill a studio run already executing on
GitHub, and it does not stop the Convex sweep from delivering reminders or
sending reports. Monitoring stays online by design.

Both transitions are written to the job ledger (`kind = emergency_stop`) with
the chat that requested them. If the ledger shows a stop but the dashboard does
not, the `kv` write failed — treat the deployment as untrusted and redeploy.

## 3. Common incidents

| Symptom | Likely cause | Action |
|---|---|---|
| Telegram bot silent | webhook unregistered or secret mismatch | `GET /tg-webhook-info` with `x-ops-secret: …`; if pending updates are climbing, re-register with `register-webhook.yml` or `POST /set-webhook` |
| Bot answers "AI is not configured" | `GROQ_API_KEY` missing | expected; slash commands still work |
| `/run` says "dispatch FAILED" | `OPSHUB_GITHUB_TOKEN` missing/expired, or repo renamed | check the token scope (`repo`), then `/status` |
| `/run` says "Emergency stop is active" | stop engaged | `/estop status`, then `/estop off` if intended |
| Job stuck at `dispatched` | studio workflow never started or never reported | open the repo's Actions tab; the hub will not fake progress |
| Job stuck at `running` for hours | studio crashed mid-run | GitHub run log; then `/cancel <job-id>` |
| Weather "unavailable" | Open-Meteo unreachable or rate-limited | self-heals on next refresh; the dashboard keeps the last good snapshot |
| `telemetry: unavailable` | repo status never cached | expected until the first `/status` or sweep |
| Dashboard blank but `/` is ok | snapshot 500 (D1 missing/corrupt) | `POST /init-db` with `x-ops-secret: …` (a GET returns 405), then redeploy if it persists |
| Reminders not firing | the Convex sweep is down (it drives `/sweep`) | check `convex/crons.ts` deployment; this is the one cross-backend dependency |

## 4. Reading job state honestly

| Status | Meaning |
|---|---|
| `dispatched` | GitHub accepted the dispatch. **Nothing has been produced.** |
| `accepted` | studio acknowledged |
| `running` | studio reports progress |
| `quality_review` | QA ran; verdict lives in `qa` |
| `awaiting_approval` | render exists, nothing is published |
| `approved` | a human approved; publishing is still disabled |
| `blocked` | QA or policy refused |
| `failed` | studio reported failure |
| `cancelled` | final; a studio cannot resurrect it |
| `complete` | finished |

Approval rules: `qa.verdict` must be `pass`, there must be no
`blocking_failures`, and a synthetic fixture can never be approved.

## 5. Routine maintenance

- **Rotate a secret:** update the value in the GitHub/Cloudflare secret store,
  then run the deploy workflow with `dry_run=false` so
  `sync-worker-secrets.mjs` pushes it. Never paste a secret into a chat or an
  issue.
- **Provision a fresh database:** `npm run provision:d1` (needs
  `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`), then deploy. The script is
  idempotent and refuses to run without credentials.
- **Verify a deployment:** `HUB_URL=https://… npm run smoke` (8 read-only
  checks; no writes, no spend).
- **Re-run everything locally:** see §6.

## 6. Local verification commands

```bash
cd opshub                 && npm ci && npm test        # 128 tests
cd icc-engine             && python3 -m unittest discover -s tests   # 63
cd business-flip-         && python3 -m unittest discover -s tests   # 31
cd faceless-turkce-studio && python3 -m unittest discover -s tests   # 84
cd deep-history-studio    && python3 -m unittest discover -s tests   # 40
cd faceless-studio        && python3 -m unittest discover -s tests   # 21
```

All suites are offline: network is blocked or mocked, no provider credits are
spent, no GitHub dispatch is attempted.

## 7. Rollback

| Change | Rollback |
|---|---|
| Worker code | Cloudflare dashboard → Workers → deployments → select previous version → rollback |
| Worker secrets | re-run `sync-worker-secrets.mjs` with the previous values |
| D1 schema | additive only (`CREATE TABLE IF NOT EXISTS`); no destructive migration exists |
| Studio workflow | `git revert` the workflow commit; schedules are gated, so a revert cannot start a run by itself |
| Emergency stop | `/estop off` — no redeploy needed |

## 8. What is never done automatically

Publishing, purchases, seller contact, deal reposting, live broker orders, real
crypto transfers, and enabling any of the `*_ENABLED` schedule flags. Each needs
a human decision and an explicit variable.

## 9. The dashboard

Open `/dashboard`. The page works signed out: it shows the sanitized snapshot
(engines, jobs, activity, weather, connection status) and hides job detail,
artifacts and trading events.

**To use the controls**, type `HUB_WEBHOOK_SECRET` into the unlock field. It is
held in that tab's `sessionStorage`, sent only in the `x-ops-secret` header, and
cleared by **Lock** or on a 401. It is never written to `localStorage`, the URL
or a cookie.

| Control | What it really does |
|---|---|
| Dispatch | Creates the production row, then asks GitHub for a `repository_dispatch`. A 502 means GitHub refused; the job stays `dispatched` with no work started. |
| Approve | Allowed only from `quality_review` / `awaiting_approval` **and** only when QA passed, is not synthetic and has no blocking failures. Records a decision; uploads nothing. |
| Reject | Sets `cancelled` with `rejected by operator`. Cancelled is final. |
| Retry | Moves a failed/blocked job back to `accepted`, stage `research`, 0%. |
| Cancel | Sets `cancelled`; refused when the job is already complete. |
| Emergency stop | Writes the stop state and one ledger row, exactly like `/estop`. Dispatch refuses everywhere while it is on. |
| Test connection | One read-only provider call; the result is cached in D1 and shown as the badge. |
| Artifacts | Lists `jobs/<job_id>/` in R2 and mints 15-minute signed links. |

### When something looks wrong

| Symptom | Cause | Fix |
|---|---|---|
| Controls locked after a refresh in a new tab | secret is session-scoped by design | unlock again |
| 401 on every action | wrong secret, or the Worker secret changed | rotate `HUB_WEBHOOK_SECRET` and re-sync the studios |
| 403 `cross-origin write refused` | page served from an origin that is not `HUB_URL` and not the request origin | set `HUB_URL` to the canonical origin |
| 429 | in-isolate limiter (30 actions/min, 6 probes/min) | wait and retry |
| "cached snapshot" banner | the live snapshot failed | check `/dashboard/snapshot`; the page still shows the last good data and its timestamp |
| Trading view says no live feed | correct — ICC is shadow/paper and the hub receives events only | connect nothing; this is not a fault |
| Connection badge says PRESENT — TEST | the key exists but no test has run | press Test connection |

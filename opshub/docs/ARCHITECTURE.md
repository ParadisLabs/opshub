# ParadisLabs — Architecture

Last verified: 2026-12-01 (local, offline). Nothing in this document was verified
against a deployed origin: no Cloudflare credentials are available in this
workspace (see `DEPLOYMENT_CHECKLIST.md`).

Status words used here:

- **tested** — an automated test in this repo exercises it and passes.
- **implemented** — the code exists and is wired, but nothing has run it live.
- **external** — depends on a service this workspace cannot reach.

---

## 1. The ecosystem

| Repo | Role | Runtime | Automation | Safety posture |
|---|---|---|---|---|
| **opshub** (this repo) | Control plane: Telegram operator, dashboard, job ledger, reminders, artifact storage | Cloudflare Worker (Hono) + D1 + R2; legacy Convex backend still deploys on push | Manual `deploy-worker.yml`; Convex cron pings `/sweep` | Publishing disabled; all writes signed or admin-only |
| **faceless-studio** | English short-form media ("TrendScope") | GitHub Actions + Python 3.12 | `produce.yml` (dispatch/manual), `listen.yml`, `sync-state.yml` | Manual/dispatch only; tests added |
| **faceless-turkce-studio** | Turkish true-crime media | GitHub Actions + Python | `produce.yml` gated by `BRAINROT_*` flags | Manual only; 84 tests |
| **deep-history-studio** | Turkish-language history documentaries | GitHub Actions + Python | `produce.yml`; daily `schedule` gated by `DEEP_HISTORY_PRODUCTION_ENABLED` | Manual by default; 40 tests |
| **icc-engine** | Trading intelligence / risk firewall | GitHub Actions + Python | `engine.yml`; 10-minute `schedule` gated by `ICC_UNATTENDED_ENABLED` | Paper/shadow only, fail-closed risk; 63 tests |
| **business-flip-** | Electronics/vehicle deal bridge | GitHub Actions + Python | `flip.yml`; discovery opt-in via `FLIP_DISCOVERY_ENABLED` | No purchases, no seller contact; 31 tests |
| **rwanda-crypto-access-platform** | Simulated wallet / RWF accounting | unknown | unknown | **Not present in this workspace — unaudited** |

Each studio is an independent git clone nested inside the OpsHub working tree.
They are **not** submodules; git operations must be run per directory.

---

## 2. OpsHub internals

| Module | Responsibility |
|---|---|
| `worker/index.js` | Hono app: Telegram webhook, dashboard, `/ingest`, `/jobs` helpers, weather/news/calendar/maps/AI, reminders, sweep, emergency stop, dispatch choke point |
| `worker/productions.js` | Production job contract: `/jobs`, `/jobs/:id/status`, `/approve`, `/cancel`, `/retry`, `/dispatch`, `/api-readiness` |
| `worker/files.js` | Signed R2 upload/download (`/files/*`), path and content-type validation |
| `worker/dashboard.js` | Client-rendered control surface: six views (Overview, Jobs, Trading, Flip, Publishing, Connections), actions, mobile layout, TradingView widget |
| `worker/utilities.js` | Declarative utilities registry (source, requirements, last success, staleness) |
| `worker/connections.js` | Declarative connection registry: env names, scopes, official links, probe id, honest status derivation |
| `worker/control.js` | Control-plane helpers: constant-time secret compare, same-origin check, rate limiter, signed artifact links, derived trading/flip/publishing views, safe probes |

`opshub/index.js` at the repo root is a **checked-in bundled build artifact**
(contains `hono`). It is not the entry point; `wrangler.jsonc` points at
`worker/index.js`. Do not edit it by hand.

### Request surface (public, read-only)

| Route | Purpose |
|---|---|
| `GET /` | Liveness + version |
| `GET /dashboard` | HTML control surface (no secrets, no server-side fetches) |
| `GET /dashboard/snapshot` | Sanitized JSON: server time, local time, weather state, six engines, jobs, emergency stop, publishing state, telemetry freshness, utilities, connection status, activity, flip deals, redacted trading note |
| `GET /utilities` | Utilities registry: source, configured?, last success, staleness |
| `GET /health` | Services, ledger counts, webhook health |
| `GET /repos` | Registered dispatch targets |
| `GET /dashboard/data` | Legacy 50-row production feed (superseded by the snapshot) |

Everything that writes, or that exposes reminder text or job detail, requires
either an HMAC signature (`x-hub-signature-256`) or the admin secret. See
`SECURITY.md`.

### Operator control surface (secret in `x-ops-secret`, same-origin)

| Route | Purpose |
|---|---|
| `GET /dashboard/control` | Full job rows with QA, connection probes, recorded trade/flip events, publishing queue |
| `POST /dashboard/action` | `dispatch`, `cancel`, `retry`, `approve`, `reject`, `estop` — same primitives as Telegram |
| `POST /dashboard/test-connection` | Runs one read-only probe and stores the result in D1 |
| `GET /dashboard/artifacts?job_id=` | Lists `jobs/<id>/` objects with 15-minute signed links |
| `GET /dashboard/artifact?key=&exp=&sig=` | Streams one signed artifact (no secret in the URL) |

### Data model (D1, created idempotently by `ensureTables`)

| Table | Key | Contents |
|---|---|---|
| `productions` | `job_id` | Studio job state: status, stage, progress, output, QA, approval |
| `jobs` | `job_id` | Append-only ledger of every event, dispatch, command and stop |
| `events` | `event_id` | Ingested studio/engine events (replay-safe) |
| `reminders` | `id` | One-shot and repeating reminders |
| `kv` | `k` | Settings, caches (weather, calendar, headlines, repo status), emergency stop |
| `tgacks` | `(target, message_id, data)` | Telegram button presses relayed to the engine |
| `dispatched` | `dedup_key` | Dispatch de-duplication |

R2 (`FILES`) holds artifacts. Keys are signed on read; nothing in the bucket is
publicly listable.

---

## 3. Deployment topology (two backends — read this before deploying)

```
GitHub push ──▶ .github/workflows/deploy.yml
                 ├─ job: test      → node --test opshub/worker tests
                 └─ job: deploy-legacy-convex → npx convex deploy   (Convex)

Manual ──────▶ .github/workflows/deploy-worker.yml (workflow_dispatch)
                 ├─ job: test → node --test test/*.test.mjs
                 ├─ dry_run=true  → scripts/deploy-worker.mjs --dry-run
                 ├─ dry_run=false → scripts/deploy-worker.mjs   (wrangler deploy)
                 └─ then scripts/sync-worker-secrets.mjs         (dry_run=false only)
```

| Responsibility | Owner today |
|---|---|
| Telegram bot, dashboard, job ledger, ingest, R2 | **Worker** (`worker/`) |
| 5-minute sweep, report tick, studio schedules | **Legacy Convex** cron (`convex/crons.ts`) calling the Worker |
| Scheduled studio dispatch | Convex `dispatch.runDueSchedules` (paused unless enabled) |

The two backends are not interchangeable: removing `convex/` would silently
stop the sweep. Decide ownership before deleting anything.

---

## 4. Control and data flow

**Dispatch (hub → studio).** Telegram `/run <target>` or a signed `POST /dispatch`
→ de-duplication check → `createProduction` row → GitHub `repository_dispatch`
(`opshub.produce`, `icc.run`, `opshub.flip`) → studio workflow starts.
A successful dispatch is **not** a production: the job stays `dispatched` until
the studio reports progress.

**Status (studio → hub).** `job_report.py report(status, stage, progress, ...)`
→ signed `POST /jobs/:id/status` → `productions` updated, ledger appended.

**Events (studio → hub).** `hub.py emit(type, series_id, episode_number, ...)`
→ signed `POST /ingest` → stored once per `event_id`; falls back to legacy
`/emit` for older hubs.

**Reads (operator).** The public dashboard reads only the sanitized snapshot and
never triggers a fetch, a write or a spend. With the operator secret unlocked it
additionally calls `/dashboard/control`; every control action is an explicit
POST through `/dashboard/action`, which reuses the same production and dispatch
primitives as Telegram — there is no second control path.

Every outbound GitHub dispatch passes through one function
(`dispatchGitHubDetailed`) which refuses when the global emergency stop is on.
That single choke point covers `/run`, `/dispatch`, the news guards, the sweep
self-heal and the admin debug routes.

---

## 5. Fail-closed decisions

| Situation | Behaviour |
|---|---|
| `ENVIRONMENT=production` and any of `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_CHAT_ID` missing | webhook returns 503, no command executes |
| Chat id not in `TELEGRAM_CHAT_ID` | 403, no command executes |
| `HUB_WEBHOOK_SECRET` missing | ingest/jobs return 503 rather than accepting unsigned writes |
| Emergency stop ON | every dispatch returns refusal (HTTP 409); monitoring stays read-only |
| Emergency stop state unreadable (no D1) | dispatch refuses (never "assume off") |
| Weather/calendar/RSS unreachable | reported as unavailable/stale, never fabricated |
| GitHub telemetry never fetched | dashboard says `unavailable`, not "healthy" |
| Discovery/schedule flags unset | ICC, Deep History and Flip scheduled runs are inert |

---

## 6. Structural debt (known, not hidden)

1. `opshub/index.js` tracked bundle duplicates `worker/`.
2. `/dashboard/data` (legacy) and `/dashboard/snapshot` coexist.
3. `convex/` legacy backend still deploys on push with unclear ownership.
4. Rate limiting is per-isolate only (see `SECURITY.md`); a Cloudflare rule is still recommended.
5. Admin GETs still accept the secret in the query string; dashboard writes are header-only.
6. `worker/tg.js` is an unreferenced legacy module with uninstalled imports and
   SQL that D1 does not support. It does not parse into a loadable bundle and is
   not used: the live command router is `handleCommand()` in `worker/index.js`.
   It is left in place rather than deleted, with a warning header.
7. `rwanda-crypto-access-platform` has no checkout and no hub integration, so it
   appears in the utilities registry as `unavailable` rather than being omitted.

# ParadisLabs implementation ledger

Status vocabulary used here, and nowhere looser:
`planned` · `implemented` · `unit-tested` · `integration-tested` · `locally verified` ·
`deployed` · `production-verified` · `owner authorization required` · `blocked` · `deferred`.

A feature is only `deployed` when the production URL serves it, and only
`production-verified` when it was exercised on that URL.

## Environment facts (2026-12-06)

- Production dashboard: `https://opshub.landryparadis012.workers.dev` →
  `{"status":"ok","version":"3.9.3","mode":"dashboard-first"}`, `/dashboard` → `401` (HTTP Basic).
- That build matches branch `main`; `main` has no `/social/*` routes, no `worker/social.js`
  and no browser runner.
- `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `D1_DATABASE_ID`, `R2_BUCKET_NAME` are **not**
  present in this build environment. `.github/workflows` is not on `main`, and the Actions API
  reports `deploy-worker.yml` as `404 Not Found` — **there is no CI job that deploys the worker**.
  `scripts/deploy-worker.mjs` refuses without those four values.
- The Sites project `opshub-hub` is a separate, stale deployment (`v3.3.0`, built 2026-10-30,
  `/dashboard` → 404). It is not the dashboard the owner uses and was not modified.

## Repository audit

| Repository | Branch | Commit | Purpose | Notes from this pass |
|---|---|---|---|---|
| `ParadisLabs/opshub` | `feat/dashboard-social-integration` | see below | Command centre: dashboard, D1/R2, lifecycle, research, media, schedules, social | Redesigned navigation + project workspaces, social centre integrated on the production lineage |
| `ParadisLabs/trendscope-studio` | `main` | `d8dedb1` | English short-form studio pipeline (Python) | Inspected only; no change. Tests not run in this pass |
| `ParadisLabs/turkish-true-crime-studio` | `main` | `d85ece0` | Turkish studio + QA→OpsHub adapter | Inspected only; no change |
| `ParadisLabs/deep-history-studio` | `main` | `854db58` | Historical documentary pipeline | Inspected only; no change |
| `ParadisLabs/icc-engine` | `main` | `72d1022` | Market research, shadow/paper trading | Inspected only; no change |
| `ParadisLabs/flip-broker` | `main` | `f5defc1` | Deal discovery and evaluation | Inspected only; no change |
| `rwanda-crypto-access-platform` | — | — | Excluded by the mandate | **Excluded** |

A previous audit branch (`audit/p0-dashboard-snapshot-safety`, `30234f1`) is **not** a superset of
`main`: it deletes `providers.js`, `media.js`, `research.js`, `scheduler.js`, `weather.js` and
`lifecycle.js`, drops the Schedules/Research/Media views and removes the `/dashboard` auth gate.
It was therefore not merged; its social module and browser runner were ported onto `main` instead.

## OpsHub dashboard — what changed

- Primary navigation reduced to eight sections with icons:
  Overview · Projects · Research · Markets · Deals · Connections · Activity · Settings.
- **Projects** is a grouped directory (Content studios / Intelligence & financial systems) with
  one card per project: Faceless Studio, Faceless Türkçe, Deep History, ICC, Business Flip.
  Each card shows the project's real persisted lifecycle state and opens its workspace.
- Each studio workspace exposes Start / Pause / Resume / Stop (persisted operator intent),
  Recover stale, Run now (real GitHub dispatch), its assigned social accounts and its own
  production jobs. Nothing else is offered because nothing else is real.
- Contextual tabs: Operations + Schedules under Activity; Research + Media under Research;
  Overview/Accounts/Publishing/Media inside each studio; Deals + Activity for Business Flip.
- Visual system: gradient surfaces, project accent colours, inline SVG icon set, live pulse
  indicator, card hover/entry motion, reduced-motion support, dark and light themes
  (theme stored in the browser only), responsive layout down to 390 px.
- Settings now owns Operational safeguards plus an honest security summary
  (Basic auth, AES-GCM token storage, signed single-use OAuth state, owner-controlled
  publishing/trading).

## Social Account Centre

- Added on `main`: `worker/social.js`, `/social/*` routes, dashboard tab, 22 tests.
- Authorisation uses the dashboard's HTTP Basic gate, not a pasted ops secret.
- A pasted channel URL creates `awaiting_authorization`; only a completed OAuth exchange with a
  verified identity marks an account connected.
- Publishing upload is deliberately **not implemented**: it needs owner app credentials and
  platform review before it can be exercised honestly.

## Tests actually run

| Command | Result |
|---|---|
| `cd opshub && npm test` | 268 pass / 0 fail |
| `node --test test/social.test.mjs` | 22 pass / 0 fail |
| `node scripts/verify-dashboard.mjs` (1440×900, 834×1112, 390×844) | 54 checks, 0 failed, 0 console errors |
| Backend curl against `wrangler dev` + local D1 | `401` unauthenticated; slot created `awaiting_authorization`; `/social/authorize` `503 provider_not_configured`; `/social/publishing-target` `409 no_connected_account` |

## Phase 6A — ICC signals in OpsHub (2026-12-07)

**The gap.** ICC generated a setup, stored it in its own SQLite ledger and sent it to
Telegram. Nothing else ever received it: `/ingest` carried only `trade.opened` and
`trade.closed`, and the dashboard's Markets view reported workflow telemetry alone.

**Two independent faults, both fixed.**

1. The engine never emitted signals. `record_signal` now queues the same setup into the
   durable outbox that `hub_sync` already drains, one row per setup+status, so a repeated
   scan cannot duplicate it and a failed send is retried on the next run (PR #25).
   `hub_sync` also backfills the last 14 days of ledger rows whose event id is absent,
   capped at 25 per run (PR #26).
2. **Every sync had been silently rejected.** Production answers `403` to the default
   `Python-urllib` User-Agent before the signature is checked. Measured against the live
   worker: `Python-urllib/3.11` → 403; `ICC-Engine/1.1`, `OpsHub-Sync/1.0`,
   `python-requests/2.31.0`, `aiohttp`, an empty agent and any browser agent → 401 (the
   app's own signature check). `hub_sync` and `hub_acks` now identify themselves (PR #27).

**Hub side.** `worker/signals.js` stores signals in `icc_signals` + `icc_signal_events`.
Status only advances (pending → rejected/dismissed/opened → closed), so a replayed
`pending` cannot reopen a closed signal, and re-delivery never creates a second row. A
malformed payload is refused, not guessed at. `GET /dashboard/signals` and
`GET /dashboard/icc/candles` sit behind the same Basic gate as every other panel.

**Dashboard.** The Markets workspace lists stored signals, filters by status and
instrument, opens a detail view, and plots the provider candles the setup came from with
entry/stop/target lines and a signal marker. Three timeframes are switchable. When the
provider returns nothing the panel says so — no candle or level is invented.

**Evidence.** OpsHub: 286/286 tests (18 new). Browser: 14/14 checks in
`scripts/verify-icc-signals.mjs` against a local worker with real D1 and live Yahoo bars
(160 candles, status filter narrowing 2 → 1). ICC: **99/99** tests on `main` (`python3 -m unittest discover -s tests` → `Ran 99 tests`, `OK`). The earlier 69 vs 99 confusion is settled: the stale local submodule checkout (72d1022) really does run 69 and passes, and current `main` runs 99 and passes — the difference is the checkout, not a failure. Production engine run
`47801202152` on `290a56b`: `hub_sync: done — 15 sent, 0 pending retry`, every POST
`-> 200`, with the 14 backfilled signals included.

**Not verified.** The rendered production panel itself: `/dashboard` is behind
`DASHBOARD_PASSWORD`, which this environment does not hold. The stored rows behind it are
confirmed by the 200 responses and by the local end-to-end run, not by reading production
D1 directly.

**Still research-only.** A signal is not an executed trade. Live execution, broker
connection and order placement remain disabled; no outcome is inferred unless the engine
itself recorded one.

## Phase 6B — signal outcomes, performance and broker import

**Question answered:** what happened after the alert. Every answer is derived from the
same public candle series the chart already shows, by rules that are written down,
versioned (`icc-outcome-v1`) and testable.

**Rules (`worker/signal_outcomes.js`).** Only bars that open strictly after the signal's
`created_at` are eligible, so the bar the setup was derived from can never be used as
evidence. A fill is modelled at the signal's own entry price, and the direction it fills
from comes from the reference bar's close (a pullback entry fills on a dip, a breakout
entry fills on a push). The entry bar is excluded from exit checks because intrabar order
is unknown; a bar that touches both stop and target resolves as a **stop** and is flagged
`ambiguous`. A setup that is never filled inside its entry window **expires**; one that
closes beyond its stop before the fill is **invalidated** with no position and no P&L. A
position still open at the hold limit is **closed** at the last close. Missed targets are
never back-filled.

**States.** `pending → entry_reached → target_reached | stop_reached | expired |
invalidated | closed`. Terminal states are final: re-evaluation returns `preserved` and
never rewrites a closed outcome. Every state change appends to
`icc_signal_outcome_events`, so the history is auditable, and `icc_signals.status` mirrors
the same fact (`opened` on fill, `closed` on resolution). Each outcome stores provider,
interval, bar count, first/last bar, rule version and fetch time as provenance.

**Performance (`GET /dashboard/icc/performance`).** Buckets by instrument. A bucket is
only reported when it holds at least **30** closed outcomes; below that the route returns
`sufficient: false`, the sample count and the requirement — never a win rate computed
from three trades. Expired and invalidated signals are counted but excluded from return
statistics.

**Populations are separate.** `hypothetical` (derived here), `paper` and `broker`
(imported fills) are stored with an explicit `execution_mode` and are reported in separate
blocks; the response states `merged: false` and nothing in the code combines them.

**Broker import (`POST /dashboard/icc/trades/import`).** MT5 and cTrader CSV/TSV/HTML
exports are parsed through a header-alias map (repeated `Price`/`Time` columns are read as
open then close). A fill is reconciled to a signal by ticket-stamped id or by the nearest
signal on the same instrument and side within ±30 minutes; an unmatched fill is kept as
`unmatched_signal` rather than force-fitted. A duplicate ticket is not imported twice, and
`mode: live` is refused — this route records fills, it never places or closes an order.

**Dashboard.** The Markets workspace gained an `Outcome` column, outcome fields with
evidence in the signal detail, an `Evaluate outcomes` action, and a performance strip that
prints "N/30 closed needed for a rate" until the sample is real. The 5-minute `/sweep`
now advances outcomes for up to four signals, non-fatally: a provider outage can never
break reminders or alerts.

**Evidence.** OpsHub **313/313** tests (27 new in `test/signal_outcomes.test.mjs`) and ICC
**69/69**. Local end-to-end against the real Worker, real D1 and live Yahoo bars: **18/18**
checks in `scripts/verify-signal-outcomes.mjs` — 160 real bars, a stored signal evaluated
to `entry_reached`, a second signal resolved to `target_reached` at **+1.00R** with
`provider: yahoo:chart`, the terminal record surviving re-evaluation unchanged, a
performance bucket correctly reported as insufficient, and an MT5 export reconciled to its
signal with the duplicate import rejected.

**Not done in this phase.** A full historical backtest workspace and a persisted watchlist
(item 6/7 of the order) are **not** implemented; the performance route is the arithmetic
foundation they would use. The production dashboard panel still cannot be *seen* from this
environment (`DASHBOARD_PASSWORD` lives only in repository secrets), so visual verification
remains with the owner.

### Phase 6B deployment record

**Shipped.** OpsHub PR #68 (`490cb42`, outcomes + imports + tests), PR #69 (`8277833`,
CI screenshot job), PR #70 (`44f335f`, verification workflow origin/paths); each `Deploy`
run on `main` succeeded (`test-worker`, `deploy-preflight`, `deploy`). ICC PR #29
(`32f13a1`, re-queue) and PR #30 (`2e5e0aa`, event type in payload); `python -m unittest
discover -s tests` → **101 tests, OK**.

**Two production faults found and fixed while verifying, not before.**

1. **The 15 earlier 200s proved nothing.** Production D1 held **0** signals. The events had
   been acknowledged by an older `freebuff.page` hub origin (whose `/dashboard/signals`
   returns 404 today) and the outbox marks acknowledged rows `sent`, so `backfill_signals`
   skipped their event ids forever. `requeue_signal_events()` (PR #29) re-offers signal
   rows once, behind `HUB_RESEND_SIGNALS=1`.
2. **The hub was discarding every event while answering 200.** The outbox kept the type in
   its own column, so the JSON body had no `type`; `/ingest` replied
   `200 {"status":"ok","stored":false,"reason":"no event_id/type"}`. Reproduced verbatim
   against a local worker with the stored payload. PR #30 puts `type` in the body and
   repairs rows already written without one. With the field present the same payload
   returns `stored: true, action: inserted`.

ICC's `HUB_URL` repository secret was also pointed at the production Worker
(`https://opshub.landryparadis012.workers.dev`, the host `deploy.yml` health-checks);
the engine workflow already used that host for the sync step.

**Production evidence (authenticated, read-only, `.github/workflows/verify-production.yml`,
run 47820956691 — all jobs succeeded).**

- Unauthenticated `/dashboard`, `/dashboard/signals`, `/dashboard/icc/performance`,
  `/dashboard/icc/outcomes`, `/dashboard/icc/candles` → **401** each.
- `GET /dashboard/signals` → **200, `total: 14`** (13 pending, 1 rejected, 2 created today,
  instruments `["BTC"]`, oldest `2026-12-04`), across two engine syncs
  (`15 sent, 0 pending retry`).
- `GET /dashboard/icc/outcomes` → **200**, `rules.version: icc-outcome-v1`, empty list at
  that instant; `GET /dashboard/icc/performance` → **200**, `buckets: []`,
  `total_closed: 0`, `separation.merged: false` — the honest "not enough data" answer.
- `GET /dashboard/icc/candles?symbol=XAUUSD&interval=15m` → **200**, `yahoo:chart`,
  **160** live bars.
- Rendered production Markets workspace (Chromium in CI, signed in with the repository
  secret, artifact `production-markets`): 14 rows with instrument, side, status,
  `Outcome: not evaluated`, entry/SL/TP, R, tier, created time and reason. Saved as
  `artifacts/production/markets-desktop.png` and `markets-mobile.png`.

**Outcomes resolved in production** (verification run 47822398002, after two 5-minute
sweeps). All 14 signals carry an outcome, every one `execution_mode: hypothetical`,
`provider: yahoo:chart`, `rule_version: icc-outcome-v1`, with bar provenance:

| state | count | R |
|---|---|---|
| `target_reached` | 1 | **+1.50R** |
| `stop_reached` | 1 | **-1.00R** |
| `expired` (entry never touched in 32 bars) | 11 | 0 (no position) |
| `entry_reached` (still open) | 1 | — (mfe 0.41R, mae -0.42R) |

The performance route answered `BTC: resolved 12, closed 2, expired 10, sufficient:
false, required: 30` with "Only 2 closed signals; performance is not reported below 30" —
exactly the intended refusal to quote a win rate from two trades. The rendered production
Markets workspace shows the same rows with their outcome pills
(`artifacts/production/markets-desktop.png`, `markets-mobile.png`).

Items 6 and 7 of the order — a persisted watchlist and a full historical backtest
workspace — remain **not started**; the performance route is the arithmetic foundation the
backtester would use. Studio pipelines, Browser Workbench, Business Flip, Research/OSINT
and the AI gateway were not touched in this phase.

## Deployment record

- Merged PR #64 into `main` at `5e154aa` (2026-12-06). The repository's own `Deploy`
  workflow (`push` to `main`) provisioned/verified D1 and R2, deployed the worker,
  installed the runtime secret set and verified worker health: **all jobs succeeded**
  (`test-worker`, `deploy-preflight`, `deploy`).
- Production after deploy, unauthenticated probes:
  `/dashboard` → `401` with `www-authenticate: Basic realm="OpsHub"`;
  `/social/accounts` → `401` (route registered, auth enforced; it answered `404` before this deploy);
  `/social/publishing-target` → `401`; `/dashboard/schedules` → `401`;
  `/social/callback` → `302` (the provider redirect route is public by design);
  `/social/nope` → `404`; `/` → `{"status":"ok","version":"3.9.3","mode":"dashboard-first"}`.
- **Not yet production-verified:** the rendered HTML/UX at the production URL. `/dashboard`
  is behind HTTP Basic (`DASHBOARD_PASSWORD`), which is a repository secret this build
  environment does not hold, so the deployed page could not be opened or screenshotted
  from here. The screenshots in `artifacts/dashboard/` come from the same commit served by
  `wrangler dev` with a local password, verified at 1440/834/390 px in both themes.

## Owner-only actions

1. `cd opshub && npm run deploy` with `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`,
   `D1_DATABASE_ID`, `R2_BUCKET_NAME`. Without these the dashboard cannot reach the production URL.
2. Google OAuth client (`YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`) and TikTok app
   (`TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`), plus `SOCIAL_TOKEN_KEY` (≥32 chars) for
   token storage and a real sign-in round trip.
3. A public origin for the browser runner (`BROWSER_RUNNER_URL`, `BROWSER_RUNNER_TOKEN`) —
   without it `/browser/*` must keep reporting `runner_unconfigured`.

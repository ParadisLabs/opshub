# ParadisLabs — Master Execution Map

Last updated: 2026-12-01
Scope: full engineering audit + reliability pass across the ParadisLabs ecosystem.
Constraint: zero additional monthly spend; no Google migration; no paid services.

This document is the single source of truth for what exists, what was verified, what
was fixed, and what is still blocked. It is synchronized with the changes made in this
pass. **Nothing in this document claims deployment or runtime verification unless it
was actually performed** — see the status legend.

Status legend:

- **Verified** — a command was run in this workspace and its result is reported.
- **Implemented, unverified** — code exists and may have unit tests, but no live
  runtime check was possible (no credentials / no deployed origin).
- **Broken** — a concrete failure was reproduced.
- **Blocked** — cannot proceed without a missing repository, credential or approval.
- **Disabled by design** — intentionally inert for safety.

---

## A. Repository inventory

The workspace root `/workspace/chats/a7565cea433a27bb6954a53c` **is the OpsHub git
repository**. The other studios are independent nested clones inside it (their own
`.git`), not submodules.

| # | Repository | Location | Branch | HEAD | Tests (actual) |
|---|-----------|----------|--------|------|----------------|
| 1 | opshub | workspace root, code in `opshub/` | `phase3/real-media-production` | `3f5eba6` | 95 Node tests pass |
| 2 | faceless-studio | `faceless-studio/` | `phase3/real-media-production` | `c8faf20` | no test suite present |
| 3 | faceless-turkce-studio | `faceless-turkce-studio/` | `brainrot/phase2-reliability` | `d85ece0` | 84 Python tests pass |
| 4 | deep-history-studio | `deep-history-studio/` | `phase3/real-media-production` | `ce4e170` | no test suite present |
| 5 | icc-engine | `icc-engine/` | `freebuff/icc-risk-firewall` | `1acd0d3` + uncommitted | 63 Python tests pass |
| 6 | business-flip- | `business-flip-/` | `upgrade/deal-bridge-reliability-2026-11` | `e0e231f` | 31 Python tests pass |
| 7 | rwanda-crypto-access-platform | — | — | — | **BLOCKED: not checked out** |

Notes:

- All remotes point at `https://github.com/landryparadis012-git/<repo>.git`. The
  Worker config declares `GITHUB_OWNER=ParadisLabs` for dispatch.
- `rwanda-crypto-access-platform` is absent from the workspace. There is **no GitHub
  credential in this sandbox**, so it could not be cloned. It was not audited.
- Uncommitted user work was preserved everywhere: ICC (`engine/*.py`, `tests/*`),
  faceless-studio (`memory/used_seeds.json`), opshub (`diagnose-ingest.js`,
  `targets/`, `sweep.yml`), and deleted `__pycache__` files. Nothing was reset,
  discarded or force-pushed.
- `opshub/index.js` (3,517 lines, contains bundled `node_modules/hono`) is a **checked-in
  build artifact**, not source. The real entrypoint is `opshub/worker/index.js`
  (2,931 lines) per `wrangler.jsonc`. This duplication is tracked as P2 debt.

---

## B. Architecture

```
                      ┌────────────────────────────┐
   Telegram operator ─┤ OpsHub Worker (Hono)       │
   (webhook)          │  worker/index.js           │
                      │  worker/productions.js     │
   Dashboard (browser)┤  worker/dashboard.js       │
   read-only GETs     │  worker/files.js           │
                      └─────────┬──────────────────┘
                                │
              ┌─────────────────┼──────────────────┐
              │                 │                  │
        D1 (env.DB)       R2 (env.FILES)     GitHub dispatches
        productions,      artifacts,         (OPSHUB_GITHUB_TOKEN)
        jobs, reminders,  renders                  │
        kv, tgacks                                  │
              │                                     │
              │                       ┌─────────────┴───────────────┐
              │                       │  repository_dispatch events  │
              │                       │  opshub.produce / opshub.run │
              │                       │  icc.run / opshub.flip       │
              │                       └─────────────┬───────────────┘
              │                                     │
              │        ┌──────────────┬─────────────┼───────────────┐
              │        │              │             │               │
              │  faceless-studio  faceless-turkce  deep-history   icc-engine
              │  (trendscope)     (true-crime)     (deep-history)  (paper)
              │        │              │             │               │
              │        └──────────────┴─────────────┘        business-flip-
              │           status write-back (HMAC)            (opshub.flip)
              └───────────────▲──────────────────────────────┘
                              │ signed /jobs/:id/status, /acks
```

External, keyless/free integrations in use: Open-Meteo (weather + geocoding),
RSS feeds (BBC/CNN/DW/Al Jazeera/ForexLive), GitHub API, Telegram Bot API.
Optional paid/limited: Groq, Gemini, Cloudflare AI, Pixabay, Apify (gated), eBay (optional).

---

## C. Dependency graph

```
opshub (hub) ──dispatch──▶ faceless-studio
             ──dispatch──▶ faceless-turkce-studio
             ──dispatch──▶ deep-history-studio
             ──dispatch──▶ icc-engine (icc.run)
             ──dispatch──▶ business-flip- (opshub.flip)

faceless-studio     ── HMAC status ──▶ opshub /jobs/:id/status
faceless-turkce-studio ─ HMAC status ─▶ opshub /jobs/:id/status
deep-history-studio ── HMAC status ──▶ opshub /jobs/:id/status
icc-engine          ── HMAC /acks, hub_sync ──▶ opshub
business-flip-      ── HUB_URL saved-deal sync ──▶ opshub
```

Shared contracts live in `opshub/shared/production/` plus per-studio
`job_report.py` / `opshub_status.py` adapters.

---

## D. Utility inventory

| Utility | Code | Trigger | Depends on |
|---------|------|---------|------------|
| HMAC signing/verification | `opshub/worker/index.js` (`verifySignature`), studio `job_report.py` | status writes, signed reads | `HUB_WEBHOOK_SECRET` |
| Signed R2 object storage | `opshub/worker/files.js` | `/files/*` | `HUB_WEBHOOK_SECRET`, `FILES` |
| Production job contract | `opshub/worker/productions.js` | `/jobs`, `/dispatch` | `DB`, GitHub token |
| Telegram bot/operator | `opshub/worker/index.js`, `worker/tg.js` | webhook + polling | `TELEGRAM_*` |
| Weather (keyless) | `opshub/worker/index.js` (`getWeather`) | Telegram `/weather`, dashboard snapshot | Open-Meteo |
| Geocoding/timezone | `opshub/worker/index.js` | `/where`, `/tz` | Open-Meteo geocoding |
| RSS news | `opshub/worker/index.js` (`FEEDS`) | `/news`, digests | public feeds |
| Forex calendar | `opshub/worker/index.js` (`parseFF`) | `/calendar` | ForexFactory XML |
| AI replies | `opshub/worker/index.js` (`callGroq`) | `/ask` | `GROQ_API_KEY` |
| Dashboard | `opshub/worker/dashboard.js` | `GET /dashboard` | `/dashboard/snapshot` |
| Job reporting adapters | `faceless-turkce-studio/opshub_status.py`, `job_report.py` | studio workflows | `HUB_*` |
| Quota ledger | `faceless-turkce-studio/quota.py` | render | shared ledger |
| Local image fallback | `faceless-turkce-studio/pipeline.py` | render | Pillow, no network |
| Risk firewall | `icc-engine/engine/risk.py` | every open path | none |
| Market data adapters | `icc-engine/engine/data_layer.py` | scans | Yahoo/Stooq/Binance |
| Deal discovery/pricing | `business-flip-/flip_broker.py` | flip workflow | Apify, comps |
| D1 provisioning | `opshub/scripts/provision-d1.mjs` **new** | manual | Cloudflare creds |
| R2 provisioning | `opshub/scripts/provision-r2.mjs` | manual | Cloudflare creds |
| Deploy | `opshub/scripts/deploy-worker.mjs` | manual workflow | Cloudflare creds |
| Smoke test | `opshub/scripts/smoke-test.mjs` **new** | manual | deployed `HUB_URL` |

---

## E. Implementation status

| Subsystem | Status | Evidence |
|-----------|--------|----------|
| OpsHub Worker tests | **Verified** | `npm test` → 95 pass / 0 fail |
| Dashboard snapshot + 6 engines | **Implemented, unverified live** | 4 new tests pass; not deployed |
| Emergency stop (backend) | **Implemented, unverified live** | persisted in `kv`, enforced on `/dispatch`; tested |
| Emergency stop (Telegram/UI control) | **Incomplete** | no operator command yet; dashboard shows state only |
| Weather | **Implemented, unverified live** | keyless Open-Meteo; tests prove honest failure |
| GitHub telemetry | **Implemented, unverified live** | cached only; never fetched on dashboard load |
| D1 binding | **Implemented** | `wrangler.jsonc` id intentionally empty; injected at deploy |
| D1 provisioning script | **Implemented, unverified** | new `provision-d1.mjs`, never executed (no creds) |
| R2 provisioning | **Implemented, unverified** | `provision-r2.mjs` unchanged |
| Worker deployment | **Blocked** | manual `deploy-worker.yml`, no Cloudflare creds |
| Studio dispatch | **Implemented, unverified live** | `dispatch is not a production` semantics preserved |
| Turkish studio pipeline | **Verified (tests)** | 84 tests pass |
| English studio | **Untested** | no test suite |
| Deep History studio | **Untested** | no test suite; schedule now gated |
| ICC engine | **Verified (tests)** | 63 tests pass; research/shadow only |
| Business Flip | **Verified (tests)** | 31 tests pass; discovery now opt-in |
| Rwanda platform | **Blocked** | repository absent |
| Publishing | **Disabled by design** | `publishing_enabled: false` everywhere |
| Live trading / custody / purchases | **Disabled by design** | no execution paths enabled |

---

## F. Bugs, debt, risks found

### Fixed in this pass

1. **ICC `NameError`** — `engine/engine.py` used bare `config.`, `data_layer.`,
   `indicators.`, `regime.`, `risk.` after only `import engine.x`. Any open path,
   Telegram send, or feed fetch would crash. Added explicit submodule bindings.
   *63 tests now pass (was 5 failures/errors).*
2. **ICC test harness patched the wrong object** — `engine.tg_send` instead of
   `engine.engine.tg_send`, so message assertions could never pass. Corrected.
3. **Business Flip date-fragile test** — hardcoded `2026-11`; `discovery()` resets
   usage when the stored month differs from today, so the clamp assertion failed in
   December. Now uses the live UTC month. *Clamp logic itself was correct.*
4. **Unattended ICC execution** — `engine.yml` ran every 10 minutes with no gate.
   Now inert on `schedule` unless `ICC_UNATTENDED_ENABLED=true`; manual and OpsHub
   dispatch unchanged.
5. **Deep History daily production cron** — bypassed the manual-only restriction.
   Now inert on `schedule` unless `DEEP_HISTORY_PRODUCTION_ENABLED=true`.
6. **Business Flip auto-discovery / Apify spend** — scheduled and OpsHub-triggered
   runs performed daily discovery. Discovery is now **opt-in**
   (`FLIP_DISCOVERY_ENABLED=true` or a manual force run); default runs sync saved
   deals only. 3 new tests cover the gate.
7. **Stale deployment docs** — `DEPLOY_CHECKLIST.md` claimed the Worker and Convex
   deploy together via `deploy.yml`. They do not. Corrected.
8. **Conflated `deploy.yml`** — it is named "Deploy" but only tests the Worker and
   deploys the legacy Convex backend. Renamed and commented; the Worker deploy path
   is `deploy-worker.yml`.

### Open debt / risks

- **Rwanda repository missing** — unaudited, unverifiable.
- **`opshub/index.js` bundled artifact is tracked** — duplicate of `worker/`; high
  risk of editing the wrong file. P2.
- **No tests** in faceless-studio and deep-history-studio — biggest coverage gap.
- **Emergency stop has no operator command** — backend + state only.
- **`/dashboard/data` (legacy) and `/dashboard/snapshot` coexist** — two feeds; the UI
  uses the snapshot. P2 consolidation.
- **Root repo mixes several projects** and nested `.git` dirs; `git` operations must
  be run per-repo. Operational footgun.
- **`convex/` legacy backend still deployed on push** — unclear ownership vs the
  Worker; not removed (out of scope, would be destructive).

---

## G. Prioritized backlog

**P0 (safety / correctness)**
- [x] ICC unattended execution gated off by default
- [x] Deep History schedule gated off by default
- [x] Flip discovery opt-in (spend protection)
- [x] Emergency stop persisted + enforced on dispatch
- [ ] Add Telegram `/estop` and `/estop off` (operator control)
- [ ] Deploy the Worker with the new snapshot route (needs creds)
- [ ] Clone + audit Rwanda (needs repo access)

**P1 (reliability)**
- [x] ICC import crash fixed
- [x] Flip gate regression tests
- [ ] Test suites for faceless-studio and deep-history-studio
- [ ] Wire studio QA reports to real status events end-to-end
- [ ] Smoke test against a real deployed origin

**P2 (quality / consolidation)**
- [ ] Remove/ignore bundled `opshub/index.js`
- [ ] Consolidate `/dashboard/data` into `/dashboard/snapshot`
- [ ] Long-form compilation pipeline for studios
- [ ] Shared utility extraction only where duplication is proven

**P3 (DX)**
- [x] Execution map
- [x] Provisioning + smoke scripts
- [ ] Per-repo `AGENTS.md` / runbooks

---

## H. Test commands and acceptance criteria

| Subsystem | Command | Acceptance |
|-----------|---------|------------|
| OpsHub Worker | `cd opshub && npm ci && npm test` | 0 failures |
| Worker syntax | `node --check opshub/worker/index.js` | exit 0 |
| Dashboard snapshot | included in `npm test` | 6 engines, no secrets, estop false by default, no writes |
| Turkish studio | `cd faceless-turkce-studio && python -m unittest discover -s tests` | 0 failures |
| ICC engine | `cd icc-engine && python -m unittest discover -s tests` | 0 failures |
| Business Flip | `cd business-flip- && python -m unittest discover -s tests` | 0 failures |
| Workflow YAML | `python -c "import yaml,glob;[yaml.safe_load(open(f)) for f in glob.glob('.github/workflows/*.yml')]"` | parses |
| Deploy readiness | `cd opshub && npm run preflight` | 0 FAIL with deploy env set |
| Deployed smoke | `HUB_URL=... npm run smoke` | all checks pass |

---

## I. External configuration (names only — never values)

Worker runtime: `HUB_WEBHOOK_SECRET`, `HUB_URL`, `TELEGRAM_BOT_TOKEN`,
`TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`, `OPSHUB_GITHUB_TOKEN`,
`GROQ_API_KEY`, `GEMINI_API_KEY`, `PIXABAY_API_KEY`,
`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `YOUTUBE_*`, `TIKTOK_*`, `META_*`.

Deploy-only: `D1_DATABASE_ID`, `R2_BUCKET_NAME`, `D1_DATABASE_NAME` (optional),
`CONVEX_DEPLOY_KEY` (legacy).

Safety opt-ins (default OFF): `ICC_UNATTENDED_ENABLED`,
`DEEP_HISTORY_PRODUCTION_ENABLED`, `FLIP_DISCOVERY_ENABLED`,
`BRAINROT_PRODUCTION_ENABLED`, `BRAINROT_PUBLISHING_ENABLED`.

Studios: `HUB_URL`, `HUB_WEBHOOK_SECRET`, `GROQ_API_KEY`, `GEMINI_API_KEY`,
`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `TELEGRAM_BOT_TOKEN`,
`TELEGRAM_CHAT_ID`.

Business Flip: `FLIP_TG_TOKEN`, `APIFY_TOKEN`, `EBAY_CLIENT_ID`,
`EBAY_CLIENT_SECRET`, `HUB_URL`, `HUB_FETCH_URL`.

---

## J. Actions that genuinely require the user

1. **Provide GitHub credentials** to push branches / open PRs. This sandbox has no
   credential helper (`gh` absent) and every push fails with
   `could not read Username for 'https://github.com'`.
2. **Provide the Rwanda repository** (clone/URL access) or confirm it is out of scope.
3. **Cloudflare credentials + `D1_DATABASE_ID` / `R2_BUCKET_NAME`** to actually deploy
   the Worker and run the live smoke test.
4. **Decision on legacy Convex** — keep, freeze or remove.
5. **Explicit approval** before re-enabling any schedule
   (`ICC_UNATTENDED_ENABLED`, `DEEP_HISTORY_PRODUCTION_ENABLED`) or discovery
   (`FLIP_DISCOVERY_ENABLED`).

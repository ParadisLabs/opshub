# ParadisLabs — Master Execution Map

Last updated: 2026-12-01 (final pass).
Scope: audit, repair, reliability, testing and documentation across the ecosystem.
Constraint: zero additional monthly spend; no Google migration; no paid services.

This is the single source of truth for what exists, what was verified, what was
fixed and what is blocked. Status words are used strictly:

- **Verified** — a command ran in this workspace and its result is reported.
- **Implemented** — code exists and is wired; nothing ran it live.
- **Blocked** — needs a repository, credential or approval that does not exist here.
- **Disabled by design** — intentionally inert for safety.

No deployment, PR or runtime verification is claimed anywhere below.

---

## A. Repository inventory

The workspace root **is the OpsHub git repository**; the studios are independent
nested clones (own `.git`), not submodules.

| # | Repository | Branch (this pass) | HEAD | Tests (actual) |
|---|---|---|---|---|
| 1 | opshub (root, code in `opshub/`) | `audit/p0-dashboard-snapshot-safety` | `5b01a7a` + this pass | **128 Node tests pass** |
| 2 | faceless-studio | `phase3/real-media-production` | `c8faf20` + this pass | **21 Python tests pass** (added) |
| 3 | faceless-turkce-studio | `brainrot/phase2-reliability` | `d85ece0` | **84 Python tests pass** |
| 4 | deep-history-studio | `audit/p0-production-gate` | `a2f672f` + this pass | **40 Python tests pass** (added) |
| 5 | icc-engine | `audit/p0-import-and-schedule` | `72d1022` | **63 Python tests pass** |
| 6 | business-flip- | `audit/p0-discovery-gate` | `f5defc1` | **31 Python tests pass** |
| 7 | rwanda-crypto-access-platform | — | — | **Blocked: not present, not clonable** |

**Total: 367 automated tests, 0 failures** (was 273 at the start of this pass).

Preserved user work (untouched, uncommitted): ICC `engine/pressure.py`,
`engine/regime.py`, `engine/risk.py`, `tests/test_config.py`,
`tests/test_risk.py`, `engine/__init__.py`; root `targets/`,
`opshub/diagnose-ingest.js`, root `.github/workflows/sweep.yml`;
`faceless-studio/memory/used_seeds.json`; stray `__pycache__` changes.

---

## B. What was fixed in this pass

| # | Defect | Effect | Fix |
|---|---|---|---|
| 1 | ICC `NameError` on bare submodule references | every open path, alert and feed fetch crashed | explicit `from engine import …` bindings; 63 tests now pass |
| 2 | ICC tests patched `engine.tg_send` instead of `engine.engine.tg_send` | message assertions could never pass | corrected the patch target |
| 3 | Business Flip test hardcoded `2026-11` | failed from December onward | uses the live UTC month; the clamp logic was correct |
| 4 | ICC ran unattended every 10 minutes | unsupervised execution | gated behind `ICC_UNATTENDED_ENABLED` |
| 5 | Deep History daily production cron | bypassed manual-only intent | gated behind `DEEP_HISTORY_PRODUCTION_ENABLED` |
| 6 | Flip discovery ran on every schedule (Apify spend risk) | potential spend | opt-in via `FLIP_DISCOVERY_ENABLED`; default syncs saved deals only; +3 tests |
| 7 | Deployment docs claimed one deploy for two backends | wrong operational model | corrected; `deploy.yml` job renamed `deploy-legacy-convex` |
| 8 | Dashboard was blank when services were down | no visibility | snapshot-driven UI with last-good localStorage copy and honest offline states |
| 9 | No emergency-stop operator control | stop was unreachable in practice | `/estop`, `/estop off`, `/estop status`; recorded in the ledger |
| 10 | Telegram `/run` bypassed the emergency stop | stop was not enforced | enforcement moved to the single dispatch choke point; fail-closed without D1 |
| 11 | Dispatch failed open with no database | could dispatch while "stopped" | refuses with 503 when the stop is unverifiable |
| 12 | Emergency-stop ledger rows collided within one second | lost audit event | job id includes the state |
| 13 | `hono` moderate advisory (5 GHSAs) | vulnerable dependency | `npm audit fix` → 4.13.23, **0 vulnerabilities**, 128 tests still pass |
| 14 | No utilities inventory | utilities could not be audited | `worker/utilities.js` + `GET /utilities` + `/utilities` + snapshot section |
| 15 | Two studios had no tests | media pipelines unverified | 61 new tests across both, plus `tests.yml` workflows |

---

## C. OpsHub — subsystem status

| Subsystem | Status | Evidence |
|---|---|---|
| Dashboard snapshot (six engines, clock, weather state, telemetry freshness) | Verified (tests) | `test/dashboard.test.mjs`, `test/utilities.test.mjs` |
| Dashboard UI (client clock, retry, last-good snapshot) | Implemented | no live origin to view |
| Emergency stop (Telegram + HTTP + enforcement) | Verified (tests) | `test/emergency.test.mjs` (7 tests) |
| Job ledger, idempotency, cancel-final | Verified (tests) | `test/jobs.test.mjs` |
| Cross-repo contract (job status, events, dispatch) | Verified (tests) | `test/contract.test.mjs` (14 tests) |
| Utilities registry | Verified (tests) | `worker/utilities.js`, `test/utilities.test.mjs` |
| Signed R2 storage | Verified (tests) | `test/files.test.mjs` |
| D1 provisioning | Implemented, unverified | `scripts/provision-d1.mjs` |
| Worker deployment | **Blocked** | no Cloudflare credentials |
| Live smoke test | **Blocked** | no deployed origin |
| Publishing | Disabled by design | `publishing.enabled: false` |

---

## D. Studio / engine status

| Project | Tests | Automation posture |
|---|---|---|
| faceless-studio | 21 (new) | manual/dispatch; `tests.yml` on push |
| faceless-turkce-studio | 84 | manual; `BRAINROT_*` gates |
| deep-history-studio | 40 (new) | manual by default; daily cron gated |
| icc-engine | 63 | paper/shadow only; 10-min cron gated; risk firewall fail-closed |
| business-flip- | 31 | discovery opt-in; no purchase, no seller contact |
| rwanda platform | — | **unaudited (no checkout)** |

New coverage added this pass:

- **deep-history-studio** (40): script JSON repair and validation (stubs,
  empty chapters, caption truncation, mode normalisation), caption wrapping and
  ffmpeg escaping, Workers-AI image envelope parsing (base64, data-URI, raw PNG,
  error envelopes), moderation rewrite preserving the style suffix, config
  invariants (vertical frame, chapter bounds, image steps), job-status contract
  (signature, payload shape, truncation, non-fatal failures), event contract
  (envelope, deterministic `event_id`, legacy fallback, dispatch payload).
- **faceless-studio** (21): job-status contract, event contract and idempotency,
  tolerant JSON extraction, series-length/state helpers, manual-run labelling.

---

## E. Architecture and documentation

| Document | Purpose |
|---|---|
| `docs/ARCHITECTURE.md` | components, request surface, D1 model, two-backend topology, fail-closed table, debt |
| `docs/INTEGRATION_CONTRACTS.md` | the three wires, signing, payloads, what is and is not proven |
| `docs/SECURITY.md` | trust boundaries, route authorisation matrix, fixed findings, open risks |
| `docs/OPERATIONS_RUNBOOK.md` | daily checks, emergency stop, incidents, rollback |
| `docs/DEPLOYMENT_CHECKLIST.md` | prerequisites, provision, deploy, first-run verification, rollback |
| `docs/PARADISLABS_EXECUTION_MAP.md` | this file |

---

## F. Verification commands and results

| Check | Command | Result |
|---|---|---|
| Worker tests | `cd opshub && npm test` | **128 pass / 0 fail** |
| Worker syntax | `node --check worker/index.js worker/productions.js worker/utilities.js` | clean |
| Dependency audit | `npm audit --omit=dev` | **0 vulnerabilities** |
| Turkish studio | `python3 -m unittest discover -s tests` | **84 pass** |
| Deep History | same | **40 pass** |
| faceless-studio | same | **21 pass** |
| ICC | same | **63 pass** |
| Business Flip | same | **31 pass** |
| Workflow YAML | `yaml.safe_load` over every `.github/workflows/*.yml` | **0 failures** |
| Preflight | `npm run preflight` | env names only, no values |

Not run (no credentials / not installed): `provision:d1`, `deploy-worker`,
`smoke` against a real origin, `pip-audit` for Python.

---

## G. Remaining backlog

**P0 — blocked on external input**

- [ ] Push the six audit branches and open PRs (no GitHub credential here)
- [ ] Deploy the Worker and run the live smoke test (no Cloudflare credentials)
- [ ] Audit `rwanda-crypto-access-platform` (no checkout, no clone access)

**P1 — safe to schedule next**

- [ ] Decide ownership of the legacy Convex backend (`deploy.yml` still deploys it)
- [ ] Add a `reported_at` freshness window to signed writes (replay hardening)
- [ ] Rate limiting on `/ingest`, `/jobs/*`, `/telegram`
- [ ] Move the admin secret from query string to a header
- [ ] Long-form compilation for the studios (all three are short-form first)

**P2 — cleanup**

- [ ] Delete the tracked bundle `opshub/index.js`
- [ ] Retire `/dashboard/data` in favour of `/dashboard/snapshot`
- [ ] Convert `GET /init-db` to POST
- [ ] Split `worker/index.js` (still ~3,100 lines) into the same module style as
      `productions.js` / `files.js` / `utilities.js`

---

## H. Actions that genuinely require the user

1. **GitHub credentials** — this sandbox has no credential helper (`gh` absent);
   every push fails with `could not read Username for 'https://github.com'`.
   Six local branches with the work above are ready to push.
2. **Cloudflare credentials + `D1_DATABASE_ID` / `R2_BUCKET_NAME`** — to deploy
   the Worker and run `npm run smoke` against a real origin.
3. **Rwanda repository access** (or confirmation that it is out of scope).
4. **Decision on legacy Convex** — keep, freeze or remove (removing it stops the
   5-minute sweep until the Worker takes over scheduling).
5. **Explicit approval** before enabling any schedule or discovery flag.

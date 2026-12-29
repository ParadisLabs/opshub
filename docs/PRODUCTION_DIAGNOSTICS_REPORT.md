# ParadisLabs Production Diagnostics — Completion Report

Date: 2026-12-29
Last verified commit on `ParadisLabs/opshub`: `76d0e25`.

Status values used: SUCCESSFUL, IN PROGRESS, FAILED, BLOCKED — UNVERIFIED, NOT STARTED.

## 1. Repository baseline

| Repo | Path in workspace | Commit | Visibility |
| --- | --- | --- | --- |
| opshub | `opshub/` | `76d0e25` | public |
| icc-engine | `icc-engine/` | `18c583d` | public |
| flip-broker | `business-flip-/` | `a2da164` | public |
| trendscope-studio | `faceless-studio/` | `ee3f3d6` | public |
| turkish-true-crime-studio | `faceless-turkce-studio/` | `9c67267` | public |
| deep-history-studio | `deep-history-studio/` | `14a0045` | public |
| rwanda-crypto-access-platform | — | — | not visible to the connected GitHub account |

Dependency map (high level): all engines talk to OpsHub over the Worker
(`https://opshub.landryparadis012.workers.dev`). Engines push state through
HMAC-signed `/ingest` and `/emit`. The ICC engine pulls Telegram button
acknowledgements with signed `POST /acks`. Studios create productions through
the signed production endpoints and report job state. OpsHub stores state in D1
and media in R2, and drives GitHub Actions dispatches in each engine repo.
OpsHub is the only inbound Telegram webhook owner.

## 2. OpsHub `/acks` failure (run #481) — SUCCESSFUL

- PR #127 (`fix/acks-isolated-schema-diagnostics`) was merged as `d6c3428`.
  It makes `/acks` create only its own `tgacks` table instead of running the
  full OpsHub schema chain, and returns a bounded error message on failure.
- Deploy run #493 (commit `d6c3428`) concluded `success`. The step
  "Verify signed ICC acknowledgement bridge" passed, and the following
  "Verify authenticated OpsHub runtime readiness", "Verify dashboard access and
  live snapshot", and "Verify dashboard interactions in Chromium" steps passed.
- Root cause: `/acks` called the full `ensureTables()` migration chain and
  returned a 500 when any unrelated additive migration failed on the production
  D1 database. Separating the `tgacks` schema removed that coupling (the bounded
  error body added in PR #127 makes any future failure diagnosable).
- Added tests in `opshub/test/hub.test.mjs`: malformed JSON -> 400, duplicate
  consume -> consumed 0, DB failure -> 500 without secret/signature/payload
  leakage, and rate limit -> 429 after 120 requests. Commit `0ecedeb`.
- Forwarded `APIFY_TOKEN` into the Worker runtime secret set in
  `.github/workflows/deploy.yml` (commit `90cbbb8`). PR #129 was opened before
  #127 merged and its diff would revert the `/acks` isolation, so it was not
  merged; only its valid part was applied.
- Test result: `opshub` suite 520/520 pass (commit `76d0e25`).
- Live checks: `/` 200, unsigned `POST /acks` 401, `/user/engine/icc` 200.
- Deploy run #497 (commit `76d0e25`, PR #130) was pending at report time.

## 3. Engine and studio test baseline

| Repo | Command | Result | Status |
| --- | --- | --- | --- |
| icc-engine | `PYTHONPATH=v2 python3 -m pytest -q` | 174 passed | SUCCESSFUL (unit) |
| flip-broker | `python3 -m pytest -q` | 45 passed | SUCCESSFUL (unit) |
| trendscope-studio | `python3 -m pytest -q` | 33 passed | SUCCESSFUL (unit) |
| turkish-true-crime-studio | `python3 -m pytest -q` | 33 passed | SUCCESSFUL (unit) |
| deep-history-studio | `python3 -m pytest -q` | 42 passed | SUCCESSFUL (unit) |

These are unit tests only. Live provider, discovery, render and download flows
were not executed against production in this session.

## 4. Open failures and work not yet completed

| Item | Status | Blocker / next step |
| --- | --- | --- |
| rwanda-crypto-access-platform audit | BLOCKED — UNVERIFIED | Repository is not visible to the connected GitHub account. |
| Secret-shadowing review (repo vs org secrets) | BLOCKED — UNVERIFIED | No secrets-listing permission through the connected app. |
| ICC live market data providers (Yahoo, Stooq, Binance, FRED, GC 15m) | NOT STARTED | Needs a live scan run and provider logs. |
| Telegram signal -> persistence -> dashboard -> trade tracking live check | NOT STARTED | Needs a live scan or seeded signal. |
| Business Flip real discovery (not mocked) | NOT STARTED | Needs an operator-started search with an available provider. |
| Studio end-to-end render, captions, ZIP download in OpsHub | NOT STARTED | Needs a production job run and R2 output inspection. |
| Mobile/tablet dashboard usability audit | NOT STARTED | Needs browser/device review. |
| Full access-control matrix across all routes | NOT STARTED | Unit coverage exists; route-by-role live matrix remains. |

## 5. Cost implications

No paid services, plan changes or new recurring costs were introduced. Only
existing free-tier Cloudflare, GitHub Actions and D1 resources were used.

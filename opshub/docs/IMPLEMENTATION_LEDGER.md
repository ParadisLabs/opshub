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
| `ParadisLabs/faceless-studio` | `main` | `d8dedb1` | English short-form studio pipeline (Python) | Inspected only; no change. Tests not run in this pass |
| `ParadisLabs/faceless-turkce-studio` | `main` | `d85ece0` | Turkish studio + QA→OpsHub adapter | Inspected only; no change |
| `ParadisLabs/deep-history-studio` | `main` | `854db58` | Historical documentary pipeline | Inspected only; no change |
| `ParadisLabs/icc-engine` | `main` | `72d1022` | Market research, shadow/paper trading | Inspected only; no change |
| `ParadisLabs/business-flip-` | `main` | `f5defc1` | Deal discovery and evaluation | Inspected only; no change |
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

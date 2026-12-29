# ParadisLabs Production Diagnostics — Phase 2 Report

Date: 2026-12-29
Last verified: OpsHub `4777a7e` deployed by Deploy run #52524687937 (success).
Owner dashboard: `https://opshub.landryparadis012.workers.dev/dashboard`
Secondary dashboard: `https://opshub.landryparadis012.workers.dev/user`

## 1. Authorization regression — root cause and resolution

**Finding.** `POST /dashboard/icc/notices` was listed in `USER_ROUTES` with
`write: false` (commit `1d5fcc5`). The middleware therefore allowed an ICC
`read_only` user to insert a row into `icc_trade_notices` and return HTTP 201.
It was an explicit route-table entry, but it contradicted the permission model:
read-only means no state changes; only the `approved` level unlocks actions.

**Resolution (PR #131, squash `4777a7e`).**

- `opshub/worker/users.js`: notice `POST` now requires `write: true` (approved
  level). The ICC `approved` capability text now names "flag a signal for owner
  review".
- `opshub/worker/index.js`: added an explicit actor-level check in the notice
  handler as defense in depth. Owner-only notice review (`PATCH`) is unchanged.
- `opshub/worker/scoped_engine.js`: the scoped page now reads the top-level
  `permissions` array returned by `/user/api/me` (it previously read
  `me.access.permissions`, which was undefined), and shows "Flag as notice"
  only when the user has `can_write` for ICC.
- Tests: new coverage for read-only notice refusal (403, no row), approved
  notice creation (201), owner-only review (403), every secondary write
  endpoint refusing a read-only user, and the scoped-view permission logic.
  Full suite: **523 tests pass**.

**Live verification (read-only user `liveqa`, ICC read-only):**

| Request | Result |
| --- | --- |
| `GET /dashboard/icc/notices` | 200 (no secrets in body) |
| `POST /dashboard/icc/notices` | **403** (was 201) |
| `POST /dashboard/icc/run` | 403 |
| `POST /dashboard/icc/watchlist`, `DELETE /dashboard/icc/watchlist/BTC` | 403 |
| `POST /dashboard/signals/:id/decision` | 403 |
| `POST /dashboard/icc/outcomes/evaluate` | 403 |
| `GET /dashboard/deals`, `POST /dashboard/deals/search` | 403 (hidden engine) |
| `GET /dashboard/icc/paper-trades` | 403 (separate `trades` permission) |
| `GET /dashboard/users`, `POST /dashboard/users` | 403 |
| `GET /dashboard/connections`, `GET /dashboard/osint`, `POST /dashboard/osint/run` | 403 |
| `GET /dashboard` (owner shell) | 403 |

All checks are enforced server-side. Hidden engines and owner routes remain
closed through direct API calls. Model-based unit tests cover the complete
write-endpoint list.

## 2. Multi-user dashboard — Settings → User Management

Status: **SUCCESSFUL (production-verified)**. Built on the existing OpsHub
Basic owner auth, D1 tables (`users`, `user_permissions`, `user_sessions`,
`access_audit_log`), Worker routes and dashboard UI. No disconnected app.

**Feature verification.** Live owner UI (headless Chromium, production):
created a user with generated temporary passcode and ICC read-only permission;
result box showed dashboard link, username and temporary passcode; "Copy
credentials" wrote the link and username to the clipboard; Edit changed the
display name; "Preview as user" opened the read-only projection. Live owner API
also verified reset passcode, deactivate, activate, revoke and preview as user.

**Live lifecycle test (fresh user):**

| Step | Result |
| --- | --- |
| Owner creates user (icc read_only + business_flip read_only) | 201; dashboard link `/user/<username>`; no password hash in response |
| Individual link `GET /user/<username>` | 200 HTML (no data before sign-in) |
| Independent login `/user/login` | 200, HttpOnly Secure cookie |
| `/user/api/me` | permissions show both engines read-only, `can_write: false` |
| Authorized reads | `/dashboard/deals` 200, `/dashboard/signals` 200 |
| Hidden engines | `/dashboard/markets/calendar` 403, `/dashboard/osint` 403 |
| Read-only writes | notice POST 403, deals search POST 403 |
| Permission change without redeploy (PATCH to icc approved) | 200; deals 403 immediately, signals 200, notice POST **201**, notice review PATCH 403 |
| Preview as user | 200; only `icc-engine` telemetry; `preview: true`; no session created |
| Deactivate | 200; old session 401; login 403 |
| Reactivate | 200; new login 200 |
| Reset passcode | 200; old session 401, old passcode 401, new passcode 200 |
| Revoke | 200; session 401; login 403; reactivate attempt 409 |
| Audit log | records created/login/permissions/updated/disabled/activated/reset/revoked/previewed; no passcode values |

**Owner access remains intact:** `/dashboard`, `/dashboard/users`,
`/dashboard/users/audit`, `/dashboard/data`, `/user` all 200. The owner
snapshot still returns all six project engines and its shape is unchanged.

## 3. Completion register

| Item | Status | Evidence |
| --- | --- | --- |
| Authorization regression (read-only notice write) | SUCCESSFUL | Root cause and fix above; PR #131; Deploy #52524687937; live matrix; 523 tests pass. |
| Multi-user dashboard (User Management) | SUCCESSFUL | Live owner UI + API lifecycle above; existing D1/Worker architecture reused; permissions change immediately; revocation works; no secret leakage. |
| OpsHub `/acks` bridge | SUCCESSFUL | PR #127, Deploy #493 cert step passed; live unsigned `/acks` returns 401. |
| OpsHub `GET /user` 404 | SUCCESSFUL | Fixed in `00c4d62`; live `/user` 200. |
| Live owner access | SUCCESSFUL | Owner `/dashboard`, `/dashboard/users`, `/dashboard/deals`, `/dashboard/icc/notices`, `/user` all 200. |
| Deep History real render | SUCCESSFUL | OpsHub job `deep-history-1798533621-mrnlmz`; run 52483680676 success; 1080×1920 H.264/AAC, 282.1 s, 30 beats, edge-tts narration, burned captions, valid SRT, thumbnail PNG, receipt pass; publishing disabled. |
| TrendScope live production | SUCCESSFUL | Fresh dossier added; runs #110/#113 success; run #113 artifact: 1080×1920 H.264/AAC, 43.7 s, SRT, thumbnail PNG, `package.json` metadata, QA pass, `synthetic:false`, `publishing_enabled:false`. |
| Studio package gap | SUCCESSFUL | `write_package_manifest()` plus PNG/`package.json` upload paths in all three studios; tests pass (trendscope 40, Turkish 33, Deep History 42); TrendScope run #113 confirmed. |
| Turkish True Crime live production | BLOCKED — UNVERIFIED | Requirements documented below; no verified primary-source Turkish dossier exists. |
| Business Flip real discovery | BLOCKED — UNVERIFIED | Live search returned `searched:false`, "APIFY_TOKEN is not configured, so no paid request was made." Secret name list confirms `APIFY_TOKEN` is absent from repo and org secrets. Engine commit `40f07ad` also pauses Apify after an account hard limit. |
| ICC live market data | SUCCESSFUL (data) | 12/12 instruments OK earlier via `yahoo:chart` (120–160 bars). |
| ICC fresh signal → Telegram → dashboard end-to-end | BLOCKED — UNVERIFIED | Live dispatch 202; run `52526426426` completed success but health gate BLOCKED: 5/6 symbols unavailable (Yahoo 429, Stooq bot challenge; no OANDA/TWELVEDATA key). Only 1/6 symbols analysed, no new signal emitted today (`today: 0`). Historical chain: run `52353214510` (2026-12-28 18:02 UTC) logged `[setup] BTC 2 alerted`, `hub_sync: sent signal.emitted -> 200`, and the stored dashboard signal `BTC|1|48621.66000|1798480958` exists with status `opened`; no `[tg] send failed` line. Telegram chat content cannot be read from this environment. |
| Rwanda repository review | SUCCESSFUL (review) | Full source/documentation review completed below; `npm test` 69/69 pass; `npm run typecheck` pass; no code changes needed for a simulation-only prototype. |
| Secret-shadowing review | SUCCESSFUL (names checked) | Repository and visible organization secret **names** listed via GitHub API. `APIFY_TOKEN` is missing from both. All required OpsHub runtime secret names are present (repo or org). No secret values were read or printed. |
| Mobile/tablet dashboard checks | SUCCESSFUL | Headless Chromium at 390×844 and 820×1180: no horizontal overflow on owner dashboard + User Management, secondary dashboard, or scoped ICC view. Secondary/scoped pages contain no owner shell; read-only scoped view shows 0 "Flag as notice" buttons and 50 signals. Screenshots saved in workspace `artifacts/ui-checks/`. |

## 4. Priority 3 details

### 4.1 ICC

- OpsHub `POST /dashboard/icc/run`: 202, dispatched `icc-engine` `icc.run`.
- New run `52526426426` (2026-12-29 13:03 UTC): completed success at the
  workflow level, but engine health gate reported **BLOCKED** — upstream market
  data unavailable for 5/6 symbols (Yahoo HTTP 429, Stooq bot challenge, no
  OANDA_PRACTICE_TOKEN/TWELVEDATA_API_KEY). Only BTC series were valid; no
  signal was generated and the outbox stayed empty.
- Latest stored signal is still the 2026-12-28 BTC signal created at
  `1798480958` (18:02:38 UTC). OpsHub `/dashboard/signals` returns it, so the
  dashboard leg is confirmed.
- **Blocker:** a keyed read-only market-data source (for example
  `OANDA_PRACTICE_TOKEN` or `TWELVEDATA_API_KEY`) or a different runner/provider
  route is needed for a healthy multi-symbol scan. Then re-run and verify a new
  signal in OpsHub and the Telegram channel.

### 4.2 Business Flip

- Live `POST /dashboard/deals/search {"query":"playstation 5","city":"Miami",
  "provider":"apify-facebook-marketplace"}` returned `ok:false`, `searched:false`,
  `provider_called:false`, error "APIFY_TOKEN is not configured, so no paid
  request was made." No paid call was made.
- GitHub secret name list: repository secrets include 13 names; organization
  secrets visible to `ParadisLabs/opshub` include 14 names. `APIFY_TOKEN` is not
  among either. `deploy.yml` forwards it when present.
- Engine commit `40f07ad` pauses Apify after an account hard limit and persists
  `apify_blocked_month` in state for the month; manual retries are blocked while
  that flag is set.
- **Blocker:** owner must add `APIFY_TOKEN` to `ParadisLabs/opshub` secrets (or
  an accessible org secret) and resolve the Apify account hard limit. Do not
  bypass provider limits or fabricate results.

### 4.3 Turkish True Crime dossier requirements and blocker

A live production run requires a committed JSON dossier under
`research/dossiers/` that passes `validate_dossier("true-crime", ...)`:

- Required: `case_title`, `jurisdiction`, `case_status` (one of allegation,
  investigation, charged, trial, convicted/conviction, acquitted, appeal,
  overturned, unresolved, unknown), `as_of_date`, `sources`, `allegations`,
  `timeline`, `victims_protected: true`, `minors_protected: true`,
  `sensational: false`.
- Each source: unique `id`, HTTPS `url`, `publisher`, `type`. At least two
  independent domains and publishers. At least one `court` / official / primary
  legal source.
- Each allegation: labelled legal status, at least two independent source IDs;
  a conviction claim must cite a primary court/official source.
- Each timeline event: date, event text, source IDs.
- Protect victims, minors and private individuals; no private addresses,
  identifying details, graphic content or unsupported accusations.

No such verified Turkish primary-source dossier was established. Available
search results were secondary news/aggregator pages; an official court record
URL could not be verified. Creating an unsourced dossier would violate the
fail-closed editorial rule. **Blocker:** obtain and verify a public official
court/prosecutor source plus an independent second source for a specific case.
Then commit the dossier, validate it, dispatch `phase3-production.yml` with
`synthetic:false`, and verify the MP4/SRT/thumbnail/`package.json` artifact.

### 4.4 Rwanda source review (read-only)

Repo `ParadisLabs/rwanda-crypto-access-platform` at `bc7fa91`. Reviewed README,
compliance/assumptions/deployment/state-machine docs, config, auth/session
middleware, password hashing, routes, market proxy, ledger/withdrawal payout
service, schema migrations and CI. Local checks: `npm test` 69/69 pass,
`npm run typecheck` pass.

Findings:

- Clearly marked simulation only: no live money, exchange execution, MoMo/bank
  adapters or blockchain monitoring; every `/api` response sets
  `X-Demo-Mode: simulation-only`; demo banners and mock-address warnings exist.
- Server-side authorization: RBAC middleware, customers get 404 for other
  customers' records, operators get 403 on customer-only admin actions,
  self-approval blocked for deposits, rejection/approval require reasons.
- Money/ledger controls: integer/BigInt units, server-side state machines with
  optimistic `WHERE state = ?` guards, append-only ledger/audit triggers,
  exactly-once idempotency keys, no negative balances, reservations and
  release/settle transitions.
- Auth/session: scrypt password hashing with timing-safe compare; HMAC-SHA256
  session token with timing-safe verify and 12h expiry; HttpOnly SameSite=Strict
  cookie with Secure under production. `SESSION_SECRET` falls back to a dev
  value if unset; Render blueprint generates one, but production deployments
  must set it explicitly.
- Minor prototype observations (not production blockers for a demo):
  `Math.random()` is used for some reference/ID strings rather than CSPRNG;
  session tokens are stateless so logout clears the cookie but does not revoke
  server-side; single-admin approval and mock market fallback are documented
  prototype limits.
- CI workflow runs typecheck, tests and build with pinned Node 24.21.0. Last
  commit `bc7fa91 Add main-branch simulation CI checks (#3)`.
- No code changes made; this repo remains simulation-only.

### 4.5 Secret shadowing

- Repository secret names for `ParadisLabs/opshub`: CLOUDFLARE_ACCOUNT_ID,
  CLOUDFLARE_API_TOKEN, CONNECTIONS_ENCRYPTION_KEY, CONVEX_DEPLOY_KEY,
  DASHBOARD_PASSWORD, GEMINI_API_KEY, HUB_CRON_SECRET, HUB_URL,
  HUB_WEBHOOK_SECRET, OPSHUB_GITHUB_TOKEN, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
  TELEGRAM_WEBHOOK_SECRET.
- Organization secret names visible to the repo: CLOUDFLARE_ACCOUNT_ID,
  CLOUDFLARE_API_TOKEN, CONVEX_DEPLOY_KEY, D1_DATABASE_ID, GEMINI_API_KEY,
  GROQ_API_KEY, HUB_URL, HUB_WEBHOOK_SECRET, OPSHUB_GITHUB_TOKEN, PIXABAY_API,
  R2_BUCKET_NAME, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_WEBHOOK_SECRET.
- Overlapping names: repo secrets take precedence over org secrets for the same
  name; no required runtime name is missing except `APIFY_TOKEN` (optional,
  blocker for Flip discovery). Values were not read. Org-level secret listing
  itself returns 403 for this token, but the repo-visible org secret list is
  available and used here.

### 4.6 Mobile and tablet checks

Headless Chromium at 390×844 and 820×1180 against production:

| Page | Overflow | Result |
| --- | --- | --- |
| Owner `/dashboard` | No horizontal overflow at both sizes | Loads live; User Management visible; Add user / Copy link / Reset passcode / Preview as user controls present |
| Secondary `/user/<link>` | No horizontal overflow at both sizes | Sign-in hidden after login; Your dashboard + ICC card; no owner shell |
| Scoped `/user/engine/icc` | No horizontal overflow at both sizes | ICC scoped view loads 50 signals; 0 "Flag as notice" buttons for read-only liveqa; no access-denied message; no owner shell |

Screenshots: `artifacts/ui-checks/owner-dashboard-mobile.png`,
`owner-dashboard-tablet.png`, `secondary-dashboard-mobile.png`,
`scoped-icc-mobile.png`, and related tablet images.

## 5. Commits and deployment runs

- PR #131 squash merge `4777a7e` — authorization fix, scoped-view permission
  read fix, regression tests.
- Deploy run `52524687937` on `4777a7e` — success. Jobs: test-worker 523 pass,
  deploy-preflight success, deploy success.
- Earlier: Deploy #499 (`00c4d62`) `/user` fix; Deploy #498 (`fd2d2d9`); PR #127
  (`d6c3428`) `/acks` isolation; `/acks` tests `0ecedeb`.
- Studios: trendscope `f5ff3a3` dossier, `6aeec1e`/`9a2f9e9` package;
  Turkish `c580267`/`b904b41` package; deep-history `3c54f96` package.
- Report update commit: see git history for this file.

## 6. Remaining blockers

1. **ICC fresh end-to-end signal** — BLOCKED — UNVERIFIED. Evidence: run
   `52526426426` health gate BLOCKED, 5/6 symbols unavailable from Yahoo 429 /
   Stooq challenge, no OANDA/TWELVEDATA credential. Need a keyed read-only data
   source, then re-run and verify a new signal in dashboard and Telegram.
2. **Business Flip discovery** — BLOCKED — UNVERIFIED. Evidence: live search
   `APIFY_TOKEN is not configured`; secret name list confirms missing from repo
   and org; engine commit `40f07ad` pauses Apify after account hard limit.
3. **Turkish True Crime live production** — BLOCKED — UNVERIFIED. Evidence: no
   committed dossier; requirements in section 4.3; no verified official/primary
   Turkish source established.
4. **Telegram chat content** — cannot be read from this environment; only
   engine logs and the stored signal can be verified.

## 7. Cost

No paid services, subscriptions, plan changes or new recurring costs were
introduced. No Apify request was sent. No publishing or live trading was
enabled.

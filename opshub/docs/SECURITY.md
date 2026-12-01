# ParadisLabs — Security

Verified locally on 2026-12-01. Nothing here was verified against a deployed
origin. No secret value is reproduced in this repository, in tests, in logs or
in this document — only environment variable **names**.

---

## 1. Trust boundaries

| Boundary | Who may cross | How |
|---|---|---|
| Telegram operator | one allowlisted chat id | `x-telegram-bot-api-secret-token` must equal `TELEGRAM_WEBHOOK_SECRET`, then chat id must be in `TELEGRAM_CHAT_ID` |
| Studios / engines | any holder of `HUB_WEBHOOK_SECRET` | HMAC-SHA256 over the raw body |
| Admin HTTP | holder of `HUB_WEBHOOK_SECRET` | `x-ops-secret` header (preferred) or `?secret=…` on legacy admin routes |
| Dashboard operator | holder of `HUB_WEBHOOK_SECRET` | `x-ops-secret` header only, same-origin check, rate limit |
| Browser | anyone | public sanitized reads: `/`, `/dashboard`, `/dashboard/snapshot`, `/utilities`, `/health`, `/repos` |
| GitHub | `OPSHUB_GITHUB_TOKEN` | dispatch only, never write to repos |

In `ENVIRONMENT=production` the Telegram webhook refuses to start unless
`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` and `TELEGRAM_CHAT_ID` are all
present (503). In development, an unset `TELEGRAM_CHAT_ID` allows any chat —
that is a local convenience and is explicitly blocked in production.

## 2. Route authorisation matrix

| Route | Method | Auth |
|---|---|---|
| `/` `/dashboard` `/dashboard/snapshot` `/utilities` `/health` `/repos` | GET | public, sanitized |
| `/dashboard/data` | GET | public (legacy, studio+status only) |
| `/ingest` `/emit` `/legacy/produce` | POST | HMAC |
| `/jobs` `/jobs/:id/status` `/jobs/:id/approve` `/cancel` `/retry` `/dispatch` | POST | HMAC |
| `/jobs/:id` `/jobs` (list) | GET | HMAC over canonical string |
| `/reminders` `/settings` | GET | admin secret |
| `/emergency-stop` `/init-db` `/debug-dispatch` `/debug-ai` `/set-webhook` | POST | admin secret + write rate limit |
| `/dashboard/control` | GET | admin secret (header), same-origin |
| `/dashboard/action` | POST | admin secret (header), same-origin, 30/min per client |
| `/dashboard/test-connection` | POST | admin secret (header), same-origin, 6/min per client |
| `/dashboard/artifacts` | GET | admin secret (header), same-origin |
| `/dashboard/artifact` | GET | HMAC-signed, expiring link (≤15 min), `jobs/` prefix only |
| `/files/*` | both | HMAC + per-request expiry |
| `/tg-webhook-info` | GET | admin secret |
| `/telegram` `/_telegram` | POST | Telegram secret token + chat allowlist |

## 3. Findings fixed in this pass

1. **Emergency stop could be bypassed from Telegram.** `POST /dispatch` checked
   the stop, but Telegram `/run` did not, so an operator with the stop engaged
   could still start productions. The check now lives at the single dispatch
   choke point (`dispatchGitHubDetailed`) and covers `/run`, `/dispatch`, the
   pre/post-news ICC guards, the sweep self-heal and the admin debug routes.
   `opshub/test/emergency.test.mjs` proves no outbound request is attempted.
2. **Dispatch failed open when the stop was unreadable.** A dispatch with no
   database previously proceeded. It now refuses (`503`, fail-closed).
3. **Emergency-stop audit rows collided.** Engage and clear within the same
   second reused the same ledger `job_id`, so the second overwrote the first and
   the history lost an event. The id now includes the state.
4. **`hono` advisory (GHSA-4m76-xfj5-7975 and four siblings).** `npm audit`
   reported one moderate vulnerability at 4.13.13; `npm audit fix` moved the
   lockfile to 4.13.23 and `npm audit --omit=dev` now reports **0
   vulnerabilities**. All Worker tests pass. None of the affected
   helpers (`mount`, `csrf`, `validator('form')`, `css`) are used here, so this
   was hygiene rather than an exploited path.
5. **The dashboard was read-only, so no control had an action.** Adding writes
   needed a credential the browser could not leak. The operator secret is typed
   into the page, held in `sessionStorage` for that tab only, and sent in the
   `x-ops-secret` header. It is never in the URL, a cookie, `localStorage`, the
   HTML, the snapshot or a log; a 401 locks the controls. Same-origin and
   `Sec-Fetch-Site` checks block cross-site writes, and the in-isolate limiter
   bounds request floods. `opshub/test/control.test.mjs` covers each rule.
6. **Artifact files are not public.** R2 objects are served through
   `/dashboard/artifact` with an HMAC signature over `GET`, the object key and
   an expiry of at most 15 minutes; keys must start with `jobs/`, so a link
   cannot be pointed at another object or traverse upward.
7. **Admin token comparisons are constant-time.** `isAdmin` and every control
   route compare through `secureEquals`, and no new route accepts the secret in
   a query string.

## 4. Open risks (accepted or scheduled, not hidden)

| # | Risk | Impact | Recommendation |
|---|---|---|---|
| 1 | Legacy admin GETs (`/report`, `/settings`, `/tg-webhook-info`, `/init-db`) still accept `?secret=` | may appear in proxy/browser history | the header is now accepted everywhere and used by the dashboard; pick it up on the next edit of each script. `/emergency-stop` and all `/dashboard/*` writes are header-only |
| 2 | Rate limiting is per-Client-IP in a single isolate | a coordinated multi-colo flood is not bounded | add a Cloudflare rate-limit rule for `/dashboard/action`, `/ingest` and `/telegram` before a public launch |
| 3 | No replay window on signed writes | a captured signed body can be replayed | writes are idempotent by `event_id` / `job_id`, so replay cannot duplicate work; a replayed *older* status could still regress a job. Add a `reported_at` freshness check when convenient |
| 4 | `GET /init-db` mutates schema | non-idempotent verb on a GET | admin-gated and harmless (`CREATE TABLE IF NOT EXISTS`); convert to POST on the next change |
| 5 | `opshub/index.js` bundled artifact tracked at repo root | a stale copy of `hono` could be deployed by mistake | the Worker deploys `worker/index.js` only (`wrangler.jsonc`); the bundle is not referenced by any script and is left untouched rather than deleted without your say-so |
| 6 | No CORS headers are set | browser cross-origin reads are blocked by default (good) | keep it that way; add explicit CORS only if a separate origin ever needs the snapshot |
| 7 | Python dependency audit not run | unknown state | `pip-audit` is not installed in this workspace; run it in CI where the index is reachable |
| 8 | `TELEGRAM_CHAT_ID` accepts a comma list | a second operator chat silently gains full control | keep it to one id unless a second operator is intended |

## 5. Secret handling rules enforced here

- `.gitignore` excludes `.env`, `.env.*`, `*.key`, `.dev.vars`, `.groq_key`.
- Tests assert that secrets never appear in the dashboard HTML, the snapshot,
  the utilities registry or the readiness endpoints (names only).
- `scripts/sync-worker-secrets.mjs` prints secret **names**, never values, and
  supports `--dry-run`.
- Provisioning/deploy scripts read Cloudflare credentials from the environment;
  nothing is written into `wrangler.jsonc` (`database_id` stays empty and is
  injected at deploy time).
- Error responses are truncated and generic (`hub misconfigured`,
  `invalid signature`); provider error bodies are logged with a length cap.

## 6. Unsafe-by-design switches (all default OFF)

| Variable | Enables |
|---|---|
| `ICC_UNATTENDED_ENABLED` | 10-minute ICC schedule |
| `DEEP_HISTORY_PRODUCTION_ENABLED` | daily Deep History production |
| `FLIP_DISCOVERY_ENABLED` | Business Flip discovery (potential Apify spend) |
| `BRAINROT_PRODUCTION_ENABLED` | Turkish studio scheduled production |
| `BRAINROT_PUBLISHING_ENABLED` | Turkish studio publishing path |

Publishing, live trading, real crypto custody, purchases, seller contact and
automatic social posting remain disabled everywhere.

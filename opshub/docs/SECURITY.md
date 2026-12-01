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
| Admin HTTP | holder of `HUB_WEBHOOK_SECRET` | `x-ops-secret` header or `Authorization: Bearer …` only; `?secret=` is refused |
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
| `/emergency-stop` `/init-db` `/debug-dispatch` `/debug-ai` `/set-webhook` `/retention/run` | POST | admin secret (header) + durable rate limit |
| `GET /init-db` | GET | 405 with `Allow: POST` — schema creation is never a GET |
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
   route compare through `secureEquals`, and no route accepts the secret in a
   query string.
8. **Query-string admin secrets removed.** `?secret=` worked on `/settings`,
   `/report`, `/tg-webhook-info`, `/init-db`, `/retention/run` and
   `/set-owner` (body field). A secret in a URL can be written to proxy logs,
   browser history, bookmarks and `Referer` headers. `isAdmin` is now
   header-only, `/set-owner` needs `x-ops-secret` to change an existing owner,
   and the failure watcher no longer accepts `?token=`. Tests in
   `test/security.test.mjs` pin each refusal.
9. **Schema creation was a GET.** `GET /init-db` could create tables from a
   link preview or a prefetch. It is `POST`-only now; a GET answers `405` with
   `Allow: POST` and touches nothing.
10. **Rate limiting was per-isolate.** Cloudflare runs many isolates, so the
    in-memory window bounded only one of them. `dbRateLimit` keeps a shared
    `rate_limits` bucket in D1 for `/dashboard/action`,
    `/dashboard/test-connection` and `/emergency-stop`, on top of the cheap
    in-memory check. It fails open on a storage error so a D1 hiccup can never
    lock the operator out of the emergency stop.
11. **Signed writes had no freshness bound.** A signature proves the sender,
    not the moment. Bodies carrying `reported_at` / `occurred_at` / `sent_at` /
    `timestamp` outside a 15-minute window are refused (`400 stale signed
    request`), and a report older than the job's last update cannot rewind
    progress (`409 stale status report ignored`). Payloads without a timestamp
    stay accepted for older clients; `event_id` / `job_id` idempotency still
    applies. The ICC backlog sync is deliberately exempt because it replays
    stored events on purpose.

## 4. Open risks (accepted or scheduled, not hidden)

| # | Risk | Impact | Recommendation |
|---|---|---|---|
| 1 | `/ingest` and `/jobs/*` are still limited only in-isolate (writes to D1 are limited durably) | a coordinated multi-colo flood on read-ish routes is not bounded | add a Cloudflare rate-limit rule for `/ingest`, `/jobs/*` and `/telegram` before a public launch — it needs dashboard access, not code |
| 2 | Signed bodies without a timestamp are accepted | an old capture can be replayed | all current studios send `reported_at` / `occurred_at`, so the freshness check applies; make the timestamp mandatory once every client is confirmed updated |
| 3 | `opshub/index.js` bundled artifact tracked at repo root | a stale copy of `hono` (and the old query-secret admin code) could be deployed by mistake | the Worker deploys `worker/index.js` only (`wrangler.jsonc`); the bundle is referenced by nothing. Deletion is left to you rather than done unilaterally |
| 4 | No CORS headers are set | browser cross-origin reads are blocked by default (good) | keep it that way; add explicit CORS only if a separate origin ever needs the snapshot |
| 5 | Python dependency audit not run | unknown state | `pip-audit` is not installed in this workspace; run it in CI where the index is reachable |
| 6 | `TELEGRAM_CHAT_ID` accepts a comma list | a second operator chat silently gains full control | keep it to one id unless a second operator is intended |
| 7 | The emergency stop is one `kv` row | a caller who can write D1 directly bypasses it | D1 access is account-scoped; keep the Cloudflare token least-privilege and rotate `HUB_WEBHOOK_SECRET` if it leaks |
| 8 | Read routes still self-heal a missing schema (`CREATE TABLE IF NOT EXISTS`) | a public GET can issue DDL once per isolate on a fresh deployment | provisioning is explicit (`POST /init-db`, `npm run provision:d1`); the DDL is idempotent, non-destructive and now cached per database per isolate. Run `POST /init-db` right after a deploy and the reads never write |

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

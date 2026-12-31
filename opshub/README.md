# OpsHub v2 — Telegram-first hub for the fleet

**OpsHub** is the central hub that coordinates your five dispatchable repos: `icc-engine`, `trendscope-studio`, `turkish-true-crime-studio`, `deep-history-studio`, and `flip-broker`. The canonical repository list lives in `config/repositories.json`.

## Philosophy: Telegram-first, web-API second

The primary human interface is **Telegram**. The web API (`/ingest`, `/emit`, etc.) is the machine interface — your repos' `hub.py`/`hub_sync.py` POST signed events to it. The Telegram bot lets you interact with OpsHub directly from any chat.

**Key design decisions:**

- **Idempotent delivery**: every event is deduped by `repo + event + signature/timestamp` hash. Duplicate deliveries are silently skipped.
- **Delete is final**: clicking `[⏹ Stop repeating]` or calling `/delete <id>` flips a reminder's status to `cancelled`. Sweeps skip cancelled rows. A cancelled reminder can **never** resurrect itself.
- **Repeating reminders advance in place**: the sweep cron advances a repeating reminder's state rather than recreating it. This is the structural fix for the "keeps repeating" bug.
- **Webhook-based Telegram bot**: uses `setWebhook`, never polls `getUpdates`. This avoids colliding with your three existing `getUpdates` listeners in `trendscope-studio`, `turkish-true-crime-studio`, and `icc-engine`.

## Quick start

### 1. Deploy the hub

```bash
cd opshub
wrangler deploy
```

### 2. Set secrets in all 5 repos

Add these **GitHub Actions secrets** to each repo (icc-engine, trendscope-studio, turkish-true-crime-studio, deep-history-studio, flip-broker):

| Secret name | Value |
|---|---|
| `HUB_URL` | `https://<your-hub>.freebuff.dev` (or your preview URL) |
| `HUB_WEBHOOK_SECRET` | a shared secret string (e.g. `ops-hub-secret-2026`) |
| `HUB_GITHUB_TOKEN` | a PAT with `repo`, `workflow`, `admin:repo_hook` scopes |
| `TELEGRAM_BOT_TOKEN` | your shared Telegram bot token |

### 3. Verify the bot

Talk to your Telegram bot:

```
/repos      - List registered repos
/status     - Hub status
/trigger <repo> [topic] - Trigger a production run
/reminders  - List active reminders
/remind 48 <text>   - Set one-shot 48h reminder
/remind 24 every <text> - Set repeating reminder
/delete <id> - Cancel a reminder (final, with [⏹ Stop] button)
/forget flip:XYZ - Forget a flip broker reminder chain
```

## Event flow

### Machine: repo → Hub → GitHub Dispatch

Each repo's `hub.py`/`hub_sync.py` POSTs signed events to `$HUB_URL/ingest`:

- **`opshub.produce`** — triggers studio production (fires GitHub `opshub.produce` dispatch)
- **`icc.run`** — triggers icc-engine workflow (fires GitHub `icc.run` dispatch)
- **`studio.produce`** — handles studio production legacy events

The hub verifies `x-hub-signature-256` (HMAC-SHA256). If missing, falls back to unsigned `/emit` (legacy, still deduped by payload hash).

### Human: Telegram bot

You talk to the bot in Telegram. Commands cover repo management, triggers, reminders, and deletion.

## Cron sweep

A GitHub Actions workflow (`.github/workflows/sweep.yml`) fires every 10 minutes:

- Finds pending reminders whose `trigger_time` has arrived
- Delivers them via Telegram bot API
- Marks them as `sent` (or `cancelled` if delete was pressed)
- Repeating reminders advance in-place; cancelled ones are skipped

## Repository authority

The hub is authority over all 5 repos. Adding a new repo is one config entry in `repo_registry`. The hub can dispatch `opshub.produce`, `icc.run`, and `studio.produce` events to any registered repo.

## Telegram bot commands

| Command | Description |
|---|---|
| `/repos` | List registered repos |
| `/status` | Hub status (optionally `?repo=XYZ`) |
| `/trigger <repo> [topic]` | Trigger a production run |
| `/newseries <repo>` | Start a new series for a repo |
| `/reminders` | List active reminders |
| `/remind 48 <text>` | Set one-shot 48h reminder |
| `/remind 24 every <text>` | Set repeating 24h reminder |
| `/delete <id>` | Cancel a reminder (final — [⏹ Stop] button) |
| `/forget flip:XYZ` | Forget a flip broker reminder chain |

## Per-project lifecycle control

Each registered project has persisted operator intent in D1 (`kv` key
`lifecycle:<project>`). Intent survives deploys, isolate restarts and scheduler
sweeps, so a paused or stopped project cannot be reactivated by a refresh or a
sweep.

| Route | Method | Purpose |
|---|---|---|
| `/dashboard/lifecycle` | GET | Project list with intent, active/stale counts and last activity. Read-only. |
| `/dashboard/lifecycle/:id` | POST | `{"action":"start"\|"resume"\|"pause"\|"stop"}`. Records intent and an audit row; never starts or cancels a workflow. |
| `/dashboard/lifecycle/:id/recover` | POST | Marks stale rows failed. The only path that closes work a studio abandoned without a status update. |

Dispatches for a paused (`423`) or stopped (`423`) project are refused by
`/dashboard/produce`, `/dashboard/sync/flip`, `/dashboard/publish-request` and
the signed `/dispatch` production contract. A project's state never affects
another project's dispatches; the global emergency stop remains separate.

A status that claims work is in flight but has not been updated for four hours
is reported as **stale**, not running, and is excluded from the active count.
Recovery marks the row failed — it does not silently re-run it.

## Weather and clock (independent of telemetry)

The command centre's weather card and clock do **not** depend on the telemetry
snapshot. A slow or failing GitHub call can no longer leave them stuck on
"Waiting for telemetry":

| Route | Method | Behaviour |
|---|---|---|
| `/dashboard/weather` | GET | Open-Meteo forecast for Nicosia (`35.1856, 33.3823`, `Europe/Nicosia`), 4 s timeout, one retry for network/5xx/429 only, D1 cache used only as a labelled fallback. |
| `/dashboard/data` | GET | Telemetry only. Engine signals race a 6 s budget (`ENGINE_BUDGET_MS`); a slow GitHub returns cached rows with `engines_degraded: true` instead of failing the snapshot. |

The response is always explicit about what it knows:

- `weather.state = "live"` — a fresh observation from Open-Meteo.
- `weather.state = "cached"` — an older observation, with `age_s` and the live failure reason.
- `weather.state = "unavailable"` — no observation; the card shows the reason and retries after 60 s.

The clock renders from the device clock in `Europe/Nicosia` **before** any
request, keeps ticking if every API fails, and never reads the snapshot.

**Diagnosis of the old "CONNECTING / Waiting for telemetry" stall:** there were
two independent causes.

1. The inline dashboard script contained regex literals whose backslashes were
   consumed by the HTML template literal (`/^https://github.com/...`), a
   JavaScript **syntax error**. No line of the dashboard script ran, so the pill
   could never leave "Connecting" and the clock never started. The URL patterns
   are now built outside the template and JSON-encoded into the page.
2. `/dashboard/data` awaited `repoStatuses()` (one GitHub workflow call per
   repository, 7 s timeout each) and Open-Meteo inside the same response, while
   the browser aborts after 15 s. On a cold cache a slow GitHub minute exceeded
   the client budget, so the page never reached its first successful render.

`dashboard.test.mjs` now parses the emitted script and checks the URL pattern, so
a regression of either kind fails the suite instead of freezing production.

## Connections Centre

One place to authorize a provider once, verify it with a real API call, and let
every ParadisLabs project reuse the same connection.

| Route | Method | Purpose |
|---|---|---|
| `/dashboard/connections` | GET | Per-provider card state: authorized/verified/blocked, account, granted scopes, capabilities, last verification, missing requirements. No token material. |
| `/dashboard/connections/:id/start` | GET | Creates a single-use OAuth state (10 min), PKCE S256 and nonce, then redirects to the provider. Refuses with `409` when app credentials or the encryption key are missing. |
| `/dashboard/connections/:id/callback` | GET | Validates state (unknown/replayed/expired/provider-mismatch refused), verifies the nonce, exchanges the code, encrypts the tokens and redirects back to `/dashboard` with a result label. |
| `/dashboard/connections/:id/verify` | POST | Refreshes an expiring token, then performs a real provider call. Updates `last_verified_at` only on success. |
| `/dashboard/connections/:id/disconnect` | POST | Revokes at the provider where the API supports it, then always deletes the local row. |

### Required Worker secrets

| Secret | Purpose |
|---|---|
| `CONNECTIONS_ENCRYPTION_KEY` | Base64 of 32 random bytes. Without it, OAuth storage is **blocked** — there is no plaintext fallback. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth 2.0 Web client + YouTube Data API v3. |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | TikTok developer app with Login Kit. |
| `META_APP_ID`, `META_APP_SECRET` | Meta app with Facebook Login + Instagram Graph API. |
| `POSTIZ_API_URL`, `POSTIZ_API_KEY` | Self-hosted Postiz instance and API key. |
| `RENDER_API_KEY` | Render API key (services and the Rwanda demo service). |
| `HUB_GITHUB_TOKEN` | Fine-grained token: Actions read/write, Contents read. |
| `GROQ_API_KEY`, `GEMINI_API_KEY` | AI gateway providers (task routing, fallback, live health checks). |
| `PIXABAY_API` | Media library gateway: image and video search, D1 result cache, R2 asset staging. |
| `TELEGRAM_BOT_TOKEN` (+ `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`) | Operator alerts. |
| `OANDA_API_TOKEN`, `OANDA_ACCOUNT_ID` | Practice host, read-only account and candles. No order endpoints are ever called. |
| `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` | eBay Browse API asking-price context. |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Read-only inventory of the hub's own Workers, D1 and R2 (Workers Scripts:Read, D1:Read, R2:Read). |
| `HUB_PUBLIC_URL` | Optional, pins the OAuth redirect origin when the Worker is behind a custom domain. |

`open-meteo` is keyless: there is nothing to configure, and Verify performs one
live Nicosia forecast. `rwanda-hosting` and `render` share `RENDER_API_KEY` but
have separate cards, because a Render key that works is not proof that the
Rwanda demo service exists.

Register the exact redirect URI shown on each card:
`https://<worker-host>/dashboard/connections/<provider>/callback`.

### Security model

- OAuth state is 256-bit, provider-bound, single-use and expires after 10 minutes; consumption is a conditional `UPDATE`, so concurrent callbacks cannot both win.
- PKCE S256 for Google and TikTok; the nonce is checked against the returned `id_token`.
- Access and refresh tokens are sealed with AES-GCM and bound to their provider via additional authenticated data. A ciphertext moved to another row fails to decrypt.
- The dashboard, logs and redirects never receive a token, code or state value; tests assert this against the API JSON and the D1 rows.
- Secret-mode providers keep the credential in the Worker secret store. "Connect" explains exactly what to add and where; "Verify" is a real provider call, so a present key is never presented as a working connection.
- Every mutation is `POST`, requires the operator credential and refuses a cross-origin `Origin`.

Connecting a provider grants a capability only. It never dispatches a workflow,
publishes, trades or purchases, and page load never starts anything.

### Consumed by projects

Every provider declares the projects that consume it (`PROVIDER_CONSUMERS` in
`worker/providers.js`) and every project declares what it needs
(`PROJECT_CONNECTIONS` in `worker/lifecycle.js`):

| Project | Required | Any of | Publishing (only when enabled) |
|---|---|---|---|
| OpsHub | `github-actions` | `cloudflare`, `open-meteo` | — |
| English Faceless | `github-actions` | `groq` or `gemini` | `google-youtube`, `tiktok`, `meta`, `postiz` |
| Turkish Studio | `github-actions` | `groq` or `gemini` | same |
| Deep History | `github-actions` | `groq` or `gemini` | same |
| ICC engine | `github-actions` | `oanda` | — |
| Business Flip | `github-actions` | `business-flip` | — |
| Rwanda Crypto Access | — | `render`, `rwanda-hosting` | — |

A connection only counts once its **live verification** succeeded; a present
secret is never treated as a working provider. `/dashboard/connections` returns
this per-project `projects` view, `/dashboard/lifecycle` attaches it to each
project, and `/dashboard/produce` plus the signed `/dispatch` return
`capabilities` and `warnings` with the queued job, so a dispatch is never
mistaken for a fully capable run. Publishing stays disabled regardless.

### Dispatch enforcement, rate limits and signed freshness

- Operator intent (pause/stop) is enforced on **every** dispatch path: dashboard
  produce, Flip sync, Telegram `/run`, `/sync flip`, the Flip status buttons, the
  signed `/dispatch` contract and the cron self-heal in `/sweep`.
- Write paths are rate limited in **D1** (`rate_limits` table, fixed window), not
  in isolate memory: `/dispatch` 30/min per studio, `/jobs` 120/min, `/ingest`
  600/min per source, `/acks` 120/min, dashboard produce 10/min, Flip sync
  6/min. A refusal is `429` with `retry_after_s`.
- Signed writes accept an optional `x-hub-timestamp` (unix seconds). When it is
  present the signature must cover `<timestamp>.<raw body>` and the request must
  be within 300 s, so a captured request cannot be replayed later. Legacy
  body-only signatures still verify and are marked `fresh:false` internally.
  Example: `sha256=HMAC_SHA256(secret, "<timestamp>.<body>")`.

## Scheduler

Schedules are stored in D1 (`schedules`, `schedule_runs`) and surfaced in the
dashboard under **Schedules**. Times are wall-clock in `Europe/Nicosia` by
default, so a daily 08:00 stays 08:00 across both DST changes; recurrence can be
one-time, daily, weekdays or selected weekdays.

- The Worker's own `*/5 * * * *` Cron Trigger claims due occurrences, and the
  signed `/sweep` ping claims them too. Both are idempotent: every occurrence is
  inserted under a `UNIQUE(schedule_id, scheduled_for)` key, so an overlapping
  or repeated run can never dispatch twice.
- A slot missed by more than 15 minutes is recorded as `missed`, not fired late.
  The schedule still advances to its next occurrence.
- The global stop and each project's persisted operator intent are checked
  before dispatch; a blocked run is recorded as `blocked` and the schedule
  advances instead of retrying in a loop.
- Only implemented actions can be scheduled: a studio synthetic render
  (`opshub.synthetic_test` / `opshub.synthetic_smoke`), an ICC shadow scan, or
  Flip discovery. Publishing, live trading and purchases are never schedulable.

| Route | Purpose |
| --- | --- |
| `GET /dashboard/schedules` | schedules, runs, next occurrence, safeguards |
| `POST /dashboard/schedules` | create (validated, same-origin) |
| `POST /dashboard/schedules/:id` | `{"op":"pause"\|"resume"\|"delete"}` |
| `POST /dashboard/schedules/:id/run` | explicit run now (still blocked by stop/intent) |

The Telegram command `/schedules` reports the active schedules and their next
run in the operator's configured timezone.

The dashboard form is wired like every other control: `Create schedule` posts
to `/dashboard/schedules`, the recurrence selector enables the date field for
one-time schedules and the weekday checkboxes for weekly ones, and the studio
topic field is required for studio actions. A regression test fails if any
static control in the page is rendered without a click handler.

## AI provider gateway

`worker/ai.js` is the single place every engine and the Telegram bot call AI.

- Gemini first, Groq second, automatic fallback on error; a missing model falls
  through to the next model on the same provider before the provider is marked
  failed.
- `AI_PROVIDER_ORDER` reorders providers; `AI_TASK_ROUTES="research=groq"` pins a
  task. Adding a provider means adding one entry to `AI_PROVIDERS`.
- Every live response is recorded in `ai_provider_health` (status, model,
  latency, successes, failures). Provider keys are scrubbed from stored errors.
- `POST /dashboard/ai/verify` performs one real, minimal generation per
  configured provider and returns status, model, latency and quota headers — no
  credential material. `POST /dashboard/ai/ask` is the shared completion route.

The deploy workflow calls `/dashboard/ai/verify` after every deployment, so a
rotated or revoked key turns the deployment red instead of failing silently.

## Web Research Centre

`worker/research.js` stores keyless research with full provenance.

- Discovery uses the Wikimedia search API; operator-supplied `https://` URLs are
  fetched directly. Private, loopback and link-local addresses are refused.
- Each source is stored in `research_sources` with URL, final URL, title, content
  type, retrieved-at timestamp, character count, content hash and the discovery
  method; the job lands in `research_jobs` with its project.
- Extracted text is labelled material to verify, never confirmed fact, and a run
  that reads nothing is recorded as failed rather than reported as a result.
- Authenticated browser sessions need an external runtime (`BROWSER_RUNTIME_URL`).
  A Worker cannot host a browser, so the dashboard reports `not_configured`
  instead of implying a session exists.

| Route | Purpose |
| --- | --- |
| `GET /dashboard/research[?project=]` | job history with sources and browser status |
| `POST /dashboard/research` | `{query, project, urls?}` run a job |

## Media library (Pixabay)

`worker/media.js` is the organisation's media provider surface. Studios reach it
through OpsHub instead of each holding their own media credential.

- `POST /dashboard/media` searches images or videos with `query`, `kind`,
  `orientation`, `order`, `category`, `image_type`/`video_type`, `min_width`,
  `min_height`, `safesearch`, `editors_choice`, `per_page` (3-50) and `page`.
  Unknown enum values are rejected instead of silently substituted.
- Identical searches are cached in D1 (`media_searches`) for 24 hours, as the
  Pixabay API terms require; a repeated search answers from cache with
  `cached: true` and its age. Assets are deduplicated by provider id in
  `media_assets` with source page, author, dimensions, duration and licence.
- Only `https` URLs on `pixabay.com`, `cdn.pixabay.com` or the Vimeo preview CDN
  are accepted, so a tampered row cannot redirect a download elsewhere.
- `POST /dashboard/media/stage` copies one library asset into the R2 `FILES`
  bucket at `media/pixabay/<id>-<hash>.<ext>` with its source URL, licence and a
  SHA-256 of the stored bytes. The URL always comes from the library row, never
  from the caller.
- `POST /dashboard/media/verify` performs one real search and records the
  outcome in `media_provider_health`. A present key is never reported as a
  working provider.
- A 429 is reported as `rate_limited` with `retry_after_s`; an invalid key as
  `authentication_failed`, with the key scrubbed from the message.

The licence is recorded, not interpreted: the Pixabay Content Licence still has
to be checked against the intended commercial use, and the library is never
redistributed as stock media. Nothing in this gateway publishes or uploads.

## Business Flip decisions

Every deal card carries **TAKE** and **SKIP**. The decision is stored in
`deal_decisions` (separately from the imported marketplace event stream, so a
sync cannot overwrite it) with the operator and timestamp, appears in the
dashboard snapshot, and can be undone.

TAKE records intent only. It never purchases, pays, contacts a seller or reposts
a listing; those stay separate, explicitly approved actions. `POST
/dashboard/deals/:id/decision` accepts `take`, `skip` or `clear`.

### Saved-deal detail, comps and state

`GET /dashboard/deals/:id` returns the stored sold-comp evidence, the
recomputed maximum offer, the seller-message draft and the shared history. The
offer is recomputed from the evidence with the same constants as
`flip_broker.py`; an engine number without evidence is reported separately and
never shown as this system's offer. Stale, undated, non-sold and future-dated
comps are listed with a rejection reason.

Allowed transitions: `found → taken|lost`, `taken → contacted|lost`,
`contacted → posted|lost`, `posted → won|lost`; `won` and `lost` are final.

- `POST /dashboard/deals/:id/status` with `{"to_state":"contacted"}` records a
  transition in `deal_transitions`, relays it to the engine when configured and
  returns `409` with the allowed next states for an invalid or repeated move.
- Telegram buttons use the same rule set. A repeat press is acknowledged and
  changes nothing; an invalid press is refused before any dispatch.
- `POST /dashboard/deals/:id/draft` saves an operator draft in `deal_drafts`.
  Nothing sends it; outreach stays manual and owner-approved.

## Publishing request record

A publish request is one persisted row in `platform_posts`, shared by the
dashboard and Telegram: project, studio, platform, channel, visibility, the
operator's editable owner message, status, who decided and when.

- `POST /dashboard/publish-requests/:id` with `{"op":"save_message","owner_message":"..."}`,
  `{"op":"approve"}` or `{"op":"reject"}`. Approval records the operator and
  timestamp and queues nothing to a platform; it is blocked by the global stop.
- No route uploads: YouTube stays private/unlisted, TikTok stays inbox-only, and
  public posting or Direct Post remains disabled until a publisher adapter is
  configured and separately enabled.

## Stabilisation pass (dashboard workspaces)

### Markets calendar and headlines

The Forex Factory weekly XML keeps the date and the time in separate fields and
its times are UTC. The parser now combines them, so an intraday release such as
CPI at 13:30 UTC appears at the saved local time instead of local midnight.

- `GET /dashboard/markets/calendar` returns high-impact events, `upcoming` /
  `released` / `awaiting_actual` status, forecast and previous values, the
  provider's actual when it exists, sensitive instruments and conditional watch
  entries. A watch entry only names a stored signal; no trade is created.
- `GET /dashboard/markets/headlines` returns feed-supplied headlines, links and
  thumbnails. A missing feed image is shown as a text fallback.
- Both responses quote the source and the last successful update.

### ICC tracking from a signal

- `POST /dashboard/icc/signals/:id/track` starts a paper plan from the stored
  signal's own entry, stop and target. A signal without a stop is refused with
  the missing field named.
- `GET /dashboard/icc/paper-trades/:id/tracking` reads the same keyless candle
  series as the chart and reports price, movement, stop/target distance,
  unrealised R, freshness and provider errors.
- Provider bar timestamps may be seconds or milliseconds; both are normalised,
  so a fresh candle is never shown as 1970 or as stale.

### Business Flip views

- `New Deals`, `Saved Deals` and `History` are separate panels.
- Discovery is gated on a real provider. This build has no enabled free
  marketplace provider, so `GET /dashboard/deals/discovery` returns
  `searched: false` and no marketplace is named as searched.
- `POST /dashboard/deals/:id/archive` (with `{"confirm":true}`) records a
  delete in `deal_archives`, removes the deal from the active queue and keeps
  its listing and transition history. Repeated presses are duplicates.

### Studio series

- `POST /dashboard/series/propose` proposes a title, description and topic from
  the studio niche (or the operator topic) for review. It saves nothing.
- `POST /dashboard/series` stores the reviewed series once; an existing title is
  returned instead of duplicated.
- `POST /dashboard/series/:id/episodes` dispatches one episode through the
  existing studio workflow. Publishing stays manual and owner-approved.

### Phone layout

The navigation becomes a fixed bottom bar, wide tables become stacked cards and
control rows wrap. Overview, Projects, Research, Markets, Deals, Connections,
Activity and Settings have no horizontal page overflow at 390 px.

## Stability posture

> "a broken hub cannot kill a render" — the studios say. The hub is designed so that:
> - A bad event can't cascade (dedup prevents replay)
> - A deleted reminder stays dead (structural, not advisory)
> - The bot can't collide with existing listeners (webhook-based, not poller)
> - Legacy `/emit` is available but never fatal

## License

MIT © Landry Paradis
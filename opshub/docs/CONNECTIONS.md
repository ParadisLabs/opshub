# ParadisLabs — Complete Your Connections

The dashboard's **Connections** view and this document are generated from the
same registry: `opshub/worker/connections.js`. If an entry is not in that file,
it is not claimed here.

How status is decided (no hand-written badges):

| Status | Meaning |
|---|---|
| **CONNECTED** | every required value is present **and** the last test passed |
| **PRESENT — TEST** | values are present but no test has run since the last deploy |
| **API KEY REQUIRED** | a required key or binding is missing |
| **NEEDS LOGIN** | an OAuth grant (or a required secret acting as login) is missing |
| **OPTIONAL** | not configured, and nothing breaks without it |
| **ERROR** | the last test failed; the stored message is shown |
| **UNAVAILABLE** | this codebase has no adapter for it — the button would be theatre |

Only environment variable **names** are listed. No value is ever rendered,
logged or returned by an endpoint.

---

## 1. Required to run the hub at all

| Service | Env / binding | Permission | Manual login? | Unlocks |
|---|---|---|---|---|
| GitHub | `OPSHUB_GITHUB_TOKEN` | Classic `repo`, or fine-grained Actions read/write + Contents read + Metadata read on the five studio repos | Yes — https://github.com/settings/tokens | Repository telemetry, workflow status, studio dispatch |
| Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET` | Bot token only | Yes — @BotFather, then send the bot `/start` | Commands, approvals, emergency stop, reminders, reports |
| Hub signing | `HUB_URL`, `HUB_WEBHOOK_SECRET` | Shared HMAC secret | No — you choose it | Signed job/event writes, artifact links, dashboard controls |
| D1 | binding `DB` | Worker binding | Cloudflare login for provisioning | Productions, jobs, events, reminders, stop state |

Provisioning order: `npm run provision:d1` → `npm run deploy:secrets` →
`npm run deploy:worker` (the deploy workflow defaults to `dry_run=true`) →
`POST /set-webhook`.

## 2. Optional, adds capability

| Service | Env / binding | Permission | Manual login? | Unlocks |
|---|---|---|---|---|
| R2 | binding `FILES` | Worker binding | Cloudflare login | Generated video, audio, thumbnails, QA reports in the dashboard |
| Groq | `GROQ_API_KEY` | Chat completions | Yes — https://console.groq.com/keys | Plain-language answers in Telegram |
| Gemini | `GEMINI_API_KEY` | Generative Language API | Yes — https://aistudio.google.com/apikey | Studio script/research steps |
| Cloudflare Workers AI | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Workers AI Read | Cloudflare token page | Vendor-neutral AI fallback |
| Pixabay | `PIXABAY_API_KEY` | Media search | Yes — https://pixabay.com/api/docs/ | Licensed stills and clips |
| Google Cloud TTS | `GOOGLE_TTS_API_KEY` | Text-to-Speech API key | Yes — Google Cloud console | Turkish narration voice |
| FFmpeg | `FFMPEG_BIN`, `FFPROBE_BIN` (optional paths) | local binary | No | Burn-in subtitles, muxing, short/long renders |

## 3. Publishing (approval-gated, adapters disabled)

| Service | Env | Permission | Manual path |
|---|---|---|---|
| YouTube | `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN`, `YOUTUBE_CHANNEL_ID` | `youtube.upload`, `youtube.readonly` | https://studio.youtube.com/ |
| TikTok | `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_REFRESH_TOKEN` | Content Posting API (`video.upload` / `video.publish`), app review | https://www.tiktok.com/upload |
| Meta / Instagram | `META_APP_ID`, `META_APP_SECRET`, `META_ACCESS_TOKEN` | `instagram_content_publish`, `pages_manage_posts`, `pages_read_engagement` | https://business.facebook.com/latest/home |

Approval in the dashboard records a decision. It does **not** upload, and no
endpoint claims a video was published.

## 4. Trading

| Service | Requirement | What it actually does |
|---|---|---|
| TradingView (public chart) | none — no key, no account | Embeds the official advanced-chart widget for `OANDA:XAUUSD`. It does **not** inherit your private TradingView login, watchlists, alerts or layouts. The Open TradingView button handles those. |
| cTrader demo | none yet — **no adapter exists** | `icc-engine` is a shadow/paper simulator over local data. The hub receives `trade.opened` / `trade.closed` events only; it has no price feed, no broker client and no live execution. |
| OANDA practice | none — **not implemented** | No client in this workspace. Live trading stays disabled. |

If the Trading view says "no live market feed", that is accurate: the chart is
TradingView's public data, while ICC numbers are recorded paper events.

## 5. Keyless utilities (nothing to configure)

| Utility | Source | Test available |
|---|---|---|
| Weather | open-meteo.com | Yes |
| Economic calendar | nfs.faireconomy.media (Forex Factory XML) | Yes |
| Headlines | BBC, ForexLive, Al Jazeera, CNN, DW RSS | — |
| Directions / area | OpenStreetMap Nominatim + OSRM | — |

## 6. Business Flip

| Service | Env | Note |
|---|---|---|
| eBay | `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` | Browse API, client-credentials OAuth |
| Apify | `APIFY_TOKEN` | **Metered.** Free credits are limited; discovery is off by default (`FLIP_DISCOVERY_ENABLED`) and capped by `FLIP_MAX_ACTIVE`. Leave it off to keep the monthly spend at zero. |

## 7. Deliberately unavailable

| Item | Why |
|---|---|
| cTrader / OANDA execution | No broker adapter; trading is shadow/paper only |
| Google Drive / Dropbox / OneDrive | No storage adapter in this codebase; R2 + local artifacts are the supported paths |
| n8n | Nothing is wired; the Worker and GitHub Actions already cover the scheduling this hub needs |
| Rwanda access platform | Repository not present in this workspace; must stay simulation-only when added |
| Google infrastructure migration | Explicitly out of scope per instruction |

## 8. Manual login is not API access

Logging into youtube.com, TikTok or Meta in a browser gives **this dashboard
nothing**. Each publishing path needs its own OAuth app, scopes and a refresh
token stored as a Worker/studio secret, and TikTok/Meta require app review
before posting is allowed. The dashboard says so rather than implying a login
grants access.

## 9. Testing a connection

Connections that expose a safe read-only call have a **Test connection** button
(GitHub `/user`, Telegram `getMe`, Groq `/models`, Gemini `/models`, Cloudflare
token verify, D1 `SELECT 1`, R2 `list`, open-meteo, Forex Factory XML). Each
test is stored in D1 (`kv` key `conn_probe:<id>`) and becomes one ledger row, so
the badge and the history cannot disagree. Providers without a safe read-only
call say **manual check only** — they never pretend to be tested.

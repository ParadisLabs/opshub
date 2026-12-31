# Central credential registry

Generated from `opshub/config/credentials.json` on 2026-12-11.
This file stores names, scope and measured status only. It never stores a value.

Status values: VALID (the provider answered a real request), PRESENT (the name resolves but no provider call was made), MISSING (nothing provides it), NOT REQUIRED (deliberately absent), INACCESSIBLE (cannot be read with the current token).

## Summary

| Status | Count |
| --- | --- |
| MISSING | 10 |
| NOT REQUIRED | 5 |
| PRESENT | 9 |
| VALID | 6 |

## Credentials

| Name | Provider | Scope | Consumers | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| `AISSTREAM_API_KEY` | AISStream | not configured | opshub | MISSING | God's Eye View reports the vessels layer as not_configured; no vessel marker is drawn |
| `APIFY_TOKEN` | Apify | repository | flip-broker | PRESENT | Repository secret only; discovery reports searched:true when an operator triggers it |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare | organization | opshub, trendscope-studio, turkish-true-crime-studio, deep-history-studio | VALID | Deploy workflow completed and the Worker serves the current version |
| `CLOUDFLARE_API_TOKEN` | Cloudflare | organization | opshub, trendscope-studio, turkish-true-crime-studio, deep-history-studio | VALID | Deploy workflow completed successfully |
| `CONNECTIONS_ENCRYPTION_KEY` | OpsHub | repository | opshub | MISSING | Absent at organization scope; OpsHub holds its own copy |
| `CONVEX_DEPLOY_KEY` | Convex | organization | opshub, trendscope-studio, turkish-true-crime-studio, deep-history-studio, flip-broker | PRESENT | Deploy Convex backend workflow reported success |
| `DASHBOARD_PASSWORD` | OpsHub | repository | opshub | MISSING | Absent from the organization. The OpsHub repository holds its own copy, which the token cannot read |
| `EBAY_CLIENT_ID` | eBay | not configured | flip-broker | MISSING | Not set. Flip discovery falls back to Apify and the free sources it already ships |
| `EBAY_CLIENT_SECRET` | eBay | not configured | flip-broker | MISSING | Not set; paired with EBAY_CLIENT_ID |
| `FIRMS_MAP_KEY` | NASA FIRMS | not configured | opshub | MISSING | God's Eye View reports the fires layer as not_configured; no fire marker is drawn |
| `GEMINI_API_KEY` | Google AI | organization | opshub, icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | VALID | models list returned 200 in all six repositories |
| `GITHUB_TOKEN` | GitHub | not configured | deep-history-studio | NOT REQUIRED | Actions provides it per run; it is not a stored secret |
| `GROQ_API_KEY` | Groq | organization | opshub, icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | VALID | GET /openai/v1/models returned 200 in all six repositories after the stale repository duplicates were removed |
| `HUB_CRON_SECRET` | OpsHub | not configured | opshub | MISSING | Absent at organization scope; OpsHub holds its own copy |
| `HUB_FETCH_URL` | OpsHub | repository | flip-broker | PRESENT | Repository secret only; it is a URL, not a credential |
| `HUB_GITHUB_TOKEN` | GitHub | organization | icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | PRESENT | Resolves in every project repository; OpsHub dispatches studio and engine runs with it |
| `HUB_URL` | OpsHub | organization | icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | VALID | Hub answers {"status":"ok","version":"3.9.3"} on the deployed origin |
| `HUB_WEBHOOK_SECRET` | OpsHub | organization | icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | PRESENT | Resolves in every project repository; signed events are accepted by /ingest |
| `META_APP_ID` | Meta | not configured | opshub | NOT REQUIRED | Publishing stays disabled in code |
| `OANDA_PRACTICE_TOKEN` | OANDA | not configured | icc-engine | MISSING | Absent in every repository. ICC falls back to Yahoo and reports DEGRADED when that fallback is rate limited |
| `OPSHUB_GITHUB_TOKEN` | GitHub | organization | opshub, trendscope-studio, turkish-true-crime-studio, deep-history-studio, flip-broker | PRESENT | Resolves in every repository |
| `OPSHUB_URL` | OpsHub | not configured | deep-history-studio | NOT REQUIRED | Code reads HUB_URL first and falls back to OPSHUB_URL; HUB_URL resolves everywhere |
| `PIXABAY_API` | Pixabay | organization | opshub, trendscope-studio, turkish-true-crime-studio, deep-history-studio | PRESENT | Resolves in every repository. Studio workflows now map it to the PIXABAY_API_KEY variable the provider code reads |
| `TELEGRAM_ALLOWED_USER_ID` | Telegram | not configured | icc-engine | MISSING | Absent in all six repositories. Inbound group controls stay disabled; a private chat still works |
| `TELEGRAM_BOT_TOKEN` | Telegram | organization | opshub, icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | VALID | getMe returned 200 in every repository |
| `TELEGRAM_CHAT_ID` | Telegram | organization | opshub, icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | PRESENT | Resolves in every repository; delivery is proven by the studio and engine runs that posted a render or scan summary |
| `TELEGRAM_WEBHOOK_SECRET` | Telegram | organization | opshub, trendscope-studio, turkish-true-crime-studio, deep-history-studio, flip-broker | PRESENT | Resolves in every repository |
| `TIKTOK_CLIENT_KEY` | TikTok | not configured | opshub | NOT REQUIRED | Publishing stays disabled in code |
| `TWELVEDATA_API_KEY` | Twelve Data | organization | icc-engine | MISSING | Absent in icc-engine repository secrets; provider is skipped and the engine reports the degraded state |
| `YOUTUBE_CLIENT_ID` | Google Cloud OAuth | not configured | opshub | NOT REQUIRED | Publishing stays disabled in code; adding the keys does not enable it |

## Owner actions

- `TELEGRAM_ALLOWED_USER_ID`: Add the numeric operator user id to disable nothing and enable group commands
- `OANDA_PRACTICE_TOKEN`: Create a practice API token in the OANDA account and add it to the icc-engine repository secrets
- `DASHBOARD_PASSWORD`: None if the repository copy is the intended value; the deploy injects it into the Worker
- `HUB_CRON_SECRET`: None if the repository copy matches the Convex environment value
- `CONNECTIONS_ENCRYPTION_KEY`: None while no OAuth connection is stored
- `EBAY_CLIENT_ID`: Add EBAY_CLIENT_ID and EBAY_CLIENT_SECRET to flip-broker only if the eBay feed should be used
- `EBAY_CLIENT_SECRET`: Add it to flip-broker together with EBAY_CLIENT_ID if the eBay feed should be used
- `YOUTUBE_CLIENT_ID`: Provide OAuth values only when publishing is approved
- `TIKTOK_CLIENT_KEY`: Provide OAuth values only when publishing is approved
- `META_APP_ID`: Provide OAuth values only when publishing is approved
- `TWELVEDATA_API_KEY`: Create a free Twelve Data key (800 requests/day) and save it as the organization secret TWELVEDATA_API_KEY
- `FIRMS_MAP_KEY`: Request a free FIRMS MAP_KEY and set it as a Cloudflare Worker variable (not only a GitHub secret)
- `AISSTREAM_API_KEY`: Create an AISStream API key and set it as a Cloudflare Worker variable; the WebSocket feed still needs a runtime that keeps a socket open

## Workflow references with no provider

None. Every `secrets.NAME` reference is in the inventory.

## Reference count

The workflows in scope reference 28 distinct secret names.


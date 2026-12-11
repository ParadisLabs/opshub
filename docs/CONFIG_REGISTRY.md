# Central credential registry

Generated from `opshub/config/credentials.json` on 2026-12-11.
This file stores names, scope and measured status only. It never stores a value.

Status values: VALID (the provider answered a real request), PRESENT (the name resolves but no provider call was made), MISSING (nothing provides it), NOT REQUIRED (deliberately absent), INACCESSIBLE (cannot be read with the current token).

## Summary

| Status | Count |
| --- | --- |
| MISSING | 7 |
| NOT REQUIRED | 5 |
| PRESENT | 9 |
| VALID | 6 |

## Credentials

| Name | Provider | Scope | Consumers | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| `APIFY_TOKEN` | Apify | repository | business-flip- | PRESENT | Repository secret only; discovery reports searched:true when an operator triggers it |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare | organization | opshub, faceless-studio, faceless-turkce-studio, deep-history-studio | VALID | Deploy workflow completed and the Worker serves the current version |
| `CLOUDFLARE_API_TOKEN` | Cloudflare | organization | opshub, faceless-studio, faceless-turkce-studio, deep-history-studio | VALID | Deploy workflow completed successfully |
| `CONNECTIONS_ENCRYPTION_KEY` | OpsHub | repository | opshub | MISSING | Absent at organization scope; OpsHub holds its own copy |
| `CONVEX_DEPLOY_KEY` | Convex | organization | opshub, faceless-studio, faceless-turkce-studio, deep-history-studio, business-flip- | PRESENT | Deploy Convex backend workflow reported success |
| `DASHBOARD_PASSWORD` | OpsHub | repository | opshub | MISSING | Absent from the organization. The OpsHub repository holds its own copy, which the token cannot read |
| `EBAY_CLIENT_ID` | eBay | not configured | business-flip- | MISSING | Not set. Flip discovery falls back to Apify and the free sources it already ships |
| `EBAY_CLIENT_SECRET` | eBay | not configured | business-flip- | MISSING | Not set; paired with EBAY_CLIENT_ID |
| `GEMINI_API_KEY` | Google AI | organization | opshub, icc-engine, business-flip-, faceless-studio, faceless-turkce-studio, deep-history-studio | VALID | models list returned 200 in all six repositories |
| `GITHUB_TOKEN` | GitHub | not configured | deep-history-studio | NOT REQUIRED | Actions provides it per run; it is not a stored secret |
| `GROQ_API_KEY` | Groq | organization | opshub, icc-engine, business-flip-, faceless-studio, faceless-turkce-studio, deep-history-studio | VALID | GET /openai/v1/models returned 200 in all six repositories after the stale repository duplicates were removed |
| `HUB_CRON_SECRET` | OpsHub | not configured | opshub | MISSING | Absent at organization scope; OpsHub holds its own copy |
| `HUB_FETCH_URL` | OpsHub | repository | business-flip- | PRESENT | Repository secret only; it is a URL, not a credential |
| `HUB_GITHUB_TOKEN` | GitHub | organization | icc-engine, business-flip-, faceless-studio, faceless-turkce-studio, deep-history-studio | PRESENT | Resolves in every project repository; OpsHub dispatches studio and engine runs with it |
| `HUB_URL` | OpsHub | organization | icc-engine, business-flip-, faceless-studio, faceless-turkce-studio, deep-history-studio | VALID | Hub answers {"status":"ok","version":"3.9.3"} on the deployed origin |
| `HUB_WEBHOOK_SECRET` | OpsHub | organization | icc-engine, business-flip-, faceless-studio, faceless-turkce-studio, deep-history-studio | PRESENT | Resolves in every project repository; signed events are accepted by /ingest |
| `META_APP_ID` | Meta | not configured | opshub | NOT REQUIRED | Publishing stays disabled in code |
| `OANDA_PRACTICE_TOKEN` | OANDA | not configured | icc-engine | MISSING | Absent in every repository. ICC falls back to Yahoo and reports DEGRADED when that fallback is rate limited |
| `OPSHUB_GITHUB_TOKEN` | GitHub | organization | opshub, faceless-studio, faceless-turkce-studio, deep-history-studio, business-flip- | PRESENT | Resolves in every repository |
| `OPSHUB_URL` | OpsHub | not configured | deep-history-studio | NOT REQUIRED | Code reads HUB_URL first and falls back to OPSHUB_URL; HUB_URL resolves everywhere |
| `PIXABAY_API` | Pixabay | organization | opshub, faceless-studio, faceless-turkce-studio, deep-history-studio | PRESENT | Resolves in every repository. Studio workflows now map it to the PIXABAY_API_KEY variable the provider code reads |
| `TELEGRAM_ALLOWED_USER_ID` | Telegram | not configured | icc-engine | MISSING | Absent in all six repositories. Inbound group controls stay disabled; a private chat still works |
| `TELEGRAM_BOT_TOKEN` | Telegram | organization | opshub, icc-engine, business-flip-, faceless-studio, faceless-turkce-studio, deep-history-studio | VALID | getMe returned 200 in every repository |
| `TELEGRAM_CHAT_ID` | Telegram | organization | opshub, icc-engine, business-flip-, faceless-studio, faceless-turkce-studio, deep-history-studio | PRESENT | Resolves in every repository; delivery is proven by the studio and engine runs that posted a render or scan summary |
| `TELEGRAM_WEBHOOK_SECRET` | Telegram | organization | opshub, faceless-studio, faceless-turkce-studio, deep-history-studio, business-flip- | PRESENT | Resolves in every repository |
| `TIKTOK_CLIENT_KEY` | TikTok | not configured | opshub | NOT REQUIRED | Publishing stays disabled in code |
| `YOUTUBE_CLIENT_ID` | Google Cloud OAuth | not configured | opshub | NOT REQUIRED | Publishing stays disabled in code; adding the keys does not enable it |

## Owner actions

- `TELEGRAM_ALLOWED_USER_ID`: Add the numeric operator user id to disable nothing and enable group commands
- `OANDA_PRACTICE_TOKEN`: Create a practice API token in the OANDA account and add it to the icc-engine repository secrets
- `DASHBOARD_PASSWORD`: None if the repository copy is the intended value; the deploy injects it into the Worker
- `HUB_CRON_SECRET`: None if the repository copy matches the Convex environment value
- `CONNECTIONS_ENCRYPTION_KEY`: None while no OAuth connection is stored
- `EBAY_CLIENT_ID`: Add EBAY_CLIENT_ID and EBAY_CLIENT_SECRET to business-flip- only if the eBay feed should be used
- `EBAY_CLIENT_SECRET`: Add it to business-flip- together with EBAY_CLIENT_ID if the eBay feed should be used
- `YOUTUBE_CLIENT_ID`: Provide OAuth values only when publishing is approved
- `TIKTOK_CLIENT_KEY`: Provide OAuth values only when publishing is approved
- `META_APP_ID`: Provide OAuth values only when publishing is approved

## Workflow references with no provider

None. Every `secrets.NAME` reference is in the inventory.

## Repository secrets that shadow a shared secret

- `CLOUDFLARE_ACCOUNT_ID` in opshub (organization value is hidden)
- `CLOUDFLARE_API_TOKEN` in opshub (organization value is hidden)
- `CONVEX_DEPLOY_KEY` in opshub (organization value is hidden)
- `GEMINI_API_KEY` in opshub (organization value is hidden)
- `GROQ_API_KEY` in opshub (organization value is hidden)
- `HUB_URL` in opshub (organization value is hidden)
- `HUB_WEBHOOK_SECRET` in opshub (organization value is hidden)
- `OPSHUB_GITHUB_TOKEN` in opshub (organization value is hidden)
- `TELEGRAM_BOT_TOKEN` in opshub (organization value is hidden)
- `TELEGRAM_CHAT_ID` in opshub (organization value is hidden)
- `TELEGRAM_WEBHOOK_SECRET` in opshub (organization value is hidden)
- `HUB_GITHUB_TOKEN` in icc-engine (organization value is hidden)
- `HUB_URL` in icc-engine (organization value is hidden)
- `HUB_WEBHOOK_SECRET` in icc-engine (organization value is hidden)
- `HUB_GITHUB_TOKEN` in business-flip- (organization value is hidden)
- `HUB_URL` in business-flip- (organization value is hidden)
- `HUB_WEBHOOK_SECRET` in business-flip- (organization value is hidden)
- `TELEGRAM_BOT_TOKEN` in business-flip- (organization value is hidden)
- `TELEGRAM_CHAT_ID` in business-flip- (organization value is hidden)
- `CLOUDFLARE_ACCOUNT_ID` in faceless-studio (organization value is hidden)
- `CLOUDFLARE_API_TOKEN` in faceless-studio (organization value is hidden)
- `GEMINI_API_KEY` in faceless-studio (organization value is hidden)
- `HUB_GITHUB_TOKEN` in faceless-studio (organization value is hidden)
- `HUB_URL` in faceless-studio (organization value is hidden)
- `HUB_WEBHOOK_SECRET` in faceless-studio (organization value is hidden)
- `OPSHUB_GITHUB_TOKEN` in faceless-studio (organization value is hidden)
- `CLOUDFLARE_ACCOUNT_ID` in faceless-turkce-studio (organization value is hidden)
- `CLOUDFLARE_API_TOKEN` in faceless-turkce-studio (organization value is hidden)
- `GEMINI_API_KEY` in faceless-turkce-studio (organization value is hidden)
- `HUB_GITHUB_TOKEN` in faceless-turkce-studio (organization value is hidden)
- `HUB_URL` in faceless-turkce-studio (organization value is hidden)
- `HUB_WEBHOOK_SECRET` in faceless-turkce-studio (organization value is hidden)
- `OPSHUB_GITHUB_TOKEN` in faceless-turkce-studio (organization value is hidden)
- `CLOUDFLARE_ACCOUNT_ID` in deep-history-studio (organization value is hidden)
- `CLOUDFLARE_API_TOKEN` in deep-history-studio (organization value is hidden)
- `GEMINI_API_KEY` in deep-history-studio (organization value is hidden)
- `HUB_GITHUB_TOKEN` in deep-history-studio (organization value is hidden)
- `HUB_URL` in deep-history-studio (organization value is hidden)
- `HUB_WEBHOOK_SECRET` in deep-history-studio (organization value is hidden)
- `OPSHUB_GITHUB_TOKEN` in deep-history-studio (organization value is hidden)

## Reference count

The workflows in scope reference 27 distinct secret names.


# Central credential registry

Generated from `opshub/config/credentials.json` on 2026-12-31.
This file stores names, scope and measured status only. It never stores a value.

Status values: VALID (the provider answered a real request), INVALID (present but rejected or unsafe for its intended use), PRESENT (the name resolves but no provider call was made), MISSING (nothing provides it), NOT REQUIRED (deliberately absent), INACCESSIBLE (cannot be read with the current token).

## Summary

| Status | Count |
| --- | --- |
| INVALID | 2 |
| MISSING | 9 |
| NOT REQUIRED | 6 |
| PRESENT | 14 |
| VALID | 6 |

## Credentials

| Name | Provider | Scope | Consumers | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| `AISSTREAM_API_KEY` | AISStream | not configured | opshub | MISSING | God's Eye View reports the vessels layer as not_configured; no vessel marker is drawn |
| `APIFY_TOKEN` | Apify | repository | flip-broker | PRESENT | Repository secret only; discovery reports searched:true when an operator triggers it |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare | organization | opshub, trendscope-studio, turkish-true-crime-studio, deep-history-studio | VALID | Deploy workflow completed and the Worker serves the current version |
| `CLOUDFLARE_API_TOKEN` | Cloudflare | organization | opshub, trendscope-studio, turkish-true-crime-studio, deep-history-studio | VALID | Deploy workflow completed successfully |
| `CONNECTIONS_ENCRYPTION_KEY` | OpsHub | repository | opshub | PRESENT | Present as an OpsHub repository secret (GitHub API); required for encrypted OAuth connections. |
| `CONVEX_DEPLOY_KEY` | Convex | organization | opshub | INVALID | Present at organization scope, but the hardened deploy workflow classifies it as malformed (run 53004700760); an earlier read-only Convex env query failed as invalid/expired (run 52994071064). No secrets or deployments were changed. |
| `CONVEX_DEPLOY_KEY_1` | Convex | organization | opshub | INVALID | Present and readable by opshub workflows; classified as a preview deploy key (runs 53004135386 and 53004444950). Convex would create a preview deployment, not update production. Read-only project production lookup was unavailable with a preview key. |
| `CONVEX_SITE_URL` | Convex | not configured | opshub, trendscope-studio, turkish-true-crime-studio | MISSING | No organization or repository secret with this canonical name exists. Studio workflows reference it with a fallback to CONVEX_SITE_URL_1. |
| `CONVEX_SITE_URL_1` | Convex | organization | opshub, trendscope-studio, turkish-true-crime-studio | PRESENT | Present; matches CONVEX_URL_1 deployment name and unauthenticated POST /ai-usage/reserve returned HTTP 401 (run 53004444950), confirming a live HTTP Actions route. |
| `CONVEX_URL` | Convex | not configured | opshub | MISSING | No organization or repository secret with this canonical name exists. CONVEX_URL_1 is present as a temporary rotated name. |
| `CONVEX_URL_1` | Convex | organization | opshub | PRESENT | Present; shares the same deployment name as CONVEX_SITE_URL_1 (run 53004444950). Not independently tied to the previous deployment name because CONVEX_DEPLOY_KEY is invalid and the preview key cannot resolve production. |
| `DASHBOARD_PASSWORD` | OpsHub | repository | opshub | PRESENT | Present as an OpsHub repository secret (GitHub API); the Worker deployment consumes it. |
| `EBAY_CLIENT_ID` | eBay | not configured | flip-broker | MISSING | Not set. Flip discovery falls back to Apify and the free sources it already ships |
| `EBAY_CLIENT_SECRET` | eBay | not configured | flip-broker | MISSING | Not set; paired with EBAY_CLIENT_ID |
| `FIRMS_MAP_KEY` | NASA FIRMS | not configured | opshub | MISSING | God's Eye View reports the fires layer as not_configured; no fire marker is drawn |
| `GEMINI_API_KEY` | Google AI | organization | opshub, icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | VALID | models list returned 200 in all six repositories |
| `GEMINI_API_KEY_BACKUP` | Google AI | repository | trendscope-studio, turkish-true-crime-studio, deep-history-studio, icc-engine, flip-broker | PRESENT | Repository-level secret exists in all five project repositories (GitHub API); no provider probe was made. |
| `GITHUB_TOKEN` | GitHub | not configured | deep-history-studio | NOT REQUIRED | Actions provides it per run; it is not a stored secret |
| `GROQ_API_KEY` | Groq | organization | opshub, icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | VALID | GET /openai/v1/models returned 200 in all six repositories after the stale repository duplicates were removed |
| `GROQ_API_KEY_BACKUP` | Groq | not configured | deep-history-studio | NOT REQUIRED | Referenced by deep-history-studio phase3-production.yml but no organization or repository secret provides it; resolves empty and is optional because GROQ_API_KEY is VALID. |
| `HUB_CRON_SECRET` | OpsHub | repository | opshub | PRESENT | Present as an OpsHub repository secret (GitHub API); deploy workflow synchronizes it into the Convex environment when the deploy key is valid. |
| `HUB_FETCH_URL` | OpsHub | repository | flip-broker | PRESENT | Repository secret only; it is a URL, not a credential |
| `HUB_GITHUB_TOKEN` | GitHub | organization | icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | PRESENT | Resolves in every project repository; OpsHub dispatches studio and engine runs with it |
| `HUB_URL` | OpsHub | organization | opshub, icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | VALID | Worker /health returned 200 with operator auth on the deployed origin (version 3.9.3). Worker origin is not the Convex HTTP Actions origin; quota clients now use CONVEX_SITE_URL first. |
| `HUB_WEBHOOK_SECRET` | OpsHub | organization | icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | PRESENT | Resolves in every project repository; signed events are accepted by /ingest |
| `META_APP_ID` | Meta | not configured | opshub | NOT REQUIRED | Publishing stays disabled in code |
| `OANDA_PRACTICE_TOKEN` | OANDA | not configured | icc-engine | MISSING | Absent in every repository. ICC falls back to Yahoo and reports DEGRADED when that fallback is rate limited |
| `OPSHUB_GITHUB_TOKEN` | GitHub | organization | opshub, trendscope-studio, turkish-true-crime-studio, deep-history-studio, flip-broker | PRESENT | Present at organization scope and accessible to all seven repositories; opshub also has a repository-level secret with the same name that shadows it. |
| `OPSHUB_URL` | OpsHub | not configured | deep-history-studio | NOT REQUIRED | Code reads HUB_URL first and falls back to OPSHUB_URL; HUB_URL resolves everywhere |
| `PIXABAY_API` | Pixabay | organization | opshub, trendscope-studio, turkish-true-crime-studio, deep-history-studio | PRESENT | Resolves in every repository. Studio workflows now map it to the PIXABAY_API_KEY variable the provider code reads |
| `TELEGRAM_ALLOWED_USER_ID` | Telegram | not configured | icc-engine | MISSING | Absent in all six repositories. Inbound group controls stay disabled; a private chat still works |
| `TELEGRAM_BOT_TOKEN` | Telegram | organization | opshub, icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | VALID | getMe returned 200 in every repository |
| `TELEGRAM_CHAT_ID` | Telegram | organization | opshub, icc-engine, flip-broker, trendscope-studio, turkish-true-crime-studio, deep-history-studio | PRESENT | Resolves in every repository; delivery is proven by the studio and engine runs that posted a render or scan summary |
| `TELEGRAM_WEBHOOK_SECRET` | Telegram | organization | opshub, trendscope-studio, turkish-true-crime-studio, deep-history-studio, flip-broker | PRESENT | Present at organization scope and accessible to all seven repositories; opshub also has a repository-level secret with the same name that shadows it. |
| `TIKTOK_CLIENT_KEY` | TikTok | not configured | opshub | NOT REQUIRED | Publishing stays disabled in code |
| `TWELVEDATA_API_KEY` | Twelve Data | organization | icc-engine | MISSING | Absent in icc-engine repository secrets; provider is skipped and the engine reports the degraded state |
| `YOUTUBE_CLIENT_ID` | Google Cloud OAuth | not configured | opshub | NOT REQUIRED | Publishing stays disabled in code; adding the keys does not enable it |

## Owner actions

- `TELEGRAM_WEBHOOK_SECRET`: Repository-level secret in opshub shadows the organization secret; confirm the intended shared value and remove the duplicate repository secret.
- `TELEGRAM_ALLOWED_USER_ID`: Add the numeric operator user id to disable nothing and enable group commands
- `OPSHUB_GITHUB_TOKEN`: Repository-level secret in opshub shadows the organization secret; confirm the intended shared token and remove the duplicate repository secret.
- `CONVEX_DEPLOY_KEY`: Create a Production deployment key (or project deploy key) for the existing production deployment in the Convex dashboard and replace the CONVEX_DEPLOY_KEY organization secret.
- `OANDA_PRACTICE_TOKEN`: Create a practice API token in the OANDA account and add it to the icc-engine repository secrets
- `HUB_CRON_SECRET`: Verify the OpsHub repository value matches the Convex HUB_CRON_SECRET value before the next Convex deployment.
- `EBAY_CLIENT_ID`: Add EBAY_CLIENT_ID and EBAY_CLIENT_SECRET to flip-broker only if the eBay feed should be used
- `EBAY_CLIENT_SECRET`: Add it to flip-broker together with EBAY_CLIENT_ID if the eBay feed should be used
- `YOUTUBE_CLIENT_ID`: Provide OAuth values only when publishing is approved
- `TIKTOK_CLIENT_KEY`: Provide OAuth values only when publishing is approved
- `META_APP_ID`: Provide OAuth values only when publishing is approved
- `TWELVEDATA_API_KEY`: Create a free Twelve Data key (800 requests/day) and save it as the organization secret TWELVEDATA_API_KEY
- `FIRMS_MAP_KEY`: Request a free FIRMS MAP_KEY and set it as a Cloudflare Worker variable (not only a GitHub secret)
- `AISSTREAM_API_KEY`: Create an AISStream API key and set it as a Cloudflare Worker variable; the WebSocket feed still needs a runtime that keeps a socket open
- `CONVEX_URL`: After validation, copy the validated CONVEX_URL_1 value into a canonical CONVEX_URL organization secret.
- `CONVEX_SITE_URL`: After validation, copy the validated CONVEX_SITE_URL_1 value into a canonical CONVEX_SITE_URL organization secret.
- `CONVEX_URL_1`: Copy to the canonical CONVEX_URL organization secret, then retire this temporary name after migration.
- `CONVEX_SITE_URL_1`: Copy to the canonical CONVEX_SITE_URL organization secret, then retire this temporary name after migration.
- `CONVEX_DEPLOY_KEY_1`: Replace with a Production deployment key for the existing deployment. Remove this preview key after the canonical key is verified.
- `GROQ_API_KEY_BACKUP`: Remove the optional GROQ_API_KEY_BACKUP mapping from deep-history-studio or add a repository secret if backup failover is required.

## Workflow references with no provider

None. Every `secrets.NAME` reference is in the inventory.

## Repository secrets that shadow a shared secret

- `OPSHUB_GITHUB_TOKEN` in opshub (organization value is hidden)
- `TELEGRAM_WEBHOOK_SECRET` in opshub (organization value is hidden)

## Reference count

The workflows in scope reference 13 distinct secret names.


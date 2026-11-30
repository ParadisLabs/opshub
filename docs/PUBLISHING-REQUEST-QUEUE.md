# OpsHub publish request queue

Status: request capture only. This feature does not upload, publish, dispatch a GitHub workflow or contact an external platform.

## Dashboard flow

1. A studio job completes and sends QA to OpsHub.
2. An operator reviews the result and approves it through the existing dashboard approval route.
3. For an approved, non-synthetic, explicitly publishable job with a GitHub Actions run link, the dashboard shows **Queue publish request**.
4. The operator selects a platform, channel profile key and permitted visibility.
5. OpsHub records an idempotent row in D1 `platform_posts` with status `needs_user_action`.
6. The request appears in the Publishing Desk and in the OpsHub job ledger.

## API contract

`POST /dashboard/publish-request` requires dashboard authentication and a JSON body:

- `job_id`: approved production job ID
- `platform`: `youtube` or `tiktok`
- `channel_key`: operator-defined profile alias, 2–64 lowercase letters/digits/dot/underscore/hyphen
- `visibility`: YouTube `private` or `unlisted`; TikTok `inbox` only

The route rejects:
- jobs that are not approved or lack `approved_at`
- synthetic, blocked, non-publishable or failed QA
- jobs without a validated GitHub Actions run URL
- YouTube public visibility
- TikTok Direct Post/public visibility
- all requests while the global emergency stop is active

## Idempotency and state

The D1 `platform_posts` table is unique on `idempotency_key = episode_id + platform + channel_key`. Repeated requests return the existing row instead of creating duplicates.

New requests start as `needs_user_action` with `attempt_count=0` and an explicit note that no upload was attempted. The table reserves fields for a future publisher: external post ID, permalink, attempt count, error code and published timestamp.

## What remains disabled

- The direct-upload button remains disabled.
- `publishing.enabled` and `publishing.ready` remain false.
- No GitHub repository_dispatch is sent by this route.
- No OAuth flow or platform API call occurs.
- No access/refresh tokens are stored in D1.
- Public YouTube publishing and TikTok Direct Post remain disabled.

## Next implementation gate

A separate publisher PR must add tested platform clients, OAuth refresh handling, artifact retrieval, per-channel authorization and signed result reporting. It must remain behind per-studio feature flags and human approval. YouTube should begin private/unlisted; TikTok should begin upload-to-inbox until the app is audited and eligible for Direct Post. No platform secrets should be added until that implementation and its tests are reviewed.

# Social Account Centre

Per-studio YouTube and TikTok account onboarding, identity verification, encrypted
token storage, real analytics and account-specific publishing resolution.

Status: **IMPLEMENTED** and covered by 22 tests (`npm test` → 217/217).
**NOT DEPLOYED** (no Cloudflare credentials in the build environment), so no
owner-authenticated round-trip has run yet.

## What the flow actually does

1. **Add slot** — `POST /social/accounts/add` stores the channel URL / `@handle`
   you typed as `status = awaiting_authorization`. It is *not* a connection: no
   account id, no name, no metrics, and the dashboard says so explicitly.
2. **Authorize** — `POST /social/authorize` mints a signed, 10-minute,
   single-use state row in D1 and returns the platform's own authorization URL.
   The dashboard opens it in a new tab.
3. **Owner signs in on the platform** — OpsHub never receives a password, MFA
   code or cookie.
4. **Callback** — `GET /social/callback` validates the HMAC signature, expiry and
   unused state, exchanges the code for tokens, calls the platform API to read
   the account identity, encrypts the tokens (AES-GCM, `SOCIAL_TOKEN_KEY`), and
   fills the pending slot with the verified identity.
5. **Metrics** — `POST /social/sync` refreshes with the stored token, refreshing
   it first when expired. Every metric carries its source and capture time.
   Metrics the granted scopes do not expose render as
   "Unavailable through current permissions/API", never as `0`.
6. **Publishing** — `GET /social/publishing-target?studio=&platform=` resolves
   that studio's own connected account and refuses with `no_connected_account`
   or `upload_scope_missing`. It never falls back to another studio's account.

## Studio slots

| Studio id | Label |
| --- | --- |
| `faceless-en` | Faceless Studio (English) |
| `faceless-tr` | Faceless Türkçe Studio |
| `deep-history` | Deep History Studio |

Slots are not fixed channels: multiple accounts per studio/platform are allowed,
with one marked primary.

## Environment

| Name | Purpose |
| --- | --- |
| `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` | Google OAuth client |
| `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` | TikTok app credentials |
| `SOCIAL_TOKEN_KEY` | ≥32 chars; AES-GCM key material for stored tokens. Without it connections are refused rather than stored in plaintext |
| `HUB_URL` | Used to build the OAuth callback (`https://<hub>/social/callback`) |
| `SOCIAL_OAUTH_REDIRECT` | Optional explicit callback override |

`SOCIAL_TOKEN_KEY` is separate from `HUB_WEBHOOK_SECRET` on purpose: rotating the
operator secret must not invalidate stored grants, and vice versa.

## Google setup (YouTube)

1. Google Cloud Console → create/select a project → enable **YouTube Data API v3**
   and **YouTube Analytics API**.
2. OAuth consent screen: External, add the owner's Google account as a **test
   user** while the app is unverified.
3. Credentials → OAuth client ID → Web application. Authorized redirect URI:
   `https://<hub>/social/callback` (must match exactly).
4. Scopes used: `youtube.readonly`, `yt-analytics.readonly`, `youtube.upload`.
   `youtube.upload` is a sensitive scope: Google verification is required before
   non-test users can grant it.
5. YouTube Data API quota is 10,000 units/day per project (free). A channel read
   is 1 unit; a `search.list` call for recent uploads is 100 units. Sync is
   on-demand, not on a timer, so a handful of accounts stays far inside quota.

## TikTok setup

1. developers.tiktok.com → create an app → add **Login Kit** and **Display API**.
2. Redirect URI: `https://<hub>/social/callback`.
3. Scopes requested: `user.info.basic`, `user.info.stats`, `video.list`,
   `video.upload`.
4. `video.upload` / `video.publish` require TikTok app review. Until review
   passes, connections can read profile stats and the app must say so; posting is
   refused by the scope check rather than attempted.

Sandbox/test-user limitations of either provider show up as a visible error on
the account card, not as a fake "connected" state.

## Data model

- `social_accounts` — studio, platform, identity, status, scopes, expiry, sync time, primary flag.
- `social_tokens` — one AES-GCM payload per account; never selected by any read route.
- `social_oauth_states` — state hash, target studio/platform, used-at (replay guard).
- `social_metric_snapshots` — append-only metric history with source.
- `social_videos` — recent videos with per-video metrics.

## Security properties (tested)

- Every operator route requires the secret and refuses cross-site writes.
- The callback is state-protected: tampered, expired, unknown and replayed states
  are all rejected (`test/social.test.mjs`).
- Access tokens, refresh tokens and ciphertext never appear in API responses.
- Tokens cannot be stored without `SOCIAL_TOKEN_KEY`.
- Disconnect revokes at the provider where supported, deletes the token row and
  clears the account id; metrics history is preserved unless the slot is deleted.

## Not done yet

- Actual video upload calls (YouTube resumable upload / TikTok content posting).
  `resolvePublishingTarget` is implemented and tested, but no upload has been
  executed because that needs an owner-authorized account and, for TikTok,
  app review. Marked DEFERRED rather than shipped untested.
- Scheduled analytics sync: sync is on-demand today; a cron entry can call
  `/social/sync` per account once credentials exist.

## How this is exposed in the dashboard

The Social Account Centre is a first-class tab in the production dashboard
(`/dashboard` → **Social Accounts**), added on the same lineage that production
runs. It is not a separate app, a mockup or a preview page.

Authorisation model: the social routes use the dashboard's existing HTTP Basic
operator gate (`DASHBOARD_PASSWORD`), not a pasted `x-ops-secret`. The browser
gets the credential from the same sign-in prompt as every other control, so no
secret is typed into a page field. `GET /social/callback` is the only
unauthenticated route: it is the URL the provider redirects the owner's browser
to, and it is protected by a signed, single-use OAuth state row in D1.

Every studio has its own workspace tab (Faceless Studio, Faceless Türkçe, Deep
History) showing its persisted lifecycle intent, its own assigned accounts and
its own production jobs. Start/pause/resume/stop record operator intent for that
project only; Run now dispatches that studio's GitHub workflow. No control
uploads, buys or trades.

### Verify it yourself

```
cd opshub
npm test
npx wrangler@4 dev --config .wrangler.dev.jsonc --ip 0.0.0.0 --port 8787
DASHBOARD_PASS=<password> node scripts/verify-dashboard.mjs
```

`scripts/verify-dashboard.mjs` drives a real Chromium at desktop, tablet and
mobile widths, clicks every navigation tab, asserts each panel renders text, and
fails on any page error. It writes screenshots to `artifacts/dashboard/`.

# OpsHub dashboard access and troubleshooting

Production Worker: https://opshub.landryparadis012.workers.dev/

## Open the dashboard

Use **https://opshub.landryparadis012.workers.dev/dashboard**.

The root path `/` is intentionally a machine-readable health endpoint and returns JSON; it is not the operator interface. The browser dashboard is served at `/dashboard`.

The dashboard uses HTTP Basic Authentication:
- Username: `operator`
- Password: the repository's `DASHBOARD_PASSWORD` secret (the secret value is never displayed by the dashboard or documented here).

The dashboard and its JSON snapshot/API routes require the same authentication. Do not put the password in a URL, query string, source file, screenshot, issue, or chat message.

The **Connections → API & service connections** cards are scoped to credentials consumed by the OpsHub Worker or its optional publisher integrations. `GEMINI_API_KEY`, `GROQ_API_KEY` and `PIXABAY_API` are consumed by the Worker's AI and media gateways and are therefore part of its runtime secret set. Studio-only keys and Cloudflare deployment credentials remain in the relevant repository's GitHub Actions secrets; Cloudflare credentials are still used by the OpsHub deployment workflow itself.

## Expected responses

| Request | Expected result |
|---|---|
| `GET /` | JSON health response (`status: ok`) |
| `GET /dashboard` without credentials | `401` with a browser Basic Auth challenge |
| `GET /dashboard` with valid credentials | HTML command centre |
| `GET /dashboard/data` with valid credentials | JSON operational snapshot |
| Missing Worker password configuration | `503` with a dashboard-authentication configuration error |

## Troubleshooting

1. If the root URL displays JSON, open the `/dashboard` path instead.
2. If the browser repeatedly asks for credentials or returns `401`, use username `operator` and the current `DASHBOARD_PASSWORD`. If it has changed, clear the saved Basic Auth credentials for this site and sign in again.
3. A `503` indicates the Worker password secret is missing or not available to the deployment. Check the deployment workflow and secret availability; never print the secret in logs.
4. If the dashboard loads but telemetry fails, use **Refresh** and read the in-page error banner. The UI retains the last successful snapshot on refresh failure; a stale snapshot is not proof of current health.
5. The engine cards are based on recent GitHub workflow signals. They are not direct health checks of the external studio, broker, wallet, or publishing provider.
6. The **Sync saved deals** and **Run synthetic video test** controls are explicit operator actions. Loading the page must remain read-only.

## Safety boundaries

- Global emergency stop remains authoritative for new dispatches.
- Publishing desk records approval-gated requests only; it does not upload or publicly publish.
- ICC remains paper/shadow only. No live orders or broker credentials are enabled by this dashboard.
- Business Flip is a research/deal-tracking workflow; no purchase is initiated.
- Rwanda crypto-access remains simulation-only; no real-money or on-chain transaction is initiated.

## Local verification

From the `opshub/` directory, run:

```sh
npm ci
npm test
```

The dashboard route tests cover authenticated HTML delivery, fail-closed authentication, snapshot sections, bounded workflow telemetry concurrency, and the approval-gated no-upload publishing request queue.

# OpsHub Browser Runner

A real Chromium browser execution service for OpsHub.

OpsHub runs on Cloudflare Workers. **Workers cannot run Playwright/Chromium**, so
browser work is delegated to this small Node service. OpsHub's
`worker/browser.mjs` is the client; this is the executor.

Nothing here needs a paid API. It runs on a container host, a spare machine, or
the owner's computer.

## What it actually does

| Capability | Endpoint / action |
| --- | --- |
| Launch / close isolated sessions | `POST /sessions`, `DELETE /sessions/:id` |
| Navigate | task `navigate` |
| Click / type / press / scroll | tasks `click`, `type`, `press`, `scroll` |
| Page inspection | tasks `text`, `html`, `exists`, `value` |
| Screenshots | task `screenshot`, `POST /sessions/:id/screenshot` |
| File upload | task `upload` (`filename` + `contentBase64`) |
| File download | task `download` (`url` or `selector`) |
| Auth status from live browser | `POST /sessions/:id/verify`, task `verify` |
| Cancel / inspect tasks | `POST /tasks/:id/cancel`, `GET /tasks/:id` |

Every route requires `Authorization: Bearer $RUNNER_TOKEN`.

## Security model

- The runner **never** receives or stores passwords, MFA codes or recovery
  codes. The owner signs in on the real website; the runner stores only browser
  state (cookies/localStorage) under `RUNNER_STATE_DIR` and reports what the
  page actually shows.
- `verify` reads the live DOM: a visible password field or signed-out copy means
  "not authenticated". OpsHub refuses to record authentication without this
  evidence — a caller-supplied flag is ignored.
- Non-`http(s)` URLs are refused. Private/loopback targets are refused unless
  `RUNNER_ALLOW_LOCAL=1` (only the acceptance test sets this).
- Revoking a session closes the context and wipes its stored state. Revoked or
  expired sessions cannot run tasks.
- No CAPTCHA, MFA, rate-limit or access-control bypass is implemented, by design.

## Run

```bash
export RUNNER_TOKEN="$(openssl rand -hex 32)"   # shared with OpsHub
export RUNNER_ALLOW_LOCAL=0
node runner/server.mjs                          # listens on 0.0.0.0:8788
```

Environment:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8788` | listen port |
| `RUNNER_TOKEN` | *(required)* | bearer token; the service refuses to start without it |
| `RUNNER_STATE_DIR` | `./.runner-state` | session state + upload temp files |
| `RUNNER_MAX_SESSIONS` | `3` | concurrent session cap (memory safety) |
| `RUNNER_TASK_TIMEOUT_MS` | `60000` | per-task timeout |
| `RUNNER_SESSION_TTL_MS` | `86400000` | idle session expiry |
| `RUNNER_ALLOW_LOCAL` | `0` | allow loopback/private targets (tests only) |

### Docker

```bash
docker build -t opshub-browser-runner ./runner
docker run -d --name browser-runner \
  -e RUNNER_TOKEN="$(openssl rand -hex 32)" \
  -v brunner-data:/data -p 8788:8788 opshub-browser-runner
```

### Locked-down machine (no root)

`./runner/setup-local.sh` extracts the staged Debian packages in `../.debs` into
`../.libs/extracted`, then runs the acceptance suite. `server.mjs` calls
`lib-path.mjs` at startup, which adds the extracted library directories to
`LD_LIBRARY_PATH` and writes a minimal `fonts.conf` for the extracted fonts.
Both are inherited by the Chromium child process, so no manual `export` is
needed. Without that fontconfig file Chromium's renderer traps (SIGTRAP) as soon
as a page contains a text input — the failure the acceptance test now catches.

## Wire OpsHub to it

Set on the Worker (both required):

```
BROWSER_RUNNER_URL=https://runner.example.com   # no trailing slash
BROWSER_RUNNER_TOKEN=<same token>
```

If either is missing, every browser route fails loudly with
`runner_unconfigured` — OpsHub never fakes a browser result.

## Acceptance evidence

```bash
node runner/acceptance.mjs     # 12 checks: real Chromium, click/type/scroll,
                               # screenshot, upload, download, auth probe, revoke
node runner/adapter.e2e.mjs    # 11 checks: OpsHub adapter -> runner -> Chromium,
                               # screenshot stored in the FILES(R2) binding,
                               # task + job rows in D1, revoked session refused
```

Artifacts land in `opshub/.runner-artifacts/` (screenshot + downloaded file).

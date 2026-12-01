# ParadisLabs — Integration Contracts

The ecosystem talks over exactly three wires. Each is pinned by tests on both
sides, so drift fails a suite instead of failing in production.

| Wire | Direction | Endpoint | Auth | Pinned by |
|---|---|---|---|---|
| Job status | studio → hub | `POST /jobs/:id/status` | HMAC-SHA256 | `deep-history-studio/tests`, `faceless-studio/tests`, `opshub/test/contract.test.mjs` |
| Content event | studio/engine → hub | `POST /ingest` | HMAC-SHA256 | same, plus `opshub/test/hub.test.mjs` |
| Dispatch | hub → studio | GitHub `repository_dispatch` | GitHub token | `opshub/test/jobs.test.mjs` |

---

## 1. Signing

```
header  x-hub-signature-256: sha256=<hex hmac_sha256(HUB_WEBHOOK_SECRET, raw_body)>
```

- The signature is over the **raw bytes** of the body, before parsing.
- Comparison is constant-time (`verifySignature`).
- Signed GETs (job detail) sign the canonical string `GET\n<path>\n<sha256(empty)>`.
- A missing secret is a 503, never an unsigned accept.

## 2. Job status contract (`schema_version` `"1.0"`)

Sent by `job_report.py` in each studio:

```json
{
  "schema_version": "1.0",
  "job_id": "job-abc",
  "studio": "trendscope",
  "status": "quality_review",
  "stage": "qa",
  "progress": 90,
  "detail": "render complete",
  "output": "episodes/ep3",
  "qa": { "verdict": "pass", "blocking_failures": [], "synthetic": false, "publishable": true },
  "reported_at": 1780000000
}
```

Rules the hub enforces (each has a test):

- `status` ∈ `dispatched | accepted | running | quality_review | awaiting_approval | approved | blocked | failed | cancelled | complete`.
- `stage` ∈ `research | verification | writing | preproduction | assets | rendering | qa | approval | publishing | done`.
- Unknown job → `404`. Unknown status or stage → `400`.
- `cancelled` is final: any later status is `409`.
- Creating the same `job_id` twice returns `{status:"duplicate"}`, not a second job.
- A repeated identical status update appends **one** ledger row (idempotent).
- `detail` is truncated to 1000 chars and `output` to 500 by the sender.
- Approval requires `qa.verdict === "pass"`, no blocking failures, and
  `synthetic !== true` / `publishable !== false`. An empty QA cannot pass.
- Approval never enables publishing. `publishing.enabled` is always `false`.

## 3. Content event contract (`schema_version` `1`)

Sent by `hub.py` in each studio and by ICC:

```json
{
  "schema_version": 1,
  "type": "content.episode_ready",
  "source": "studio",
  "series_id": "life-at-every-level",
  "channel_name": "faceless-studio",
  "occurred_at": 1780000000,
  "episode_number": 3,
  "event_id": "studio-life-at-every-level-episode_ready-ep3",
  "title": "Episode 3"
}
```

- `event_id` is **deterministic** (`studio-<series>-<event>-ep<n>`) so a re-run
  or a retried workflow cannot duplicate history. The hub stores by
  `event_id` primary key with `INSERT OR IGNORE` and reports `stored:false` on
  replay.
- Event types in use: `content.episode_ready`, `content.series_state`,
  `content.series_finished`, `trade.opened`, `trade.closed`, `flip.deal_found`,
  `flip.status_changed`, `flip.deal_closed`.
- A failed `/ingest` falls back to the legacy unsigned `/emit` for older hubs;
  if both fail the studio logs and continues (`emit` returns `False`). Reporting
  must never abort a render.

## 4. Dispatch contract (hub → studio)

```json
{
  "schema_version": "1.0",
  "event": "opshub.produce",
  "job_id": "trendscope-1780000000-ab12cd",
  "studio": "trendscope",
  "topic": "",
  "language": "en",
  "format": "short",
  "requested_by": "telegram",
  "production_mode": "test",
  "approval_required": true
}
```

- `event` is one of `opshub.produce` (studios), `icc.run`, `opshub.flip`.
- Engine payloads additionally carry `shadow: true, paper_only: true` (ICC) or
  `discovery_only: true` (Flip). `production_mode` defaults to `test`.
- Dispatch is refused when the emergency stop is on, when
  `OPSHUB_GITHUB_TOKEN` is absent, or when the stop state cannot be read.
- A `200` from GitHub means *accepted for dispatch*, not *produced*. The hub
  records `status: "dispatched"` and waits for the studio.

## 5. Studio registry

| `studio` | Repo | Event | Language |
|---|---|---|---|
| `trendscope` | `faceless-studio` | `opshub.produce` | en |
| `true-crime` | `faceless-turkce-studio` | `opshub.produce` | tr |
| `deep-history` | `deep-history-studio` | `opshub.produce` | en/tr |
| `icc` | `icc-engine` | `icc.run` | — |
| `flip` | `business-flip-` | `opshub.flip` | — |
| `benji` | *(none)* | *(none)* | — (reported as unavailable, never faked) |

Aliases accepted by the hub: `english/trend/faceless` → `trendscope`,
`turkce/turkish/truecrime` → `true-crime`, `history/deep_history` → `deep-history`,
`business/dealbridge` → `flip`.

## 6. What a passing contract test proves — and what it does not

Proven locally (offline, mocked transport):

- the exact payloads the studios build are accepted by the real Worker;
- replays do not duplicate jobs, ledger rows or events;
- forged or unsigned writes are rejected with no trace;
- contract drift (unknown stage/status) is rejected;
- a cancelled job cannot be resurrected by the studio.

**Not** proven: end-to-end delivery through GitHub to a running studio, and
delivery against a deployed Worker. Both need credentials this workspace does
not have.

## 7. Operator API (dashboard ↔ hub)

The dashboard is not a fourth wire. It calls the same Worker, the same D1 and
the same dispatch choke point as Telegram, so the two interfaces cannot
disagree about a job.

| Endpoint | Method | Auth | Contract |
|---|---|---|---|
| `/dashboard/snapshot` | GET | none (sanitized) | read-only; no trade events, no QA detail |
| `/dashboard/control` | GET | `x-ops-secret` + same-origin | full job rows with parsed QA, probe cache, trade/flip events |
| `/dashboard/action` | POST | `x-ops-secret` + same-origin + 30/min (isolate **and** shared D1 bucket) | `dispatch`, `cancel`, `retry`, `approve`, `reject`, `estop` |
| `/dashboard/test-connection` | POST | `x-ops-secret` + same-origin + 6/min (isolate + D1 bucket) | one read-only probe, cached under `kv` key `conn_probe:<id>` |
| `/dashboard/artifacts` | GET | `x-ops-secret` + same-origin | lists `jobs/<id>/`, returns 15-minute signed links |
| `/dashboard/artifact` | GET | HMAC over `GET\nkey\nexp` | streams one object; `jobs/` prefix only |

Rules the action endpoint keeps, matching the signed contract:

- approval requires status `quality_review` / `awaiting_approval` **and** QA
  `verdict: "pass"`, no blocking failures, not synthetic, not `publishable:
  false`;
- approval never enables publishing (`publishing_enabled: false` in the reply);
- `cancelled` is final — retry and approve refuse it;
- dispatch refuses while the emergency stop is on, when no GitHub token is
  configured, and when the target is explicitly unavailable;
- a successful GitHub call is reported as `dispatched`, never as a production;
  a failed call returns 502 with `status: "dispatch_failed"`.

The dashboard's action responses are covered by `opshub/test/control.test.mjs`,
which runs the real Hono app over in-memory D1 with the network blocked.

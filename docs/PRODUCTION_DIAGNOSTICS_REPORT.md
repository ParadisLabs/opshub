# ParadisLabs Production Diagnostics — Phase 2 Report

Date: 2026-12-29
Last verified: OpsHub `00c4d62` deployed by run #499 (success).

## 1. Sync and deployment baseline

- OpsHub main now at `00c4d62` (previous Phase 1 report at `fd2d2d9`).
- Deploy run #498 (`fd2d2d9`) and Deploy run #499 (`00c4d62`) both concluded
  `success`; OpsHub worker checks run #445 succeeded. Run #497 was superseded
  by the later queued and successful deploys.
- Engine checkouts updated to latest main:
  icc-engine `18c583d`, flip-broker `40f07ad`, trendscope-studio `9a2f9e9` (then
  packaging change), turkish-true-crime-studio `b904b41` (then packaging change),
  deep-history-studio `3c54f96`.
- `ParadisLabs/rwanda-crypto-access-platform` exists and is private. The connected
  GitHub token can read it (95 files, TypeScript, simulation-only prototype).

## 2. Completion register

| Item | Status | Evidence |
| --- | --- | --- |
| OpsHub `/acks` bridge | SUCCESSFUL | PR #127, Deploy #493 cert step passed; 521 unit tests pass; live unsigned `/acks` returns 401. |
| OpsHub `GET /user` 404 regression | SUCCESSFUL | Root cause: no route handler for `/user`. Fixed in `00c4d62`. Live `/user` returns 200 HTML. Deploy #499 succeeded. |
| Live owner access | SUCCESSFUL | Owner `/dashboard`, `/dashboard/users`, `/dashboard/icc/notices`, `/dashboard/deals`, `/user` all return 200. |
| Live secondary-user access | SUCCESSFUL (route matrix) | Test user `liveqa` (icc read-only): `/dashboard` 403, `/user/engine/icc` 200, `/dashboard/signals` 200, `/dashboard/icc/instruments` 200, `/dashboard/icc/notices` GET 200 / POST 201, `/dashboard/users` 403, `/dashboard/connections` 403, `/dashboard/deals` 403, `/dashboard/icc/paper-trades` 403 (separate `trades` permission). Owner sees the created notice. |
| Deep History real render | SUCCESSFUL | OpsHub job `deep-history-1798533621-mrnlmz`; run 52483680676 success. Downloaded artifact: 1080×1920 H.264 + AAC, 282.1 s, 30 beats, edge-tts narration, burned captions, valid SRT, thumbnail PNG, receipt with passed validation. Publishing disabled. |
| TrendScope live production | SUCCESSFUL | Run #108 failed (stale dossier); fresh verified dossier added; run #110 and run #113 succeeded. Downloaded artifact: 1080×1920 H.264 + AAC, 43.7 s, SRT, thumbnail PNG, `package.json` (title, description, tags, hashtags), QA verdict pass, `synthetic:false`, `publishing_enabled:false`. |
| Studio package gap (thumbnail + metadata) | SUCCESSFUL | Root cause: workflow upload omitted PNG files and the pipeline emitted no title/description/tags. Added `write_package_manifest()` to all three studios and PNG/`package.json` upload paths. Tests pass (trendscope 40, Turkish 33, Deep History 42). TrendScope run #113 confirmed the package. |
| Turkish True Crime live production | BLOCKED — UNVERIFIED | Live production requires a committed research dossier under `research/dossiers/`. Repo has only the README. A verified Turkish primary-source dossier was not created. |
| Business Flip real discovery | BLOCKED — UNVERIFIED | Live search returned `searched:false`, "APIFY_TOKEN is not configured, so no paid request was made." Deploy #499 log confirms `APIFY_TOKEN` is absent from runtime secrets. Engines also paused Apify after an account hard limit (`40f07ad`). Manual Marketplace session link is the only ready provider. |
| ICC live market data | SUCCESSFUL (data) | 12/12 instruments OK live via `yahoo:chart` (XAUUSD, GBPUSD, US30, NAS100, USOIL, BTC, ETH, EURUSD, USDJPY, SPX, XAGUSD, AAPL) with 120–160 bars and fresh timestamps. |
| ICC signals, notices, tracking | PARTIAL | 50 stored signals (1 opened, 49 closed) visible in API/dashboard; paper-trade records exist; trade-notice flow verified live. A new end-to-end signal → Telegram → dashboard run was not executed in this session. |
| Rwanda repository audit | PARTIAL | Access resolved; README and file tree reviewed (simulation-only TypeScript prototype, CI workflow present, last CI success). Full source/security review not completed. |
| Secret-shadowing review | BLOCKED — UNVERIFIED | The connected GitHub app has no permission to list repo or org secrets. Deploy logs provide partial evidence. |
| Mobile/tablet responsive audit | NOT STARTED | Needs device/browser review. |

## 3. Failure register (open)

1. **Turkish True Crime live production** — blocked by missing verified dossier.
   Next: create a source-backed Turkish dossier that passes `validate_dossier`
   (needs primary legal/official source), then dispatch live production.
2. **Business Flip discovery** — blocked by missing `APIFY_TOKEN` secret and Apify
   account hard limit. Next: owner must set the secret and resolve the Apify limit,
   or use the manual Marketplace import flow.
3. **ICC live signal end-to-end** — not re-verified this session.
4. **Rwanda full source review** — not completed.
5. **Secret-shadowing and mobile/tablet checks** — not completed.

## 4. Commit references

- OpsHub: `00c4d62` fix `/user` route and test (earlier: `0ecedeb` `/acks` tests,
  `90cbbb8` `APIFY_TOKEN` forwarding, `fd2d2d9` Phase 1 report).
- trendscope-studio: `f5ff3a3` fresh Entity List dossier; `6aeec1e`/`9a2f9e9`
  package manifest and artifact upload.
- turkish-true-crime-studio: `c580267`/`b904b41` package manifest and upload.
- deep-history-studio: `3c54f96` package manifest and upload.

## 5. Cost

No paid services or plan changes were introduced. Apify calls were not made.

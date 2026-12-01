# ParadisLabs integration map

The target architecture is modular, auditable and $0/month where practical. Prefer existing repositories, public APIs, standard-library code and free tiers. External provider quotas and credentials are not assumed to be unlimited or free.

## Integrated capabilities

### Deep History visual direction

- Reference: https://github.com/kaomei/stickman-video-director (MIT).
- Adapted ideas: consistent character proportions, action-led poses, story-specific props, native-ratio composition and visual QA.
- Implemented natively with Pillow and FFmpeg in `deep-history-studio/shared/production/stickman.py`.
- No upstream scripts/assets are vendored and no paid image/video API is required for the synthetic path.
- Deep History retains its hand-drawn historical stick-figure identity; factual archive material remains separately sourced and attributed.

### Public archival media

The studios retain a no-key discovery path for Wikimedia Commons and Internet Archive. Unknown or unspecified licences are rejected and source/creator/licence metadata is preserved.

`yt-dlp` is not an automatic discovery source. Any future use is limited to a user-supplied URL with explicit ownership/licensing confirmation and the existing rights/provenance checks. A downloader cannot establish reuse rights.

### Firecrawl public research

- Hosted MCP: https://mcp.firecrawl.dev/v2/mcp
- Used for public source discovery and page extraction, subject to keyless-tier rate limits.
- Preserve URLs, publication dates and source provenance in research dossiers.
- Not a price feed, licence checker, private-marketplace scraper or replacement for a contracted provider.

## Agent and runtime references

| Project | Decision | Reason |
|---|---|---|
| [RuFlow](https://github.com/henryalouf/ruflow) | Borrow workflow patterns | Use test-driven debugging, verification-before-completion and multi-repository coordination; do not import its full corpus/runtime. |
| [Agency Agents](https://github.com/msitarzewski/agency-agents) | Borrow role-design patterns | Specialist mission, process, deliverables and success criteria; keep permissions narrow and roles advisory. |
| [OpenClaw](https://github.com/openclaw/openclaw) and [Hermes Agent](https://github.com/NousResearch/hermes-agent) | Architecture references only | Channel gateways, persistent sessions, approvals and observability are useful ideas; OpsHub remains the control plane. |
| [Composio](https://docs.composio.dev/docs/claude-code-plugin) | Optional operator-side connector | Keep OAuth and connected-account authorization outside prompts and repositories. No always-on service or Composio key is stored here. |

## Video and post-production options

| Project | Decision | Reason |
|---|---|---|
| [OpenMontage](https://github.com/OpenMontageInc/OpenMontage) | Borrow workflow ideas only | AGPLv3 and a broad agentic runtime; do not vendor without an explicit copyleft decision. |
| [ClipsAI](https://github.com/ClipsAI/ClipsAI) | Optional future repurposing stage | MIT, but transcript-driven clipping/WhisperX overlaps with current multi-format production. Add only when there is a concrete need. |
| [Postiz](https://github.com/gitroomhq/postiz-app) | Publisher candidate, not self-hosted | AGPL and a separate database/queue/runtime stack are not a good fit for the current Cloudflare Worker + D1 + R2 zero-monthly architecture. |
| [ComfyUI](https://github.com/Comfy-Org/ComfyUI) | Optional workstation GPU provider | Requires a real local host, compatible models and custom nodes; no local GPU endpoint is currently connected to the cloud studios. |
| [FreeVideo](https://github.com/FlashML-org/FreeVideo) | Workstation-only candidate | Local inference requirements make it unsuitable for GitHub-hosted CPU runners or Cloudflare Workers. |
| [OmniVoice](https://github.com/k2-fsa/OmniVoice) | Optional local TTS candidate | Broad multilingual synthesis, but requires local model inference; current keyless Edge TTS fallback avoids a GPU host. |
| [OpenHiggsfield](https://github.com/thehiggsfieldai/OpenHiggsfield) | Not in default pipeline | External provider credentials and a Docker-hosted service add cost/operations not included in the default path. |

## Project boundaries

### OpsHub

- Cloudflare Worker + D1 + R2 is the control plane and durable job/approval ledger.
- Telegram is the command and notification channel; the registered webhook accepts messages and callback queries.
- Convex schedules call the Worker through a separate HMAC cron secret.
- The global stop blocks new dispatches; it does not cancel already-running workflows.
- Dashboard synthetic launches create non-publishable QA renders.
- Editorial approval and publish requests are recorded separately. Actual YouTube/TikTok uploads remain disabled until OAuth, a compliant publisher adapter and explicit per-channel enablement are reviewed.

### Content studios

- TrendScope, Turkish True Crime and Deep History retain separate repositories and workflows.
- Synthetic rendering is the default validation path and produces QA artifacts, not publishable episodes.
- Live generation requires a committed research dossier and an operator-controlled repository gate.
- A successful render is not permission to publish. Editorial QA, rights checks and explicit approval remain separate.

### ICC Engine

- V2 market-data and strategy research is isolated from the legacy engine.
- Binance public Spot/USDM data and OANDA practice FX data preserve venue-specific semantics; FX spot is not represented as a centralized order book.
- cTrader integration is currently demo-only and read-only. OAuth is restricted to the accounts scope; order submission, amendment and position closing remain disabled.
- Backtests and paper/shadow outputs are not evidence of live profitability or execution quality.

### Business Flip

- Discovery and deal-state synchronization are separated from purchases, seller contact and reposting.
- No purchase, message or repost occurs without explicit operator approval.
- Marketplace provider credentials and access remain separately scoped.

### Rwanda Crypto Access Platform

- Wallet, RWF Mobile Money and operator approval flows remain simulation-only.
- No real on-chain transaction, deposit, withdrawal or money movement is enabled.

## Social publishing architecture

The separate `SOCIAL_PUBLISHING_ARCHITECTURE.md` document is a design proposal only. The current publishing desk records an idempotent request after editorial approval; it does not upload, publish or call a platform API. YouTube starts private/unlisted in the proposed design, and TikTok starts with inbox upload; public posting and Direct Post remain disabled until the platform's authorization, review and compliance requirements are met.

## Operating principles

1. Preserve source, venue, timestamp, licence and market semantics.
2. Keep secrets in the relevant provider's secret manager; never commit or log them.
3. Use synthetic/test runs before live provider usage.
4. Keep research, editorial approval, publishing, trading and purchases as separate authority boundaries.
5. Prefer reversible, PR-based changes and automated regression tests.
6. Treat provider quotas, API availability and licensing terms as real constraints, not assumptions.

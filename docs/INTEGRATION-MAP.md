# ParadisLabs studio integration map

This file records which external projects are actually integrated, which are intentionally optional, and why. The target architecture remains OpsHub-controlled, modular and $0/month where practical. We borrow capabilities and patterns rather than adopting large runtimes wholesale.

## Integrated

### Stickman Video Director — Deep History visual direction

- Upstream: https://github.com/kaomei/stickman-video-director
- License: MIT.
- Adapted: stable character proportions, action-led poses, story-specific props, native-ratio composition and visual QA principles.
- Implemented in: `deep-history-studio/shared/production/stickman.py`.
- The implementation is native Pillow + existing FFmpeg. It does not vendor upstream scripts or assets, and it does not call paid image/video APIs.
- Deep History defaults to hand-drawn historical stick figures; archival evidence remains separately sourced and attributed.

## Existing capabilities retained

### Wikimedia Commons and Internet Archive

The studios already have a no-key discovery layer in `free_video.py`. It rejects unknown or unspecified licenses and preserves source/creator/license metadata. This remains the default for eligible archival footage.

### yt-dlp — optional authorized-media intake only

- Upstream: https://github.com/yt-dlp/yt-dlp
- License: Unlicense.
- Not enabled as an automatic discovery or scraping source. A general downloader cannot establish that a video is licensed for reuse.
- Future use is limited to a URL supplied by the user with explicit ownership/licensing confirmation and a narrow host allowlist. It must never bypass the existing rights/provenance checks.

## Evaluated; not installed into the default pipeline

| Project | Decision | Reason |
|---|---|---|
| [OpenMontage](https://github.com/OpenMontageInc/OpenMontage) | Borrow workflow ideas only | AGPLv3 and a broad agentic runtime with many providers/tools. Do not vendor its code into ParadisLabs without a deliberate copyleft decision. Its live storyboard and approval-gate ideas are useful references. |
| [ClipsAI](https://github.com/ClipsAI/ClipsAI) | Optional future post-production | MIT, but designed for audio-centric long-form content and relies on transcript-driven clipping/WhisperX. Our studios already create vertical and landscape outputs from a shared script; avoid duplicating that stage until a real repurposing need appears. |
| [Postiz](https://github.com/gitroomhq/postiz-app) | Publisher adapter candidate, not self-hosted now | AGPL and a separate server/database/queue stack. A self-hosted deployment example uses PostgreSQL, Redis, Temporal and Elasticsearch. That is not a good fit for the current Cloudflare Worker + D1 + R2 zero-monthly architecture. OpsHub now has a publishing desk, provider-readiness indicators and an editorial approval gate; public posting remains disabled. |
| [ComfyUI](https://github.com/Comfy-Org/ComfyUI) | Optional workstation GPU provider | Its API can accept workflow prompts and expose queue/history endpoints, but a real ComfyUI host and compatible models/custom nodes are required. No local GPU endpoint is currently connected to the cloud studios. |
| [FreeVideo](https://github.com/FlashML-org/FreeVideo) | Workstation-only candidate | Apache-2.0 local inference; its documented target is RTX 30-series-or-newer hardware with about 8 GB VRAM and 16 GB RAM. Not suitable for GitHub-hosted CPU runners or Cloudflare Workers. |
| [OmniVoice](https://github.com/k2-fsa/OmniVoice) | Optional local TTS candidate | Apache-2.0 and supports broad multilingual voice synthesis, but requires local model inference. The current Edge TTS fallback is keyless and does not add a GPU/model-hosting burden. |
| [OpenHiggsfield](https://github.com/thehiggsfieldai/OpenHiggsfield) | Not in default pipeline | MIT self-hosted story studio, but generation depends on external fal/Higgsfield provider credentials and a Docker-hosted service. Those provider costs/credentials are not part of the zero-cost default. |

## Resolved specialist-agent and workflow references

### RuFlow — Claude Code skills and workflow patterns

- Upstream: https://github.com/henryalouf/ruflow
- Its root guide identifies an MIT-licensed Claude Code training corpus containing specialist skills, workflow commands, hooks and source repositories. Nested source repositories retain their own licences.
- Best utility for ParadisLabs: systematic debugging, test-driven development, verification-before-completion, multi-repository coordination, memory retrieval and the staged Koda Stack content workflow.
- Adapt selected methods into original project instructions and .claude/agents profiles. Do not import its 36,000+ files, 1,500+ skill corpus or full Claude Flow/Ruflo runtime into the zero-cost OpsHub stack.

### Agency Agents — specialist role design

- Upstream: https://github.com/msitarzewski/agency-agents
- License: MIT.
- Its useful pattern is a role definition with a clear mission, process, deliverables and success criteria.
- Adapted as a small set of original ParadisLabs agents under .claude/agents/: research analyst, content editor, ICC analyst, paper-execution reviewer, end-of-day analyst and OpsHub oversight.
- These roles do not inherit broad execution authority. Research and analysis are separated from publishing, purchasing, trading and control-plane actions. Do not install the entire generic agent roster.

## Publishing boundary

OpsHub can now launch synthetic tests, link their GitHub artifact runs, show publishing-provider readiness, and record editorial approval for the next authorized stage. The publish button remains disabled until a real publisher adapter, platform OAuth credentials, compliance checks and an explicit publishing enablement are in place. Synthetic test artifacts are never approvable or publishable.


## Agent runtime and research integrations

### OpenClaw and Hermes — runtime design references

- [OpenClaw](https://github.com/openclaw/openclaw) (MIT) and [Hermes Agent](https://github.com/NousResearch/hermes-agent) (MIT) are references for channel gateways, persistent sessions, tool policy, approvals, skills, memory and runtime observability.
- ParadisLabs does not adopt either full runtime. OpsHub remains the fleet control plane and source of truth for jobs, approvals, stop state and audit events. Project-specific workers remain isolated behind explicit adapters.
- Borrow the useful boundaries: trusted control plane, constrained execution workers, explicit tool permissions, resumable task state, and auditable handoffs. Do not copy secrets, agent prompts or whole runtime subsystems.

### Composio — external account and API-key isolation for Claude

- Use the official [Composio Claude Code plugin](https://docs.composio.dev/docs/claude-code-plugin) for Claude Code rather than placing provider credentials in prompts, repo files or model context.
- Composio manages connected-account authorization and tool execution; connect only the apps and scopes required for the current task.
- Keep the Composio CLI sign-in and connected-account OAuth flows under the operator's control. Do not export connected-account tokens into OpsHub or studio secrets.
- If an MCP-compatible client is used instead of the native Claude Code plugin, Composio Connect is available at `https://connect.composio.dev/mcp`; use its current connection flow rather than legacy MCP URLs.
- This is an operator-side agent connection, not a new always-on OpsHub service. No Composio key or account connection is stored in this repository.

### Firecrawl MCP — bounded public-web research

- Official server: [firecrawl-mcp-server](https://github.com/firecrawl/firecrawl-mcp-server).
- Hosted keyless endpoint: `https://mcp.firecrawl.dev/v2/mcp`. The keyless tier exposes search, scrape and parse with rate limits; broader crawl/map/agent capabilities require an authenticated plan.
- Configured as a remote MCP server in the repository's `.mcp.json`; no API key is committed.
- Intended for source discovery and public-page extraction for TrendScope, Turkish True Crime and Deep History research. Preserve source URLs and provenance in the research dossier and QA output.
- Not a licence checker and not an unrestricted scraper. Do not use it to bypass access controls, scrape private content, or replace Business Flip's separately authorized marketplace provider.

### Alpaca — ICC V2 paper execution only

- Official paper Trading API host: `https://paper-api.alpaca.markets`; paper credentials are separate from live credentials.
- A paper-only adapter is being added to ICC V2 in a separate draft PR. It is hard-locked to the paper host, uses separately named paper credentials, requires an explicit runtime gate plus per-order human approval, and caps each limit order by notional.
- Alpaca is a separate equities/crypto paper venue; it is not an XAUUSD feed and does not replace Binance or OANDA market-data adapters.
- No paper credentials or execution flag are configured by this change. Live Alpaca endpoints are unsupported.

## Agent roles and permission boundaries

| Role | Owner | Current boundary |
|---|---|---|
| Research and source gathering | Firecrawl MCP + studio research adapters | Public sources only; source URL and provenance retained |
| Content production | TrendScope, Turkish True Crime, Deep History | Synthetic QA first; editorial QA before any publishing consideration |
| Trade suggestions and backtesting | ICC V2 | Research output only; no live orders |
| Paper execution | ICC V2 Alpaca adapter | Human-approved, capped limit orders on Alpaca paper host only |
| End-of-day analysis | ICC V2 + OpsHub reporting | Aggregate evidence and report; no autonomous parameter changes |
| Oversight and stop controls | OpsHub | Job ledger, health, approval state, emergency stop and audit trail |

The end-of-day analyst and oversight roles must remain separate from the strategy generator: an analysis result is not an execution authorization. Public publishing, live trading and unattended purchases remain disabled.


## Research dossier handoff and operational gates

The project-local configurations and agents described below are prepared in the current open PR set. They are not active on main until the corresponding PRs are reviewed and merged.

### Studio research flow

- The open PRs add Firecrawl MCP and local Claude Code specialist profiles under .claude/agents to TrendScope, Turkish True Crime, Deep History, ICC Engine, Business Flip and Rwanda Crypto Access.
- The studio research analyst returns a compact JSON dossier. The parent Claude Code agent can use the Composio GitHub connection to create a dossier PR; never push directly to main or merge without review.
- Dossiers live under each studio's research/dossiers/ directory. Studio CI validates the JSON contract before it can be used.
- The open studio PRs make live Phase 3 runs require a specific topic, a committed dossier path under research/dossiers/, and the operator-controlled PHASE3_LIVE_PRODUCTION_ENABLED variable. Synthetic remains the default.
- The production script injects the validated dossier into script generation and requires source_ids on every factual scene/chapter. Synthetic fixtures remain watermarked and non-publishable.
- TrendScope enforces HTTPS sources, publisher independence and 14-day freshness; each claim needs two independent sources.
- Turkish True Crime enforces legal-status labels, primary court/official evidence for conviction claims, sourced timeline events, victim/minor protection and non-sensational framing.
- Deep History enforces independent sources, primary/academic/archive evidence, ordered chronology and source-linked chapters while preserving the native stick-figure renderer.
- The open studio PRs disable the legacy generators in favor of the evidence-gated Phase 3 path. OpsHub editorial approval remains a separate gate; a valid dossier is not permission to publish.

### Project-specific agent boundaries

- **ICC Engine:** the draft ICC PR #11 adds read-only trade analyst and end-of-day analyst profiles, a paper-order reviewer and a manual Alpaca paper workflow. That workflow uses only the paper host, separate paper credentials, a repository feature flag and one-run human approval. It does not enable live trading.
- **Business Flip:** PR #9 adds Firecrawl research for public product specifications, recall notices and reputable price context. The authorized marketplace provider remains the listing source. No purchases, messages or reposting without explicit operator approval.
- **Rwanda Crypto Access:** PR #2 adds public regulatory research and simulation-risk profiles; wallets, RWF Mobile Money, deposits, withdrawals and operator approvals remain simulated. No real on-chain transaction or money movement.
- **OpsHub:** PR #22 adds a read-only oversight agent to review health, job ledger, approvals and incidents. PR #23 adds a request-only publishing queue for already-approved episodes; it records intent but performs no upload or external dispatch. Actual platform publishing remains disabled pending OAuth and a separately reviewed publisher implementation. Dispatch, stop/resume and deployment remain operator-controlled.

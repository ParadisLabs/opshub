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

## Needs exact repository identity

- **RuFlow** — the name does not identify one unambiguous repository.
- **Agency Agents** — several unrelated projects use similar names (agent prompt libraries, agent platforms and observability tools). Do not import the wrong one.

Supply the exact repository URLs before either is integrated.

## Publishing boundary

OpsHub can now launch synthetic tests, link their GitHub artifact runs, show publishing-provider readiness, and record editorial approval for the next authorized stage. The publish button remains disabled until a real publisher adapter, platform OAuth credentials, compliance checks and an explicit publishing enablement are in place. Synthetic test artifacts are never approvable or publishable.

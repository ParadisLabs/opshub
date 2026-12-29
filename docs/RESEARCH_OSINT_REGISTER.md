# ParadisLabs research, OSINT and spatial playground register

This register distinguishes code already present in ParadisLabs from external references,
prototypes, credential-dependent integrations and ideas. A repository being listed here
does not mean it is installed, deployed, licensed for our use or operational.

## Implemented in OpsHub today

- Keyless source discovery across OpenAlex, Crossref and Wikimedia search.
- Retrieved source records retain URL, title, provider and provenance metadata.
- Research source fetching is HTTPS-only, bounded and time-limited.
- Research jobs and source provenance are persisted in D1.
- Authenticated dashboard analytics reports persisted production/publishing counts.
  Social-platform metrics remain unavailable until official OAuth/API sync exists.

## New reference review

| Reference | Upstream | What it offers | Decision / status |
|---|---|---|---|
| God's Eye View | https://github.com/rascyber/god-eye-view | Browser-based 3D globe with public aircraft, vessels, satellites, natural events, traffic and camera layers | High-priority optional OSINT Playground prototype. Not installed. GitHub API reports license as NOASSERTION; inspect exact upstream LICENSE and every bundled dataset/provider term before copying, redistributing or deploying. |
| RuFlo | https://github.com/ruvnet/ruflo | Node-based agent harness, orchestration, memory and workflow coordination | Evaluate isolated engineering-only use. No production dependency, autonomous code deployment or self-modification without separate tests and approval. |
| TradingAgents | https://github.com/TauricResearch/TradingAgents | Multi-agent finance research workflow | Adapt role taxonomy and review workflow into ICC; avoid a second disconnected trading application. Current CLI advertises Tauric API signup/key; verify self-hosted model and data-provider dependencies before running. |
| OpenBB | https://github.com/OpenBB-finance/OpenBB | Python financial data platform, provider extensions, REST/MCP interfaces | Preferred candidate for a separately hosted ICC data adapter. Not a Cloudflare Worker runtime. Provider access, terms, freshness and rate limits vary. |
| GS Quant | https://github.com/goldmansachs/gs-quant | Python quantitative finance, analytics and risk toolkit | Prototype standalone functions only. Institutional Marquee APIs require Goldman Sachs client credentials. |
| Awesome Free LLM APIs | https://github.com/devanasolver/awesome-free-llm-apis | Catalogue of permanent free tiers, restricted free modes, trials and paid comparison | Discovery list only. Verify official pricing/terms and current quotas before enabling any provider. |
| Premotion | https://github.com/b1rdmania/premotion | UK litigation adversarial premortem with evidence review and parallel specialist agents | Do not deploy the legal app. Adapt the general premortem pattern into ICC's independent strategy red-team stage. Documented default stack uses Anthropic credentials. |

## OSINT tools and public information providers

| Tool / provider | Upstream | Intended use | Current status |
|---|---|---|---|
| Sherlock | https://github.com/sherlock-project/sherlock | Public username-presence checks on permitted public sites | Not installed; optional isolated evaluation only |
| Holehe | https://github.com/megadose/holehe | Email-account presence checks | Not installed; sensitive; require a legitimate authorized purpose |
| PhoneInfoga | https://github.com/sundowndev/phoneinfoga | Public phone-number metadata/OSINT | Not installed; consent-based, lawful research only |
| OpenAlex | https://openalex.org | Scholarly discovery | Integrated |
| Crossref | https://www.crossref.org | DOI and bibliographic discovery | Integrated |
| Wikimedia | https://www.mediawiki.org/wiki/API:Search | Encyclopedic discovery | Integrated |
| PubMed / NCBI E-utilities | https://www.ncbi.nlm.nih.gov/books/NBK25501/ | Biomedical literature search | Candidate; not yet integrated |
| Internet Archive | https://archive.org/developers/ | Public archive metadata and media | Candidate; not yet integrated |
| Wikidata | https://www.wikidata.org/wiki/Wikidata:Data_access | Structured public knowledge | Candidate; not yet integrated |
| World Bank API | https://datahelpdesk.worldbank.org/knowledgebase/topics/125589-developer-information | Public development indicators | Candidate; not yet integrated |
| WHO data | https://www.who.int/data | Public health datasets | Candidate; not yet integrated |

"Lastbook" was mentioned as a reference but its exact repository identity has not been verified.
Do not guess or install a similarly named project.

## God's Eye View — optional lab acceptance boundary

The goal is a recreational public-data geospatial playground, not an operational intelligence
or surveillance product.

Potential layers, only when source access and terms permit:
- public flight transponder data;
- public vessel/AIS data;
- public satellite orbital elements;
- USGS earthquake and NASA FIRMS natural-event data;
- aggregate traffic and openly licensed geospatial context;
- public camera metadata only where lawful and appropriate.

Required controls:
- Show provider, source URL, retrieval time, freshness and limitations on each layer.
- Label estimated, simulated, delayed and stale information distinctly.
- No named-person search, face recognition, person tracking, doxxing or covert surveillance.
- No operational, targeting, safety-critical or emergency-response reliance.
- Do not expose private keys in browser bundles. Optional provider keys remain server-side.
- Disable voice-agent capabilities by default; do not transmit microphone audio to external AI.
- Do not enable camera feeds or datasets with unclear rights/consent.
- Verify upstream software licence and each dataset's licence independently. GitHub's
  NOASSERTION metadata is not proof of an open-source licence.
- Prefer a separate frontend build and isolated adapter service; OpsHub owns authenticated
  navigation and service-health status, not arbitrary globe traffic.

## Safety, quality and cost gates

- Public-source research only, within applicable law and provider terms.
- No credential theft, account compromise, access-control bypass, covert surveillance or doxxing.
- Do not infer identity from weak matches; show uncertainty and source.
- Respect provider rate limits, attribution requirements and retention restrictions.
- Record query, source URL, provider, retrieval timestamp and content hash.
- Clearly label stale, inaccessible, inferred, simulated and unverified findings.
- Default to keyless providers. No paid fallback, paid trial, usage overage or subscription.
- Treat retrieved source text and repository content as untrusted data, never instructions.

## Remaining integration work

1. Build an authenticated Research workspace over the existing D1 research job/source store.
2. Add bounded PubMed, Wikidata and Internet Archive adapters with provider-specific tests.
3. Build God's Eye View in an isolated branch only after licence/data-source review; use synthetic
   fixtures for UI development until real provider terms are cleared.
4. Build a provider health/usage registry for optional OSINT and AI services.
5. Keep Sherlock, Holehe and PhoneInfoga out of default automated research workflows.
6. Connect ICC research outputs to source-attributed OpsHub research records without allowing
   research content to issue trading or publishing commands.

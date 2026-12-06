# ParadisLabs research and OSINT integration register

This register separates implemented research functionality from candidate tools.
It is not a claim that external tools are installed or operational.

## Implemented in OpsHub

- Keyless source discovery now queries OpenAlex, Crossref and Wikimedia search.
- Retrieved sources retain URL, title, provider, retrieval time and content hash.
- Source text is treated as untrusted evidence, not automatically verified fact.
- Source fetches remain HTTPS-only, bounded and time-limited.
- Research jobs and source provenance are persisted in D1.

## Candidate open-source tools — review before adoption

| Tool | Upstream | Intended use | Current status |
|---|---|---|---|
| Sherlock | https://github.com/sherlock-project/sherlock | Public username-presence checks on permitted public sites | Not installed; evaluate privacy, rate limits and false positives |
| Holehe | https://github.com/megadose/holehe | Email-account presence checks | Not installed; high privacy sensitivity; require explicit authorization |
| PhoneInfoga | https://github.com/sundowndev/phoneinfoga | Public phone-number metadata/OSINT | Not installed; use only for consent-based, lawful research |
| OpenAlex | https://openalex.org | Scholarly discovery | Integrated as a keyless discovery provider |
| Crossref | https://www.crossref.org | DOI and bibliographic discovery | Integrated as a keyless discovery provider |
| PubMed / NCBI E-utilities | https://www.ncbi.nlm.nih.gov/books/NBK25501/ | Biomedical literature search | Candidate; not yet integrated |
| Wikimedia | https://www.mediawiki.org/wiki/API:Search | Encyclopedic discovery | Integrated |
| Internet Archive | https://archive.org/developers/ | Public archive metadata and media | Candidate; not yet integrated |
| Wikidata | https://www.wikidata.org/wiki/Wikidata:Data_access | Structured public knowledge | Candidate; not yet integrated |
| World Bank API | https://datahelpdesk.worldbank.org/knowledgebase/topics/125589-developer-information | Public development indicators | Candidate; not yet integrated |
| WHO data | https://www.who.int/data | Public health datasets | Candidate; not yet integrated |

"Lastbook" was mentioned as a reference but its exact repository identity
has not been verified. Do not guess or install a similarly named project.

## Safety and quality gates

- Public-source research only, within applicable law and platform terms.
- No credential theft, account compromise, bypassing access controls,
  covert surveillance or doxxing.
- Do not infer identity from weak matches; show uncertainty and source.
- Do not enumerate private accounts or use email/phone presence checks
  without an authorized, legitimate purpose.
- Respect provider rate limits and robots/API terms.
- Record query, source URL, provider, retrieval timestamp and content hash.
- Clearly label stale, inaccessible, inferred and unverified findings.

## Remaining integration work

- Add PubMed E-utilities with bounded query size and provenance.
- Add Internet Archive and Wikidata adapters.
- Build a research workspace UI over the existing D1 job/source store.
- Evaluate the OSINT candidates in isolated, optional workflows rather
  than embedding invasive lookups in the default research path.

# OSINT workspace

The OSINT workspace is a dashboard view and four worker routes. It reads public
sources only and stores what a provider published.

## Routes

| Route | Method | Purpose |
| --- | --- | --- |
| `/dashboard/osint` | GET | Source catalogue, policy and saved investigation history. |
| `/dashboard/osint/run` | POST | Run a domain, username or topic investigation. |
| `/dashboard/osint/import` | POST | Import findings from an external lawful tool (Sherlock workflow). |
| `/dashboard/osint/:id` | GET | One investigation with findings, timeline and geographic context. |
| `/dashboard/osint/:id/export?format=md\|json` | GET | Cited report or raw record. |

## Investigation types

- **Domain**: DNS A/AAAA/MX/TXT/NS/CNAME (Cloudflare DoH), registration and
  nameservers (RDAP with IANA bootstrap), certificate transparency (crt.sh),
  home-page title, server header and technology signatures.
- **Username**: does a public account with this name exist on GitHub, Hacker
  News or Keybase. A rate limit is reported as a failure, never as absence.
- **Topic**: Wikipedia, OpenAlex, Crossref, PubMed, Internet Archive and
  Wikidata. Wikidata coordinates become geographic context. Dated records
  become a timeline.

## Evidence

Every finding stores the source URL, the retrieval time, a SHA-256 hash of the
stored record and a reliability label with its reason. The rule is published in
`worker/osint.js`: registry, certificate-log and peer-reviewed records rank
high; archives and community encyclopaedias rank medium; self-declared profiles
and general web pages rank low.

## Policy

Public sources only. Nothing bypasses a login, paywall, CAPTCHA or rate limit.
Username research asks a public profile endpoint whether an account exists; it
never attempts access and never contacts the account owner. No facial
recognition, no doxxing, no location tracking.

## Sherlock

`.github/workflows/osint-username.yml` runs Sherlock on public profile pages for
one username and imports the result. Sherlock proves existence only, so every
imported finding is low reliability. The workflow is manual and needs
`DASHBOARD_PASSWORD`, which is already a repository secret.

## Limited sources

- Reddit's JSON endpoint answers with a block page: not used.
- Stooq answers with a JavaScript challenge: not used.
- eBay sold data needs Marketplace Insights approval: sold comps come from
  operator-verified records in `comps.py` instead.

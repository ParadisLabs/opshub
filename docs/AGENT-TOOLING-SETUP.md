# Agent tooling setup

This repository configures a small, permission-bounded specialist-agent layer for OpsHub and public-source research. The configuration contains no API keys or connected-account tokens.

## Firecrawl MCP

The root `.mcp.json` points to the hosted endpoint:

```text
https://mcp.firecrawl.dev/v2/mcp
```

The keyless tier is rate-limited and exposes basic search, scrape and parse capabilities. Use it for public-source discovery and extraction only. Preserve source URLs and publication dates in research outputs. Firecrawl is not a licence checker and must not be used to bypass access controls or retrieve private marketplace content.

If a Firecrawl account is added later, keep its key in the local MCP client's secure environment/header configuration or a secret manager. Never commit it or paste it into prompts.

## Composio for operator-side app connections

Composio is an optional operator-side integration for Claude Code. Its official plugin can keep connected-app OAuth authorization and tool execution outside prompts and repository files.

- Follow the current official setup: https://docs.composio.dev/docs/claude-code-plugin
- Connect only the app and scopes needed for a specific task.
- Review and revoke unused connections through Composio's own controls.
- Do not export connected-account tokens into OpsHub, studio secrets, Convex documents, logs or GitHub issues.
- Composio is not an always-on OpsHub dependency and is not configured by this repository.

For an MCP-compatible client that explicitly needs Composio Connect, use its current documented connection flow at `https://connect.composio.dev/mcp`; do not use legacy endpoints.

## Specialist roles

OpsHub's `.claude/agents/` directory contains constrained roles for editorial QA, research, ICC analysis, paper-execution safety review, end-of-day analysis and OpsHub oversight.

The roles are intentionally advisory/read-only. They do not receive Bash, Write or Edit tools. Research findings are not execution authorization. Keep these responsibilities separate:

- Research and source gathering: public evidence, provenance and uncertainty.
- Content editorial review: factual accuracy, rights and publishability checks.
- ICC analysis: hypotheses, risk summaries and backtest interpretation only.
- Execution review: validate a proposed boundary; never place an order.
- OpsHub oversight: inspect health, jobs, approvals and incidents; do not override stop controls.

The ICC V2 branch also contains project-specific research and cTrader safety profiles. Its current cTrader adapter is demo-only and read-only; it cannot submit, amend or close orders.

## Operator boundary

- Agents may research, summarize, draft and prepare proposed changes.
- Publishing, purchases, broker actions, account changes and deployment remain behind the relevant project gates and explicit operator approval.
- OAuth consent does not override OpsHub, studio, Business Flip or ICC authorization rules.
- Never commit credentials, private keys, refresh tokens, bot tokens or connected-account tokens.

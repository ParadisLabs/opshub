# Agent tooling setup

This repository configures Firecrawl as a remote MCP server for public-web research. It deliberately contains no credentials.

## Firecrawl MCP

The root `.mcp.json` points to the official hosted endpoint:

```text
https://mcp.firecrawl.dev/v2/mcp
```

The keyless tier is rate-limited and exposes the basic search, scrape and parse tools. Use it for source discovery and extracting public pages. Do not treat scraped material as automatically licensed for reuse, and do not use it to bypass access controls or scrape private marketplace content.

If a Firecrawl account/API key is later added, store it in the local agent's secure MCP environment/header settings or a secret manager. Never commit it to this repository or paste it into a prompt.

## Composio for Claude Code

Use Composio's official Claude Code plugin to keep connected-app authorization and credentials outside the model context:

1. Install the Composio CLI using the official installation instructions.
2. Run `composio login` in the operator's local terminal.
3. In Claude Code, add the Composio marketplace and install the `composio` plugin.
4. Connect only the specific apps needed for the task, using their OAuth/authorization prompts.
5. Keep each connection scoped to the minimum actions required. Review and revoke unused connections in Composio.

The plugin is preferred over hand-written API-key forwarding. Do not place raw app credentials in Claude prompts, `.env` files committed to Git, GitHub issues, or OpsHub logs.

Official setup: https://docs.composio.dev/docs/claude-code-plugin

For an MCP-compatible client that explicitly needs Composio Connect, use the current endpoint `https://connect.composio.dev/mcp` and complete the client-specific connection flow. Do not use legacy Composio MCP URLs.

## Operator boundary

- Agent tools may research, summarize, draft and prepare actions.
- Sending, publishing, purchasing, placing trades or changing account settings still requires the relevant project gate and explicit operator approval.
- Composio OAuth approval does not override OpsHub or ICC authorization rules.

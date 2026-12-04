# @frankgraave/sentry-for-orca-mcp

The MCP server of [Sentry for Orca](https://github.com/frankgraave/orca-sentry), an [Orca](https://orca.dev) plugin. Unofficial: not affiliated with or endorsed by Sentry.

You don't install this package yourself. The plugin declares it as the `sentry-for-orca` MCP server, pinned to the plugin's own version, and Orca starts it for your agents with `npx`.

It gives agents in an Orca worktree these tools: `sentry_status`, `linked_issues`, `get_issue`, `search_issues`, `list_events`, `link_issue`, `unlink_issue` and `add_comment`. The tools are described in the [plugin's README](https://github.com/frankgraave/orca-sentry#agent-tools).

The server holds no Sentry tokens and has no Sentry logic. It forwards each tool call over a local Unix socket (mode 0600) to the plugin's worker in your running Orca, and the worker calls Sentry. Without Orca running and the plugin enabled, every tool says so.

Needs Node.js 20 or later. MIT licensed.

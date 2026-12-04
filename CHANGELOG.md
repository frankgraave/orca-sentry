# Changelog

Sentry for Orca and its MCP proxy, `@frankgraave/sentry-for-orca-mcp`, share one version (spec §13.1). "Breaking" means a settings or storage migration, or an incompatible change to agent tool names or parameters.

## 0.1.4

- **Listing:** the cover and screenshots are 1280×800, 2.0 MB in all instead of 4.6 MB, so the plugin directory doesn't hold the version back for its size. The Issue screen screenshot shows the file button without "in".

## 0.1.3

- **Fix in worktree:** the default prompt names the `sentry-for-orca` MCP server, so the agent doesn't reach for another Sentry connector. A template you changed keeps your text.
- **Issue screen:** the file button stands alone under the title; a long path is shortened in the middle, with the whole path in its tooltip. No more "i/n".
- **Settings → Repos:** Edit projects and Detect again are icon buttons, so a repo's row fits a narrow panel.

## 0.1.2

- **Listing:** a cover and five screenshots for the orca.dev plugin directory, drawn from made-up demo data with `npm run shots`.
- **Docs:** a README for people using the plugin, `CONTRIBUTING.md` for developers, and a README for the npm package.

## 0.1.1

- Licensed under MIT: `LICENSE`, the manifest's `license` field and the proxy package's, so the Orca plugin directory can list the plugin.

## 0.1.0

First release.

- **Connections:** add a sentry.io org with a user auth token, kept in Orca's secrets; Rejected and Unreachable states with backoff.
- **Repo mapping:** each Orca repo is mapped to Sentry projects automatically from its git remotes, or by hand.
- **Panel:** the shown repo's Inbox, Mine, Linked and All tabs; the Issue screen with trace, steps, info and activity; Resolve, Archive, Take, Skip and comments, each with Undo.
- **Fix in worktree:** a new worktree with an agent and a prompt built from the Sentry issue; the Sentry issue is linked to it.
- **Linked issues:** Regression warnings on the status bar when a linked Sentry issue comes back.
- **Resolve on merge:** when a worktree's branch is merged, its Linked issues are resolved in the next release, with a banner and Undo. The On-merge action is set per repo: Resolve in next release, Resolve, or Off.
- **Agent tools:** an MCP server for agents in Orca worktrees: read Sentry issues, list linked ones, link and unlink, resolve, comment.

# Releasing

How a version of Sentry for Orca is shipped (spec §13.3). The plugin and the MCP proxy share one version; the proxy is published at every release, also when unchanged.

## One-time setup (by hand)

- [ ] npm: create the package `@frankgraave/sentry-for-orca-mcp` and add **trusted publishing** for the GitHub repo `frankgraave/orca-sentry`, workflow `release.yml`, environment `npm`. No npm token is stored anywhere.
- [ ] GitHub: create the environment `npm` (Settings → Environments); limit it to the `main` branch.
- [ ] GitHub: add the repo topic `orca-plugin`, so orca.dev/plugins lists it (§13.2). The repo needs a license, which it has (MIT).

## Each release

1. **Changelog.** On a branch, add a `## <version>` section at the top of `CHANGELOG.md` and commit it.
2. **Bump.** On that branch, with a clean tree:

   ```sh
   node scripts/release.ts <version>   # e.g. 0.2.0; 0.2.0-rc.1 is a real pre-release, on npm's `next` tag
   ```

   It bumps `orca-plugin.json`, `proxy/package.json`, `proxy/package-lock.json` and the `mcpServers` pin and `PLUGIN_VERSION` in `src/agent-protocol.ts`, and commits "Release v<version>". Push, open a PR, merge it to `main`.

   `0.1.0` is already the version in the repo, so the first release skips this step; its dry run runs on `0.1.0` with **dry run** ticked.
3. **Smoke test** against the sentry.io test org, with the plugin loaded from `main` (`orca plugin dev load .`). Use the checklist below.
4. **Release workflow.** Actions → Release → Run workflow on `main`. Leave **dry run** ticked first: it runs every check and `npm publish --dry-run`, and publishes nothing. Then run it again unticked. In order, it:
   1. runs validate (any warning fails it), the proxy's tests and build, `orca plugin test` and `orca plugin check`;
   2. publishes the proxy to npm with provenance (a pre-release goes to the `next` dist-tag);
   3. only then pushes tag `v<version>` and creates the GitHub release with the `CHANGELOG.md` section;
   4. attaches `release-entry.json`, the output of `orca plugin release-entry .`.
   If npm publish went through but a later step failed, use **Re-run failed jobs**: a full re-run stops at publish, because npm never takes the same version twice.
5. **Listing.** Nothing to open: the orca.dev directory and the community catalog index the newest `v<version>` tag every 30 minutes. Check https://orca.dev/plugins/frankgraave/orca-sentry within about an hour; it says "Listed" with the version, or what to fix. After a UI change, redraw the listing images first (`npm run shots`, see CONTRIBUTING.md).

## Smoke test checklist

On a machine with Orca, against the sentry.io test org (spec §12.6). Tick each item before running the Release workflow.

- [ ] **Connection:** add one with a fresh token; the org is picked and the status is OK. Replace the token; remove a second Connection and check the counts in the confirmation.
- [ ] **Repo mapping:** a repo whose remote matches one Sentry project is mapped automatically; Detect again and a manual mapping work.
- [ ] **Inbox:** the shown repo's Inbox, Mine, Linked and All tabs fill; the status bar shows the Inbox count.
- [ ] **Issue screen:** trace with source from the worktree, steps, info, activity; Resolve, Archive, Take and Skip, each undone with Undo, and checked in Sentry.
- [ ] **Fix in worktree:** creates the worktree, starts the agent with the prompt, and links the Sentry issue.
- [ ] **Regression:** resolve a linked Sentry issue in Sentry and send a new event; the status bar shows `<SHORTID> regressed` and the click opens its Issue screen.
- [ ] **Resolve on merge:** merge a linked worktree's branch on GitHub; within 10 min the banner shows it resolved in the next release, with a comment in Sentry; Undo sets it back with "Undone in Orca".
- [ ] **Agent tools:** in a linked worktree, an agent lists the linked Sentry issues and reads one through the `sentry-for-orca` MCP server (`npx -y @frankgraave/sentry-for-orca-mcp@<version>` resolves only after publishing: before that, point the pin at the local build).
- [ ] **Status bar click:** opens the panel on the most urgent signal's screen.

## Listing policy

Sentry for Orca is free, has no tracking or analytics, ships no obfuscated code, and doesn't imply Sentry's endorsement: it says "Unofficial, not affiliated with or endorsed by Sentry" wherever it is listed (§13.2).

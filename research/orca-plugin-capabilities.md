# What can an Orca plugin do? (for the Sentry plugin v1)

Research for [#2](https://github.com/frankgraave/orca-sentry/issues/2), map [#1](https://github.com/frankgraave/orca-sentry/issues/1).

**Sources and version.** Orca source checkout `~/orca/orca` at commit `85129d9c` (2026-12-02), and the
installed CLI `orca 1.4.284`. Host API 1.10, manifest format 2. Paths below are relative to the
Orca checkout. The main references are generated from `src/shared/plugins`, so they match the code:

- `docs/reference/plugin-manifest.md`: every manifest field, with a `Since` version
- `docs/reference/plugin-host-api.md`: every host method, event and hook
- `docs/reference/plugin-authoring.md`: the guide (frames, workers, data, MCP servers, publishing)
- `docs/reference/plugin-catalog.md`, `docs/reference/plugin-listing-policy.md`
- `skill-guides/orca-plugin-authoring.md` and `skill-guides/orca-plugin-authoring/references/*.md`
- `examples/plugins/hello-orca`, `examples/plugins/hello-worker-panel`

I also checked the source in a few places (cited inline). I scaffolded a probe with
`orca plugin create --template worker-panel` in a scratch dir, gave it a Sentry-shaped manifest
(panel, command, events, hooks, status bar item, settings, MCP server and ten capabilities) and
`orca plugin validate` accepted it (`engines.orca >=1.4.276`). Nothing was installed or enabled.

Labels: **Exists** = documented and in the code. **Doesn't exist** = not in the manifest schema or
host API. **Unclear** = possible, but only through a workaround or not confirmed by running it.

---

## TL;DR

- Use the `trusted-worker` execution profile. You get a **Node worker** (`main`) with full network
  and file access, **sidebar panels** (TSX "components" or a sandboxed HTML frame) that talk to the
  worker through `plugin.request` / `panels.post`, **declared settings**, **encrypted secrets**,
  **storage**, **palette commands**, **status bar items**, **events**, **hooks** and **MCP servers**.
- **Panels have no network.** All Sentry HTTP calls must go through the worker.
- **Agent-facing tools:** a plugin cannot add an `orca <subcommand>` like `orca linear` / `orca jira`
  (those are built into Orca). The only supported way to reach agents is `contributes.mcpServers`.
  That is an MCP server Orca offers to agents, but its `command` is a literal executable such as
  `npx`, with no path into the plugin folder and no secrets in its `env`. This conflicts with the
  map note "not via MCP" and needs a decision.
- **Events:** only `workspace.created`, `workspace.removed`, `workspace.changed`,
  `agent.status.changed` and `editor.typography.changed`. **No PR-linked, PR-merged or branch-pushed
  event.** Resolve-on-merge has to come from the worker polling GitHub/Sentry itself.
- **Worktree + agent + prompt:** `workspace.create` with `agent` and `prompt` exists. There is no
  `model` or `effort` parameter (the CLI has them).
- **Linking worktrees to Sentry issues:** the host API has no "attach reference" method, and Orca's
  reference system only accepts GitHub/GitLab/Linear/Jira/Bitbucket/Azure DevOps/Gitea URLs.
  Sentry links have to live in the plugin's own storage.
- **Badge/unread:** a status bar item (text, icon, tone) exists. A panel tab badge does not exist.
  Marking a worktree unread is not in the host API (it is only in the CLI, `orca worktree set --unread`).
- **Notifications:** `notifications.show({ title, body })` exists, but with no click action.
- **Connections** (`contributes.connections`, host-run sign-in) are **reserved, not buildable**.
  Several Connections must be built by hand: settings/storage for metadata, `secrets` for tokens,
  and a panel form to enter them.

---

## 1. Execution profiles and shape

**Exists.** `execution` is one of `data` < `declarative` < `sandboxed-ui` < `trusted-worker`
(`plugin-manifest.md`, Fields). Contributions beyond the profile fail validation. Sentry needs
`trusted-worker`: `main`, events, hooks, worker commands and network access all require it. The user
approves the plugin on install, and approves again when an update adds a capability, command,
panel, event or shortcut (`plugin-authoring.md` §5). Updates that add nothing new install
automatically.

## 2. Panels and editors: the UI stack

**Exists.**

- `contributes.panels[]`: `{ id, title, icon, entry, ui }`, at most 64. Panels live in the **right
  sidebar** activity bar (`plugin-manifest.md` PanelContribution). `icon` is a built-in name
  (`bug` exists) or an inline SVG path (`>=1.4.274`).
- `ui: "components"` (`>=1.4.246`): a TSX module, no build step, no React and no DOM. Orca draws a
  fixed component set: `Table` (sort, selection, `onRowAction`, `onLoadMore`), `Tree`, `List`,
  `Tabs`, `Card`, `Markdown`, `CodeView` (good for stack frames), `KeyValue`, `Badge`, `Callout`,
  `Input` (`type: 'password'`), `Select`, `Textarea`, `Button`, `RelativeTime`, `Skeleton` and more.
  State lives in `atom`s. Persist scopes are `memory | plugin | workspace | storage`. Limits: 5000
  nodes, 512 KiB data per render
  (`skill-guides/orca-plugin-authoring/references/components.md`; `docs/reference/plugin-declarative-ui.md`).
- `ui: "html"`: an isolated frame (`orca-plugin-frame://<key>/`) where you bring your own
  HTML/JS/libraries (`plugin-authoring.md` "Files and assets").
- **The panel network is closed:** "anything not in your plugin folder, `data:` or `blob:` fails to
  load ... the frame makes no connections, requests or DNS lookups of its own"
  (`plugin-authoring.md`). Panels must ask the worker (`plugin.request`, at most 64 KiB in and
  1 MiB out, 30 s default timeout, 120 s max) and listen for `panels.post` pushes (at most
  256 KiB, 200 per 10 s).
- `shell.openExternal(url)` from a panel opens a Sentry URL in the browser. It needs a press on a
  control, and Orca asks the person once per new host.
- `contributes.customEditors` (file-type editors) and `newFiles` exist, but don't fit the Sentry use case.
- **No editor-area/tab surface for arbitrary content, no left-sidebar surface and no panel tab badge
  exist.** `sidebarCards` (left sidebar) is reserved and not buildable.

## 3. Workers and hooks

**Exists.**

- `main` is an ES module (`.js/.mjs/.ts/.mts`) whose default export is `activate(orca)`. It runs as a
  forked Node child process (`src/main/plugins/workers/parent-process/plugin-host-process.ts` uses
  `child_process.fork`, with an empty `execArgv`, so Node permission flags are not used). "It is not a
  sandbox. A worker runs as you and can read your files" (`plugin-authoring.md`). So the **worker has
  full network access** (Node `fetch`, `https`), which covers sentry.io and self-hosted Sentry.
- The worker env is an allowlist (`src/main/plugins/workers/parent-process/plugin-worker-env.ts`):
  `PATH`, `HOME`, locale, TLS CA vars (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`... useful for
  self-hosted Sentry behind a corporate CA), `SSH_AUTH_SOCK` and `ORCA_USER_DATA_PATH`. Tokens in the
  shell env are withheld.
- **Lifecycle:** the worker starts on demand (command, event or panel request) and is reaped after
  **5 minutes idle** (`PLUGIN_WORKER_IDLE_REAP_MS`, `src/shared/plugins/workers/plugin-host-protocol.ts`).
  **Exception:** a plugin with `statusBarItems` or `hooks` gets its worker started on enable and
  "kept running while it stays enabled, so a worker can poll and update its items without an event
  or a hook" (`plugin-host-api.md` `statusBar.update`). This is how background polling of Sentry
  works. In-memory state is lost on restart, so keep it in `storage`.
- `contributes.hooks[]` (at most 8, `>=1.4.248`): `terminal.send`, `workspace.create.before`
  (rename, branch, base or deny), `workspace.create.after` (observe only), `agent.launch.before`
  (change `command` or add `env`), `agent.prompt.before` (rewrite the prompt), `agent.tool.before`,
  `agent.tool.after` and `editor.save.before`. Each has a 2 s budget. Failures default to pass, or
  to deny with `onError: "deny"` (`plugin-host-api.md` Hooks).
- `contributes.commands[]`: command palette entries handled by `orca.commands.register(id, fn)`,
  plus optional `keybindings`.
- Constraint: **the worker always runs on the desktop machine**, even for SSH or WSL workspaces
  (`plugin-authoring.md`). That is fine for a Sentry API client.

## 4. Agent-facing commands or tools (like `orca linear` / `orca jira`)

- **Doesn't exist: plugin CLI subcommands.** `orca linear` and `orca jira` are built into Orca
  (`orca --help`: "Linear: linear / Read and write Linear issues for agents"). No manifest field
  adds an `orca` subcommand. Worker commands are palette-only. `orca plugin dev request` can call a
  worker handler, but only for **development** plugins ("Installed plugins are refused",
  `plugin-authoring.md`).
- **Doesn't exist (reserved): `contributes.skills`** ("agent skills shipped as files that Orca
  installs for the agents it launches") must be empty for now (`plugin-manifest.md` Planned
  contribution points).
- **Exists: `contributes.mcpServers[]`** (`>=1.4.276`, at most 16): `{ name, url }` (remote
  streamable HTTP) or `{ name, command, args, env }` (stdio). They show up in Settings → MCP servers
  under "From plugins", and the user picks which agents and workspaces get each one. A remote server
  that asks for sign-in "gets Orca's own sign-in". Limits that matter for us:
  - `env` is "nothing secret" and `headers` are refused (the manifest is public), so the plugin
    can't pass the user's Sentry token to the server through the manifest.
  - `command` is passed through literally (`src/shared/plugins/contributions/plugin-mcp-server-contribution.ts`,
    `pluginMcpServerTool`). There is no `${pluginRoot}` substitution, so a stdio server shipped
    inside the plugin folder can't be referenced portably. In practice the server is an npm package
    (`npx -y @scope/pkg`) or a remote URL.
  - A separate MCP process can't call `secrets.get`, which is plugin-scoped host API.
  - **Unclear:** whether an MCP server launched by an agent inherits `env` that an
    `agent.launch.before` hook added. If it does, a hook could inject `SENTRY_*` env into launched
    agents. Not verified.
- **Other ways to reach agents (exist):** `agent.prompt.before` can add Sentry context to prompts
  Orca submits. `workspace.create`/`agent.launch` take a `prompt`. `terminal.sendText`
  (`terminal:send`) types into an agent terminal. The worker can also write files into a worktree,
  since it has full file system access.
- **Consequence for the map:** "agents access Sentry through the plugin's own interface, not
  Sentry's MCP server" is only buildable today as (a) a **plugin-contributed MCP server that we
  write** (npm-published, reading its own token), or (b) prompt/context injection. A CLI like
  `orca jira` is not possible.

## 5. Settings and secrets (several Connections with tokens)

- **Exists: `contributes.settings[]`** (`>=1.4.246`, needs `settings:own`): flat keys of type
  `string | number | integer | boolean` with `enum`, `multiline`, `placeholder`, min/max. Orca
  renders them in Settings → (plugin). There are **no arrays, objects or secret type**, so a *list*
  of Connections can't be a declared setting. `settings:own` is marked experimental
  (`plugin-authoring.md` Stability).
- **Exists: `secrets.get/set/delete`** (`secrets:own`, worker + panel + editor). It stores an
  encrypted file `secrets.json.enc` using Electron `safeStorage` (OS keyring). It "never falls back
  to plaintext": `secrets.set` fails when `secrets.protection()` is `unavailable` (no keyring, or
  Linux `basic_text`) (`src/main/plugins/storage/plugin-secrets-store.ts`). Keys are free-form, so
  per-Connection tokens work (`token:<connectionId>`). There is no `secrets.keys`.
- **Exists: `storage.get/set/delete/keys`** (`storage:own`): plugin-private JSON, 5 MiB total and
  1024 keys max (`src/shared/plugins/workers/plugin-host-api-storage-schemas.ts`). Shared by worker
  and panels, with `storage.onDidChange`.
- **Doesn't exist (reserved): `contributes.connections`**: "account providers with a host-run
  sign-in, so a plugin never handles credentials itself" (`plugin-manifest.md`). It is planned but
  must be empty now. So v1 builds its own Connections UI in a panel (an `Input type="password"` for
  the token) and keeps `{id, label, baseUrl, org}` in storage and tokens in secrets.

## 6. Network access and sandboxing

- **Worker:** unrestricted (see §3). It is an approved, full-access process that runs as the user.
- **Panels and editors:** no network at all (see §2).
- **Approval:** the install screen lists the execution profile and each capability with a
  human-readable description (I checked with `orca plugin validate --json` → `grants`).
  Capabilities: `workspace:read|write|create`, `agent:read|launch`, `terminal:send|read`,
  `notifications:show`, `storage:own`, `secrets:own`, `settings:own`, `appearance:write`,
  `automation:read|write`, `history:read` (`plugin-manifest.md` Capability). There is no network
  capability, because none is needed.

## 7. Events a plugin can subscribe to

- **Exists** (`contributes.events[]`, at most 5, each needing its domain capability):
  `workspace.created`, `workspace.removed` (`workspace:read`), `workspace.changed` (focus or
  terminals changed, `workspace:read`), `agent.status.changed` (`agent:read`) and
  `editor.typography.changed`. The hook `workspace.create.after` also observes creation.
  Payloads are in `plugin-host-api.md` Events. The full list is in
  `src/shared/plugins/events/plugin-events.ts`.
- **Doesn't exist:** PR linked, PR opened, PR merged, branch pushed, commit or CI events. The host
  API exposes no PR data for a workspace either: `workspace.list` rows have `branch`, `path`,
  `projectId` and status, and no PR.
- **Consequence:** "on PR merge → resolved in next release" needs the worker to **poll** (GitHub API
  via the user's `gh`/git credentials, or Sentry's own release/commit data). Alternatively it could
  key off `workspace.removed`, but that is not the same as a merge.

## 8. Creating worktrees with agent + prompt

- **Exists: `workspace.create`** (`workspace:create`, plus `agent:launch` when passing `agent`; host
  API 1.8). Params: `{ projectId, hostId?, name?, baseBranch?, agent?, prompt?, setup?: "skip", open? }`.
  It returns `{ workspaceId, terminalId? }`. Orca's create and agent hooks run as usual.
- **Exists:** `agent.launch({ workspaceId, agent, prompt? })` for an existing worktree,
  `workspace.open`, `workspace.rename`, `project.list` (to map Sentry repos → Orca projects; rows
  have `path`, which you can match against the git remote by reading `.git/config` with the
  worker's file system access).
- **Doesn't exist:** `model` / `effort` parameters. The CLI has them
  (`orca worktree create --model --effort`), the host API does not. A "configurable model" setting
  would need the CLI route (§10) or must be dropped from v1.
- **Doesn't exist:** a way to pass issue or reference metadata at create time (the CLI has
  `--issue/--pr/--linear-issue/--comment`).

## 9. Attaching references to worktrees

- **Doesn't exist in the host API.** No `reference.*` method.
- Orca has a reference system (`orca reference add|list|remove|find`), but its providers are fixed:
  `WorkspaceAttachment.provider` is `'github' | 'gitlab' | 'linear' | 'jira' | 'bitbucket' |
  'azure-devops' | 'gitea'` (`src/shared/worktree/types.ts`). `parseWorkspaceReferenceUrl`
  (`src/shared/workspace-attachments/workspace-reference-identity.ts`) only parses those routes.
  **A Sentry issue URL can't be a native Orca reference.**
- **Consequence:** "Linked issues" (Sentry issue ↔ worktree) must be stored by the plugin
  (`storage`, keyed by `workspaceListId`), and cleaned up on `workspace.removed`. As a fallback, the
  CLI `orca worktree set --comment` can show the link as text on the worktree (§10).

## 10. Badge/counter, unread, notifications

- **Exists: `contributes.statusBarItems[]`** (at most 8, `declarative`+), updated by the worker with
  `statusBar.update({ id, text, icon, tone, tooltip, visible })`. Clicking it runs a plugin
  command. It is desktop-only and global (not per worktree). This is the v1 badge/counter.
- **Doesn't exist:** a badge on the panel's activity-bar icon, per-worktree badges on sidebar cards
  (`sidebarCards` is reserved), or a method to set a workspace's `unread`.
  `workspace.list({ includeStatus: true })` only *reads* `status.unread`.
- **Exists: `notifications.show({ title, body })`** (`notifications:show`). It returns
  `{ delivered }`. **No click handler or action** to start a worktree from a notification.
- **Unclear (workaround):** the worker env deliberately keeps `ORCA_USER_DATA_PATH` "so a worker's
  `orca` CLI reaches this app" (`plugin-worker-env.ts`). A worker could therefore shell out to
  `orca worktree set --unread`, `orca worktree set --comment`, or
  `orca worktree create --model --effort`. This isn't part of the documented host API, it bypasses
  the capability and audit model, and it depends on `orca` being on the worker's `PATH`. It works in
  principle, but it is fragile and I haven't tested it.

## 11. Catalog publishing requirements

**Exists** (`plugin-authoring.md` §3–5, `plugin-catalog.md`, `plugin-listing-policy.md`):

- `orca plugin validate` must pass. It also scans literal `orca.host.call('…')` names against the
  latest Orca release. `engines.orca` must be ≥ the newest `Since` you use (`>=1.4.276` if you use
  `mcpServers`, otherwise `>=1.4.260` for host API 1.10).
- Leave out `publisher`. The publisher is the **repository owner** (`frankgraave.<id>`). Ids
  starting with `orca-` and owners starting with `orca` are reserved, so **don't name the id
  `orca-sentry`**. Use something like `sentry`.
- Directory listing (orca.dev/plugins): push, set `version`, tag `v<version>`, and add the GitHub
  topic `orca-plugin`.
- Catalog (official/community or your own): a `releases` entry pinned to a full commit SHA plus
  `contentHash`, generated by `orca plugin release-entry`. Auto-updates install 12 h after listing.
- Listing policy: free to use (connecting to the user's own paid Sentry is OK). **Don't imply
  Sentry endorses it** (name, logo). No obfuscated code (bundles are OK if the source is in the
  repo). **No tracking/analytics.**
- Assets: icon PNG/WEBP square, 128px or larger, 256 KB or smaller. Optional cover/screenshots.
  The plugin may hold at most 2000 files and 50 MiB.
- Plugins are **Alpha**. Manifest v2 and host API 1 are stable and additive only. The worker
  process model and `settings:own` are experimental.

## 12. Testing (relevant to the map's open "test strategy")

**Exists:** `orca plugin test` runs `*.test.ts(x)` with `orca/testing`: `mount` (panels),
`mountWorker` (worker over `mockHost`, which refuses what Orca refuses), `hooks.fire`, and
`defineCheck` scenarios for `orca plugin check` / `orca plugin shot --scenario`.
`orca plugin dev emit` fires events and `dev request` calls handlers
(`skill-guides/orca-plugin-authoring/references/testing.md`, `workflow.md`). The Sentry HTTP layer
would need its own fixtures, since there is no network mocking in the kit.

---

## Impact on the map's Notes / decisions

1. **"Agents access Sentry through the plugin's own interface, not Sentry's MCP server"**: there is
   no plugin CLI or skill surface, and the only agent tool surface is `mcpServers`. Choose between
   our own MCP server (npm package, own token handling), prompt/context injection only, or the CLI
   workaround.
2. **Several Connections**: build them by hand. Tokens in `secrets` (needs an OS keyring; it fails
   on Linux `basic_text`), metadata in `storage`, UI in a panel. Settings can't hold a list. The
   planned `connections` point (host-run sign-in) may replace this later, and lines up with "OAuth
   later".
3. **Resolve on PR merge**: there is no merge event, so it has to be polling. This decides the open
   item "what Orca event fires on merge": **none**.
4. **Linked issues**: these can't be native Orca references. They are plugin-owned mapping only.
5. **Worktree unread on Regression**: not in the host API. Use the status bar badge plus
   `notifications.show`, or the CLI workaround.
6. **"Start worktree" configurable model**: `workspace.create` has no `model`. Agent and prompt are fine.
7. **Plugin id must not start with `orca-`** (reserved), and the publisher will be the repo owner.
8. **Background polling** needs a `statusBarItems` entry (or a hook) to keep the worker alive past
   the 5-minute idle reap.

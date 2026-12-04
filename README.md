# Sentry for Orca

Brings Sentry errors into [Orca](https://orca.dev): triage Sentry issues in a panel, fix them in a worktree with an agent, and resolve them in Sentry when the worktree's branch is merged.

**Unofficial:** not affiliated with or endorsed by Sentry.

![The Sentry panel's Inbox](assets/screenshots/inbox.png)

- **For people:** a Sentry panel in Orca's right sidebar with the shown repo's Inbox, and an Issue screen with the stack trace, breadcrumbs and activity. Resolve, Archive, Take and Skip, each with Undo.
- **For agents:** a `sentry-for-orca` MCP server, so Claude Code, Codex and other agents in a worktree can read Sentry issues, link them and comment.
- **From a Sentry issue to a merge:** **Fix in worktree** creates a worktree, starts an agent with a prompt built from the Sentry issue, and links the two. When the branch is merged, the repo's On-merge action resolves the Linked issues in Sentry.

It works with sentry.io (any data region) and covers errors only: Sentry issues, their events, stack traces, breadcrumbs, tags, activity and comments.

## Install

You need Orca 1.4.276 or later, and Node.js 20 or later on your `PATH` for the agent tools.

- **From the plugin directory:** in Orca, open **Settings → Plugins**, find **Sentry for Orca** and install it.
- **From GitHub:** in **Settings → Plugins**, choose **Add plugin → From a Git URL…** and paste `https://github.com/frankgraave/orca-sentry#v0.1.1`, with the newest tag from [Releases](https://github.com/frankgraave/orca-sentry/releases) after the `#`.

The plugin runs with your permissions, like any Orca plugin with a worker. Orca shows what it uses before it runs:

| Access | Why |
|---|---|
| read worktrees | to know the shown repo and worktree, and the repo and branch of a Linked issue |
| change and create worktrees | **Fix in worktree** creates one; **Open** focuses one |
| start agents | **Fix in worktree** starts the agent you pick, with its prompt |
| its own storage | Connections, Repo mappings, Linked issues, Skips and On-merge runs |
| its own secrets | each Connection's Sentry token, encrypted by your system keyring |

Open the panel with the command **Sentry: Show panel**, or click the plugin's status bar item: a bug icon with the Inbox count.

## Set up

### 1. Add a Connection

A Connection is one sentry.io organization, reached with your own token. You can add several.

1. In Sentry, create a **personal token** under **User settings → Personal Tokens** with the scopes `org:read`, `project:read`, `event:read` and `event:write`. Sentry's default Member role has all four.
2. In the panel, open **Settings** (the gear) → **Connections**. Under **Add a Connection**, paste the token and choose **Continue**, then pick the organization and choose **Add Connection**. With one organization, it is picked for you. The Connection is named after the organization; you can rename it.

The token is kept in Orca's secrets, encrypted by your system keyring. It is never written to storage, logs, agent results or Sentry comments. On a computer without a system keyring the plugin can't save a token, and it says so.

If Sentry rejects the token later (it expired, or SSO or 2FA changed), the status bar shows **Sentry: token rejected**. Choose **Replace token** on the Connection. Your Repo mappings and Linked issues stay.

### 2. Repo mapping

Each Orca repo is mapped to the Sentry projects whose issues belong to it. The plugin does this itself: it matches the repo's git remotes against the repositories in your Sentry organization, and Sentry's code mappings give the projects.

On **Settings → Repos**, every repo shows one state:

- **Mapped (auto)** or **Mapped (manual)**. **Edit projects** (the pencil) to tick other projects or pick another Connection, or **Detect again** (the magnifier).
- **Suggested**: the remote matches more than one Connection. Confirm one with a click.
- **Not mapped**: **Map** it by hand (the link icon). Pick a Connection, then tick its projects.
- **Not using Sentry**: the plugin leaves the repo alone until you choose **Use Sentry**.

Repos on SSH or runtime hosts are mapped by hand only: the plugin can't read their git remotes.

![Settings → Repos](assets/screenshots/repos.png)

## Use it

### The Inbox

The panel follows the worktree you focus: its repo is the shown repo. Its tabs list the shown repo's Sentry issues:

| Tab | Lists |
|---|---|
| **Inbox** | unresolved, unassigned Sentry issues that are new, regressed or escalating |
| **Mine** | unresolved Sentry issues assigned to you |
| **Linked** | the Linked issues of the shown worktree |
| **All** | every unresolved Sentry issue |

Inbox and Mine refresh every minute, Linked every 2 minutes; the refresh icon refreshes them at once. The status bar shows the Inbox count.

**Skip** hides a Sentry issue from your Inbox for 24 hours, or until it regresses or escalates. It writes nothing to Sentry. **N skipped · bring back**, under the list, brings them back.

### The Issue screen

![The Issue screen](assets/screenshots/issue.png)

Open a Sentry issue to see its events, users, last release and, for a Regression, the release it came back in. Its tabs:

- **Trace:** the stack trace, crash first. In-app frames open their file in the shown worktree, with the source around the line.
- **Steps:** the breadcrumbs that led to the error.
- **Info:** history, tags and ownership, and **Link to** or **Unlink from** the shown worktree.
- **Activity:** the timeline and comments. Post a comment from here.

**Resolve**, **Archive** (until it escalates) and **Take** (assign to you) write to Sentry. Every action can be undone from the message that follows it. Then the next issue opens.

### Fix in worktree

![Fix in worktree](assets/screenshots/fix.png)

**Fix in worktree** opens a short form: the worktree name (`sentry/<shortid>-<slug>`), the agent (Claude Code, Codex or No agent) and the prompt, built from the Sentry issue and editable for this run. Creating it makes the worktree, starts the agent with the prompt, and links the Sentry issue to the worktree. From then on the button reads **Open <worktree>**.

The prompt comes from a template on **Settings → Fix**, where you also pick the default agent. The template can use these placeholders: `{{shortId}}`, `{{title}}`, `{{url}}`, `{{location}}`, `{{reason}}`, `{{events}}` and `{{release}}`. A line whose placeholder has no value is left out.

### Linked issues

A Linked issue is a Sentry issue attached to a worktree as the thing it is fixing. Fix in worktree links one. You can also link one from the Issue screen's Info tab, or an agent can link one with `link_issue`. Only Sentry issues from the repo's own Repo mapping can be linked.

If a Linked issue comes back after it was resolved, the status bar shows **`<SHORTID>` regressed**. Clicking it opens that issue.

### On-merge action

![An On-merge banner](assets/screenshots/on-merge.png)

Every 10 minutes the plugin fetches each repo's git remote and checks whether a worktree's branch has been merged into the remote's default branch. Squash merges count. When it has, the repo's On-merge action decides what happens to the worktree's unresolved Linked issues; each Sentry issue it resolves gets a comment naming the branch and commit.

Set the On-merge action per repo on **Settings → Repos**:

- **Resolve in next release** (the default). If the project has no releases, the issue is resolved directly, and the comment says so.
- **Resolve**
- **Off**

Each merge shows a banner at the top of the Inbox, listing what was resolved and what was skipped, and why. **Undo** sets the Sentry issues back to unresolved, **Change** goes to the repo's setting and **Dismiss** removes the banner. Each worktree is resolved on merge once; later commits don't trigger it again.

## Agent tools

The plugin adds the `sentry-for-orca` MCP server to Orca's MCP servers. Agents get these tools; in a worktree they default to its Repo mapping, and an `org` argument or an issue URL reaches any of your Connections:

| Tool | Does |
|---|---|
| `sentry_status` | the Connection, Repo mapping and versions this worktree sees |
| `linked_issues` | this worktree's Linked issues |
| `get_issue` | a Sentry issue with its stack trace, breadcrumbs, tags and context |
| `search_issues` | Sentry search, e.g. `is:unresolved release:1.2.0` |
| `list_events` | a Sentry issue's latest events |
| `link_issue`, `unlink_issue` | link or unlink a Sentry issue to this worktree |
| `add_comment` | comment on a Sentry issue, marked "via Orca agent" |

A Sentry issue can be given as a short id (`WEB-1A2`), a numeric id or its URL. Agents can't resolve, archive or assign Sentry issues. That stays with you.

The server is the npm package [`@frankgraave/sentry-for-orca-mcp`](https://www.npmjs.com/package/@frankgraave/sentry-for-orca-mcp), which Orca runs with `npx`, downloading it from npm the first time. It holds no tokens: it forwards each call over a local socket to the plugin running in your Orca.

## Limits

- sentry.io only. Self-hosted Sentry isn't supported.
- Errors only. No performance, replays, crons or uptime.
- Worktrees on SSH or runtime hosts get no agent tools, no Fix in worktree, no On-merge action and no source view. The panel, Linked issues and the status bar work for them.
- The plugin polls Sentry: about 2.5 requests a minute per Orca host.

## Privacy

The plugin talks to sentry.io and its regional hosts (such as `de.sentry.io`) with your token, and runs `git fetch` against your repos' own remotes for the merge check. Orca downloads the MCP server from npm. The plugin has no tracking or analytics, and sends nothing anywhere else. Comments it posts appear under your Sentry account.

## Contributing

[`CONTRIBUTING.md`](CONTRIBUTING.md) covers the layout, development, tests and the fake Sentry server. [`RELEASING.md`](RELEASING.md) covers releases, and [`CHANGELOG.md`](CHANGELOG.md) lists what changed.

## License

[MIT](LICENSE). The icon (`assets/icon.svg`, rendered to `assets/icon.png`) uses the `bug` icon from [Lucide](https://lucide.dev), ISC licence.

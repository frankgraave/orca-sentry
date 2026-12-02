# Does Orca have a repo-level config file plugins can use?

Research for [#11](https://github.com/frankgraave/orca-sentry/issues/11), map [#1](https://github.com/frankgraave/orca-sentry/issues/1).
The decision belongs to [#12](https://github.com/frankgraave/orca-sentry/issues/12).

**Sources and version.** Orca source checkout `~/orca/orca` at commit `85129d9c` (2026-12-02) and the
installed CLI `orca 1.4.284` (host API 1.10, manifest format 2), the same baseline as
`research/orca-plugin-capabilities.md` on branch `research/orca-plugin-capabilities`. Paths are
relative to the Orca checkout. The main sources:

- `docs/site/content/docs/model/orca-yaml.mdx`: the user-facing reference for `orca.yaml`
- `src/shared/workspace-setup/orca-yaml.ts`: the parser (`parseOrcaYaml`)
- `src/main/workspace-hooks/hooks.ts`: the local loader (`orcaYamlPath`, `loadHooks`)
- `src/main/workspace-hooks/create-source-setup-hooks.ts`, `src/main/runtime/repositories/runtime-repository-hooks-commands.ts`
- `src/main/workspace-hooks/issue-command-file.ts`: `.orca/issue-command`
- `docs/reference/plugin-host-api.md`, `docs/reference/plugin-manifest.md`, `docs/reference/plugin-authoring.md`

Labels: **Exists**, **Doesn't exist**, **Unverified** (inferred from the code but not run).

---

## TL;DR

- **Yes, Orca has a committed repo-level config file: `orca.yaml` at the repository root.** It
  configures worktree setup and archive scripts, default terminal tabs, shared directories, the
  issue command template and per-workspace environment recipes. It sits next to `.worktreeinclude`.
- **Orca does not let plugins read or extend it.** No host API method returns `orca.yaml` (or any
  repo file), and no manifest field registers a plugin section or schema in it.
- **The parser ignores unknown top-level keys**, so a `sentry:` section would not break Orca's
  config. But Orca doesn't own, validate or document such a section. A YAML syntax error or a
  duplicate key in the plugin's section **rejects the whole file**, which turns off the team's
  setup scripts, tabs and shared directories too.
- **There is no documented convention for a plugin's own committed file.** A repo's `.orca/` is
  treated as *local, uncommitted* space: Orca stores the private `.orca/issue-command` there and, when
  saving it, may add `.orca` to the repo's `.gitignore`. `.orca/<plugin>.yaml` is therefore a risky
  location for a committed file.
- **A plugin has to read any repo file from disk itself**, using `project.list` / `workspace.list`
  paths. That works only for local projects: the worker runs on the desktop, so SSH and
  `runtime:` host paths are not on its disk.
- **Orca does not watch `orca.yaml`.** It re-reads the file each time it needs it (at worktree
  create, archive, settings view). A plugin would need its own watcher or re-read strategy.

---

## 1. File name, location and contents

**Exists.** "Put `orca.yaml` and `.worktreeinclude` at the repository root ... Commit these
configuration files so other users can use the same rules. Keep secrets in the ignored files they
refer to." (`orca-yaml.mdx`). The loader joins the repo path with the literal `orca.yaml`
(`hooks.ts` `orcaYamlPath`). Other names (`orca.yml`, `.orca.yaml`, `.orca/config.yaml`) are not
read.

Accepted keys (all optional, `orca-yaml.mdx` "Accepted keys and defaults"; `parseOrcaYaml`):
`scripts.setup`, `scripts.archive`, `setupAgentStartupPolicy`, `issueCommand`, `defaultTabs`,
`worktree.sharedDirectories`, `environmentRecipes`.

## 2. Schema and validation

**Exists, hand-written and lenient per field.** `parseOrcaYaml` parses with the `yaml` package
(`uniqueKeys: true`, `merge: true`, `maxAliasCount: 100`), then picks out the known keys one by one.

- "Invalid fields are skipped while valid siblings still apply. **Unknown keys do not configure
  additional behavior.**" (`orca-yaml.mdx`). In code, unknown keys are never read and never cause an
  error or a warning.
- "**Invalid YAML or a duplicate mapping key anywhere rejects the whole file.**" A non-mapping root,
  too many alias expansions, or a file over 256 KiB also produce no configuration
  (`orca-yaml.mdx` "Parse failures and limits"; `parseOrcaYaml` returns `null`).
- If no known key is set, the parser returns `null`, the same as "no file". A file that holds
  *only* a plugin section is therefore invisible to Orca.
- There is no JSON Schema for `orca.yaml` and no extension point for one. Settings shows only
  "`orca.yaml` could not be parsed" (`RepositoryHooksYamlStatus.tsx`).

**Consequence for a plugin section:** Orca tolerates it, but a mistake in it disables all of Orca's
repo config without saying which part failed. The plugin would have to validate its own section.

## 3. Can a plugin read it or add to it?

- **Doesn't exist: host API access.** None of the 40+ methods in `plugin-host-api.md` (host API 1.10)
  reads `orca.yaml`, repo files or workspace files. The only file-related methods are
  `files.saveAs` (a save dialog) and `editor.open`. Custom editors get a document's content only for
  files the user opens in them.
- **Doesn't exist: a manifest contribution** for a repo-config section. None of the reserved
  "Planned contribution points" (`taskSources`, `connections`, `agentHarnesses`, `sidebarCards`,
  `skills`, `plugin-manifest.md`) is one either.
- **The nearest overlap, `contributes.vmRecipes`, goes the other way.** A plugin can ship
  environment recipe JSON files, and Orca merges them with `orca.yaml`'s `environmentRecipes`
  (`plugin-manifest.md` VmRecipeContribution; `combineEphemeralVmRecipes` in
  `src/main/ipc/ephemeral-vm/ephemeral-vm-recipe-context.ts`). The plugin adds recipes to Orca; it
  does not read the file.
- **Workaround: read from disk.** A `trusted-worker` worker "runs as you and can read your files"
  (`plugin-authoring.md`). It can take `path` and `hostId` from `project.list` / `workspace.list`
  and read `<path>/orca.yaml` (or its own file) with Node `fs`. This is not a documented or
  capability-gated surface. It is just the worker's own file access.

## 4. A plugin's own committed file: convention

**Doesn't exist (no documented convention).** The Orca docs and plugin guides say nothing about
plugins keeping per-repo config. What Orca itself does in a repo's `.orca/`:

- `.orca/issue-command` is a **local, uncommitted** override ("`.orca/issue-command` is local;
  orca.yaml supplies the tracked project default", `issue-command-file.ts`). When saving it, and
  Git does not already ignore that path, `ensureOrcaDirIgnored` **appends `.orca` to the repo's
  `.gitignore`**.
- `.orca/templates/` holds Markdown document templates that the editor reads through the runtime
  file client (`markdown-document-templates.ts`). These may be committed.
- In plugin folders (not target repos), `.orca/` is generated output (`.orca/types`, `.orca/shots`)
  and development loading skips it (`plugin-authoring.md`).

So `.orca/` has mixed meaning, and Orca may add a blanket `.orca` gitignore rule. A committed
`.orca/sentry.yaml` would then stop showing up for new users who save an issue command, although
files that are already tracked stay tracked. **Unverified:** whether other Orca features also add that
rule. Options outside Orca's namespace (a root-level file such as `.sentry-orca.yaml`, or a section
in `orca.yaml`) don't have this problem. Choosing between them is for #12.

## 5. Worktrees: which checkout supplies the file

**Exists** (`orca-yaml.mdx` "Which checkout supplies the configuration?"). Orca itself is mixed:

| Config | Read from |
| --- | --- |
| Setup script, startup policy, `defaultTabs` | the **new worktree's** `orca.yaml` (the ref being checked out, read with `git show <ref>:orca.yaml` at create time, `readOrcaYamlAtRef`) |
| Shared directories, archive script, issue command, recipes for create | the **primary checkout's** `orca.yaml` |

`orca.yaml` is a tracked file, so every worktree has its own copy, which may be from a different
branch. A plugin reading from disk has to pick the same way: the primary checkout (`project.list`
`path`) for project-wide settings, or a workspace's `path` for branch-specific ones.

## 6. SSH and other hosts

- **Orca's own handling:** for an `ssh:` repo, the desktop runtime does not read hooks ("an `ssh:`
  repo is not served here ... neither reports hooks", `runtime-repository-hooks-commands.ts`
  `readRepoHooks`). The remote side reads them. **Unverified:** the exact remote code path. The
  `orca-yaml.mdx` reference only covers local Git worktrees.
- **For a plugin:** "The worker always runs on the desktop machine, even when the agent does not: a
  workspace on an SSH host or a `runtime:<environment>` host ..." (`plugin-authoring.md`).
  `project.list` / `workspace.list` give a remote `path` with `hostId: "ssh:…"` or `"runtime:…"`,
  which is not on the worker's disk. Reading a committed file there would take a workaround:
  shelling out to `ssh` (the worker keeps `SSH_AUTH_SOCK`), or `terminal.create` + `terminal.read` to
  `cat` it. Both are fragile and **unverified**. WSL paths (`\\wsl.localhost\…`) are probably
  readable from Windows, but that is **unverified**.

## 7. Reload on change

- **Orca doesn't watch `orca.yaml`.** `loadHooks` does an `existsSync` + `readFileSync` on every
  call, with no cache. I found no file watcher for it. Orca reads it when it needs it (worktree
  create/setup, archive, shared directories, issue command, recipe resolution, the Settings view).
  The docs say: "These defaults are applied during creation; they do not synchronize existing tabs
  or files."
- **For a plugin:** no host event fires on repo file changes (the events are `workspace.created`,
  `workspace.removed`, `workspace.changed`, `agent.status.changed` and `editor.typography.changed`).
  A worker would re-read on demand, or use `fs.watch` on local paths. A watcher only helps while the
  worker is alive (5-minute idle reap unless it has `statusBarItems` or `hooks`, see the
  capabilities note §3), and it does nothing for SSH paths.

---

## Facts for #12

1. `orca.yaml` (repo root, committed) is the only repo-level Orca config file. Orca owns it, and
   plugins have no API to read it or register a section.
2. A `sentry:` key would be ignored by Orca, but one syntax error or duplicate key in it disables
   all of Orca's repo config.
3. A repo's `.orca/` is Orca's local, gitignore-prone space and a poor fit for committed plugin
   config.
4. Whatever file is chosen, the worker reads it from disk: local projects only, its own re-read or
   watch logic, and its own validation. SSH-hosted repos need a workaround or a fallback to
   plugin `storage` / `settings`.

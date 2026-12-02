# How can the worker detect that a worktree's branch was merged?

Research for [#8](https://github.com/frankgraave/orca-sentry/issues/8), map [#1](https://github.com/frankgraave/orca-sentry/issues/1).
Builds on [What can an Orca plugin do?](https://github.com/frankgraave/orca-sentry/blob/research/orca-plugin-capabilities/research/orca-plugin-capabilities.md) (#2).

**Sources and version.** Orca source checkout `~/orca/orca` at commit `85129d9c` (2026-12-02), host
API 1.10. Installed CLIs: `orca 1.4.284`, `gh 2.106.0`, `git 2.56.1`; `glab` is **not installed**
on this machine, so `glab` claims come from Orca's source and GitLab's docs, not a run. Orca paths
below are relative to the Orca checkout. Web sources are linked inline.

This document lays out options. It does not pick one; that is for the grilling ticket (#9).

Labels: **Verified** = I ran it or read it in source/docs. **Unverified** = plausible, not run or
not found in a primary source.

---

## TL;DR

| Signal | Detects squash/rebase? | Forges | Needs | Cost per poll | Main risk |
| --- | --- | --- | --- | --- | --- |
| A. git only (fetch + tree proof) | Yes, via `merge-tree` tree comparison (+ `git cherry` for rebase) | Any | `git`, a local clone, network auth for `fetch` | 1 fetch per repo (not per worktree) + a few local git calls per branch | False negative when the default branch later edits the same lines or reverts; "merged" means "changes are in main", not "a PR was merged" |
| B. `gh` / `glab` CLI | Yes (forge says `MERGED`) | GitHub / GitLab only | CLI on `PATH`, user logged in | 1 API call per branch (GraphQL for `gh pr list`) | CLI missing or not logged in; shares the user's quota with Orca |
| C. Forge REST API directly | Yes | GitHub, GitLab, Bitbucket | A token the **plugin** holds (Orca's tokens are not reachable) | 1 call per branch; GitHub 304s are free | Asking the user for yet another token |
| D. `orca worktree ps --json` | Yes, for GitHub only (Orca's cached PR state) | GitHub only | `orca` CLI reachable from the worker (untested) | 1 local CLI call for all worktrees, no network | Undocumented for plugins, cache freshness unknown, gone once the worktree is removed |

- **No signal survives worktree removal on its own.** `workspace.removed` carries no branch, so the
  plugin must record repo path, remote and branch (and ideally the head SHA) when it links issues.
  After removal, A (against the main checkout), B and C still work; D does not.
- **Orca itself already solves this problem** for its "merged" workspace-cleanup rule, using a
  forge-reported merged PR *or* a git-only proof. Its git proof is a good template for option A.

---

## 1. Git only

### What Orca does (Verified, source)

Orca's own "is this branch merged" proof is in `src/shared/git/branches/git-branch-cleanup.ts`
(`branchHasNoUnmergedChangesOnAnyTarget`), used by workspace cleanup through
`src/main/git/refs/resolution/local-branch-merge-proof.ts`. For each target ref
(`branch.<name>.base`, `refs/remotes/origin/HEAD`, `HEAD`, see `getBranchCleanupTargetRefs`):

1. `git merge-base <target> refs/heads/<branch>`; no merge base means no proof.
2. If the branch has no file changes vs. the merge base, require `git merge-base --is-ancestor`
   ("An unchanged tree does not prove empty or reverted commits were merged").
3. **Tree proof:** `git merge-tree --write-tree <target> <branch>`; if the resulting tree equals the
   target's tree, the branch adds nothing to the target, so it is merged (covers plain merges,
   squash merges and rebase merges in one check).
4. If the branch itself has merge commits: look for a squash commit on the target with the same
   `git patch-id --stable` as the branch's net diff, then confirm with the tree proof.
5. Otherwise `git cherry <target> <branch>`: merged if every line starts with `-`.

`src/main/source-control/merged-review-head-equivalence.ts` notes the `merge-tree --write-tree`
fallback for "Git < 2.38" (a `diff-tree` comparison). The cleanup path runs offline
(`offlineGitEnv`, `workspace-cleanup-merge-evidence.ts`: "Offline: local refs and the cached PR
only, so a stale cache can miss a merge but never invent one"); the branch-delete path can
`fetch` stale remote targets first (`branchHasNoUnmergedChangesWithLazyTargetRefresh`).

Orca treats a git-proved squash/rebase as a merge even without a PR:
`getWorkspaceCleanupMergeReasons` in `src/shared/workspace-cleanup/workspace-cleanup.ts`
("A Git-proved squash or rebase is a merge even when no review was cached for the branch").

### Primary docs

- `git cherry`: "The equivalence test is based on the diff, after removing whitespace and line
  numbers. git-cherry therefore detects when commits have been 'copied' by means of
  git-cherry-pick, git-am or git-rebase." `-` = has an equivalent upstream, `+` = does not.
  ([git-cherry](https://git-scm.com/docs/git-cherry))
- `git merge-tree --write-tree`: first output line is the toplevel tree OID; exit 0 on a clean
  merge, 1 on conflicts. ([git-merge-tree](https://git-scm.com/docs/git-merge-tree))

### Experiment (Verified, git 2.56.1, throwaway repo)

| Scenario | `--is-ancestor` | `git cherry` | `merge-tree` tree == main tree |
| --- | --- | --- | --- |
| Rebase-merged (commits cherry-picked onto main) | no | `- -` (merged) | **yes** |
| Squash-merged, then an unrelated later edit on main | no | `+ +` (not detected) | **yes** |
| Squash-merged, then main edits the **same lines** | no | `+ +` | **no** (false negative) |
| Squash-merged, then reverted on main | no | `+ +` | no (arguably correct) |
| Squash-merged, branch got one more commit afterwards | no | `- +` | no (correct: unmerged work) |
| Never merged | no | `+` | no |

So: `--is-ancestor` alone only catches true merge commits/fast-forwards. `git cherry` catches rebase
merges but **not** squash merges. The `merge-tree` tree comparison catches both, until the default
branch touches the same lines again.

### Reliability

- **False negatives:** squash/rebase merge followed by later conflicting edits on the default
  branch (the window is "time between merge and our next poll", so short polling helps); shallow
  clones or no merge base; the branch on the remote got fixup commits (e.g. GitHub suggestion
  commits) that the local branch lacks. Compare `origin/<branch>` if it still exists, or the local
  branch if it does not, and record the head SHA at link time.
- **False positives:** the branch's changes already landed on the default branch another way (a
  different PR with identical changes); a branch with no changes (Orca guards this with
  `--is-ancestor`). Also, "merged into main" is not the same as "a PR was merged": a direct push of
  the same change counts. For "resolved in next release" this is probably the right meaning anyway.
- **Remote branch deleted** (GitHub "delete branch on merge"): a hint, not proof (a branch can be
  deleted without merging). `git fetch --prune` drops `origin/<branch>`; the local branch remains,
  and the tree proof can still run against it.
- **Default branch name:** `git symbolic-ref refs/remotes/origin/HEAD` (what Orca uses) can be unset
  or stale in clones; `git remote set-head origin --auto` refreshes it (network call).
- **Environment:** the worker gets `GIT_TERMINAL_PROMPT=0` and keeps `SSH_AUTH_SOCK` and credential
  helpers, so `git fetch` works where the user's git already works non-interactively
  (`docs/reference/plugin-authoring.md`, worker environment). **SSH-host workspaces**
  (`workspace.list` returns `hostId`) live on another machine; the worker cannot run git on that
  path locally. Unverified how to handle them; probably out of scope for v1.
- **Side effect:** `git fetch` in the user's repo updates their remote-tracking refs. Fetching only
  the default branch (`git fetch origin <default>`) keeps this small. `merge-tree --write-tree`
  writes tree objects; Orca quarantines them (`createLocalGitObjectQuarantine`). Unquarantined they
  are only loose objects that `git gc` prunes, but it is still a write into the user's repo.

## 2. Forge CLIs on PATH (`gh`, `glab`)

### Commands

- GitHub, by branch (Verified, `gh pr list --help`, gh 2.106.0):
  `gh pr list --repo <owner/repo> --head <branch> --state all --json number,state,mergedAt,headRefOid`.
  `--state` accepts `open|closed|merged|all`. `--head` does **not** support `<owner>:<branch>`, so
  forks with the same branch name can collide. Orca uses exactly this as a fallback
  (`src/main/github/client/lookup/pr-branch-lookup.ts`, `getFallbackPRListForBranch`) and notes
  it spends **GraphQL** budget (`assertRateLimitBudget('graphql', …)`).
- GitHub by number once known: `gh pr view <n> --json state,mergedAt` (Orca: `pr-number-lookup.ts`).
- GitHub push-based, **preview**: `gh event listen --resource <PR URL> --event
  com.github.pull_request.state.changed.v1` fires when a PR is "merged, closed, reopened…". Its help
  says: "a preview, available on `github.com` to accounts enabled for event subscriptions",
  subscriptions "expire after 24 hours", "each account can have a limited number", events during a
  disconnect are lost, not on GHES. **Unverified:** not run (it creates a subscription on the
  account). Not a dependable base for a catalog plugin today, but worth watching.
- GitLab (from Orca's source, `glab` not installed here): Orca calls `glab mr view <iid> --output
  json` and `glab api projects/<id>/merge_requests…` (`src/main/gitlab/merge-requests/merge-request-lookup.ts`).
  A by-branch equivalent is `glab api "projects/:id/merge_requests?source_branch=<b>&state=merged"`
  (endpoint per GitLab docs, below). **Unverified:** exact `glab mr list` flags.

### Auth reuse

The worker's environment **withholds tokens** (`GH_TOKEN`, `GITHUB_TOKEN` etc. are not passed;
`plugin-authoring.md`: "tokens, shell-rc variables and display variables … are withheld") but
**keeps `HOME`**. So `gh` reads its own stored login (`~/.config/gh` or the OS keyring; this machine:
`gh auth status` shows "Logged in … (keyring)"). Users who authenticate `gh` only via an env var
in their shell rc would appear logged out to the worker. **Unverified:** not run from inside a
worker.

### Availability for a catalog plugin

- Orca's own GitHub integration is built on `gh` (`src/main/github/**` calls `ghExecFileAsync`;
  token resolution in `src/main/github/accounts/gh-account-token.ts`), and GitLab on `glab`. So an
  Orca user who sees PR info in Orca almost certainly has `gh` (or `glab`) installed and logged in.
  Users without them see no PR info in Orca either.
- `PATH`: the worker keeps "`PATH` … from Orca's launch environment". Orca probes the login shell
  to fix GUI-launch `PATH` (`src/main/startup/shell-environment/hydrate-shell-path.ts`).
  **Unverified** whether the worker gets the hydrated or the raw launch `PATH`; a raw macOS GUI
  `PATH` would not contain `/opt/homebrew/bin/gh`. The worker should probe common locations or let
  the user set the path.
- Bitbucket, Azure DevOps, Gitea: no common CLI; Orca uses its own credential store for Bitbucket
  (`src/main/bitbucket/credential-store.ts`).

## 3. Forge REST APIs directly

### Credentials

- **Orca's tokens are not reachable through the host API.** `secrets.get/set` read the *plugin's
  own* encrypted file (`docs/reference/plugin-host-api.md`, `secrets:own`), and no host method returns
  forge credentials or PR data. Orca's GitHub token lives inside `gh`, Bitbucket's in Orca's own
  encrypted store (`src/main/credentials/`, `src/main/bitbucket/credential-store.ts`).
- Options: (a) borrow `gh auth token` / `glab` config via the CLI (then you depend on the CLI anyway,
  see §2); (b) ask the user for a forge token stored in plugin `secrets` (another Connection to
  build, on top of Sentry's); (c) unauthenticated GitHub calls for public repos only (60 req/h).
- Reading another program's credential files directly (the worker can read the user's files) is
  possible but out of bounds for a catalog plugin.

### Endpoints

- **GitHub** ([Pulls API](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests)):
  `GET /repos/{owner}/{repo}/pulls?head={owner}:{branch}&state=all`; `head` is "in the format of
  user:ref-name or organization:ref-name" (handles forks, unlike `gh pr list --head`). The PR object
  has `merged_at` (null when not merged). `GET /repos/{o}/{r}/pulls/{n}/merge` returns 204 if merged,
  404 if not. Orca uses the `pulls?head=` form via `gh api` with ETag revalidation
  (`pr-branch-lookup.ts`, `src/main/github/api/github-rest-revalidation.ts`).
- **GitHub by commit** ([Commits API](https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit)):
  `GET /repos/{o}/{r}/commits/{sha}/pulls` "Lists the merged pull request that introduced the commit";
  works with a SHA recorded at link time, even after the branch is deleted or renamed.
- **GitLab** ([Merge requests API](https://docs.gitlab.com/api/merge_requests/)):
  `GET /projects/:id/merge_requests?source_branch=<b>&state=merged`; the MR object has `merged_at`,
  `merge_commit_sha`, `squash_commit_sha`.
- **Bitbucket Cloud**: `GET /repositories/{workspace}/{repo}/pullrequests?q=source.branch.name="<b>"`
  with states `OPEN|MERGED|DECLINED|SUPERSEDED`, as Orca calls it (`src/main/bitbucket/client.ts`).
  **Unverified** against Atlassian's docs (their page did not render for me).

## 4. Does Orca itself know PR state per worktree?

**Yes, for GitHub, and the CLI exposes it.** (Verified, source + CLI run.)

- Orca keeps a GitHub PR cache keyed by repo + branch (`store.getGitHubCache().pr`, read with
  `readWorkspaceReviewPR` in `src/shared/sidebar-list/feed-facts/workspace-review-facts.ts`).
  `PRState = 'open' | 'closed' | 'merged' | 'draft'` (`src/shared/github/pull-requests/pull-request-types.ts`).
- **`orca worktree ps --json`** returns, per worktree, `linkedPR: { number, state, title?, url?,
  checksStatus? } | null`, filled from that cache, or `state: 'unknown'` when only a linked number is
  known (`src/main/runtime/workspaces/process-listing/runtime-worktree-ps-summaries.ts`,
  `src/shared/worktree/catalog/runtime-worktree-contracts.ts`, `UNCACHED_LINKED_PR_STATE`). Rows
  also carry `branch`, `path`, `repoId`, `hostId`.
- `orca worktree list --json` has `linkedPR` only as a number (or null), plus `linkedGitLabMR`,
  `linkedBitbucketPR` etc.; no state. (Verified, run.)
- GitLab/Bitbucket/Azure/Gitea review state is not in the `ps` row; only GitHub's cache is read.
- `orca workspace cleanup preview --json` evaluates the "merged" rule (forge PR **or** git proof)
  and "removes nothing", but only for projects with cleanup rules enabled (default: all rules off,
  `src/shared/workspace-cleanup/workspace-cleanup-policy.ts`). **Unverified:** output shape; not run.
- **Not in the host API.** `workspace.list` gives `id, kind, name, project, projectId, path, branch,
  hostId, status`; no PR field (`docs/reference/plugin-host-api.md`).

Caveats for using the CLI from the worker:

- Outside the plugin capability model; **untested** from a worker (see #2 research §10). The worker
  keeps `ORCA_USER_DATA_PATH` so the CLI can reach the app; the binary here is
  `/Applications/Orca.app/Contents/Resources/bin/orca`, which may not be on the worker's `PATH`.
- **Freshness unknown.** The cache is filled by Orca's own lookups, which are paced: 60 s for the
  active (selected) branch, 15 min for branches with no review, a cap of 8 "active" branches
  (`src/main/source-control/hosted-review-refresh-pacing.ts`). I did not find a guarantee that a PR on
  a background worktree is refreshed on a fixed schedule. A merged PR on a worktree nobody looks at
  may stay `open` in the cache for an unknown time. (Orca's cleanup comment: "a stale cache can miss a
  merge but never invent one".)
- The row disappears when the worktree is removed.
- Its CLI JSON is not a documented plugin contract and can change between Orca releases.

## 5. Worktree removed before the merge

- `workspace.removed` payload is `{ workspaceId, workspaceListId?, kind, path }`: **no branch, no
  repo** (`plugin-host-api.md`, Events). The plugin must store, at link time, everything it needs to
  keep checking: project id, main repo path, remote URL, branch name, head SHA.
- Branch fate: `orca worktree rm` "keeps the local branch" on current hosts; `--delete-branch` only
  deletes "branches whose changes Orca can prove are already merged" (`orca worktree rm --help`).
  Cleanup policy: "merged branches are deleted, unmerged ones kept"
  (`workspace-cleanup-policy.ts`). The remote branch is untouched either way.
- Per signal after removal:
  - A (git): run in the project's main checkout (from `workspace.list` / stored path) against the
    local branch if kept, else `origin/<branch>`, else the stored head SHA (`git cat-file -e` first;
    objects may be pruned eventually).
  - B/C (forge): unaffected; key by repo + branch, or by stored head SHA (GitHub commits→pulls).
  - D (`orca worktree ps`): **gone**.
- Policy question for grilling: keep polling a removed worktree's branch until merged or a timeout,
  or drop the link? Orca's "merged" cleanup rule can itself remove a worktree right after its PR
  merges, so a removal can be the *first* thing the plugin sees of a merge.

## 6. Cost at a polling interval

Assume N linked worktrees across R repos, polled every T minutes.

| Signal | Network per poll | Rate limit | Notes |
| --- | --- | --- | --- |
| A. git | R fetches (one per repo, default branch only) | None from forge APIs; git hosting may throttle very frequent fetches (unverified) | Local `merge-tree`/`cherry` per branch: cheap (ms) on normal repos |
| B. `gh pr list` | N GraphQL calls | GitHub: 5,000/h per user ([rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)), **shared with Orca** (Orca: "PR refresh and hosted-review RPC spend one API quota", `hosted-review-refresh-pacing.ts`) | Process spawn per call. 20 worktrees every 5 min = 240 calls/h |
| B/C. REST with ETag | N calls, 304 when unchanged | "Making a conditional request does not count against your primary rate limit if a `304` response is returned" ([best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)) | Effectively free while nothing changes; `gh api -i` exposes ETag headers (Orca does this) |
| C. GitLab REST | N calls | GitLab.com: 2,000 requests/min per user today ([GitLab.com rate limits](https://docs.gitlab.com/user/gitlab_com/rate_limits/)) | Not a concern at this scale |
| D. `orca worktree ps` | 0 (local) | none | One process spawn for all worktrees; costs nothing, but only as fresh as Orca's cache |
| `gh event listen` | 1 long-lived stream per PR | Limited subscriptions per account, 24 h expiry | Preview only |

GitHub's guidance: poll "only as often as you need to, on a fixed schedule" and honour
`x-poll-interval` (best-practices page). Since "resolved in next release" only has to be set before
the next release, a slow interval (5–15 min) is enough for any signal. Worker keep-alive past the
5-minute idle reap needs a status bar item or a hook (#2 research, TL;DR item 8).

## Combinations worth considering

- **D then A:** read Orca's cache first (free); fall back to the git proof for non-GitHub forges, for
  stale cache, and after the worktree is removed. No new credentials.
- **A only:** forge-agnostic, no credentials beyond what `git fetch` already uses; meaning is
  "changes are in the default branch".
- **B (+ A fallback):** most accurate "a PR was merged" for GitHub/GitLab users, costs API quota
  shared with Orca, depends on the CLI on `PATH`.
- **C with a plugin-held token:** most robust contract, but one more Connection for the user to set up.

## Not verified

- Running `gh`, `git fetch` or `orca` from inside an actual plugin worker (environment, `PATH`).
- How often Orca refreshes cached PR state for worktrees that are not selected.
- `glab` commands (not installed); Bitbucket query syntax against Atlassian's docs.
- `gh event listen` (not run; preview, creates an account subscription).
- `orca workspace cleanup preview --json` output shape.
- Handling of SSH-host and WSL workspaces.

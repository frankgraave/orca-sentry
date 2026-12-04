# orca-sentry

An Orca plugin that brings Sentry errors into Orca, so people and agents can go from a Sentry issue to a fix in a worktree and back.

## Language

**Connection**:
One authenticated link from an Orca host to one Sentry organisation on sentry.io. A host can have several.
_Avoid_: Account, integration, instance

**Repo mapping**:
The association between an Orca repo and the Sentry project(s) whose issues belong to it, under one Connection. An Orca repo has at most one Repo mapping.
_Avoid_: Project link, binding

**Sentry issue**:
A group of similar error events in Sentry, as Sentry defines it. Always qualified as "Sentry issue" to avoid confusion with GitHub/Linear/Jira issues.
_Avoid_: Error, bug, ticket

**Linked issue**:
A Sentry issue attached to a worktree as the thing that worktree is fixing. A worktree can have several Linked issues, and a Sentry issue can be linked to several worktrees. Only Sentry issues from the worktree repo's own Repo mapping can be linked.
_Avoid_: Tracked issue, assigned issue

**Regression**:
A Sentry issue that reappears after it was marked resolved.
_Avoid_: Reopen, recurrence

**On-merge action**:
The per-repo choice of what happens to a worktree's unresolved Linked issues when that worktree's branch is merged: resolve them in the next release, resolve them now, or nothing.
_Avoid_: Auto-resolve, merge hook

**Shown worktree**:
The last focused worktree (or folder workspace) inside the shown repo. It stays when focus goes nowhere or to a repo without a Repo mapping, and is gone (with no fallback) when that worktree is removed. Link, Unlink, Open file and the Linked tab act on it.
_Avoid_: Current worktree, active worktree

**Linked poll**:
The worker's regular fetch of every Linked issue's state, across all worktrees, one request per Connection. It feeds the Linked tab and the Regression warning.
_Avoid_: Linked refresh, sync

**Regression warning**:
The signal that a Linked issue had a Regression after it was linked and after it was last acknowledged. Opening the Sentry issue acknowledges it on every link; unlinking ends it for that link.
_Avoid_: Regression alert, reopen notice

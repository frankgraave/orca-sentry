// Focus (spec §6.1): the shown repo is the last focused repo with a Repo mapping, and the shown
// worktree the last focused worktree (or folder workspace) inside it.
import type { OrcaWorkerApi } from 'orca/worker'

type Workspace = { id: string; name: string; projectId?: string | null; hostId: string | null; path: string }

/** The worktree the Sentry panel follows (§6.1), or null. */
export type ShownWorktree = { id: string; name: string; hostId: string; path: string } | null

export type Shown = {
  repo: { projectId: string; name: string } | null
  worktree: ShownWorktree
}

/** Tracks focus; `onShownRepoChanged` runs (and is awaited) when the shown repo becomes another repo. */
export function createFocus(
  orca: OrcaWorkerApi,
  isMapped: (projectId: string) => Promise<boolean>,
  onShownRepoChanged: () => Promise<void> | void
) {
  const shown: Shown = { repo: null, worktree: null }
  let focusedId: string | undefined

  async function workspaceOf(id: string): Promise<Workspace | undefined> {
    try {
      const { workspaces } = await orca.host.call('workspace.list', {})
      return (workspaces as Workspace[]).find((w) => w.id === id)
    } catch {
      return undefined
    }
  }

  async function repoName(projectId: string): Promise<string> {
    try {
      const { projects } = await orca.host.call('project.list', {})
      return projects.find((p) => p.id === projectId)?.name ?? projectId
    } catch {
      return projectId
    }
  }

  /** Makes the focused workspace's repo the shown repo when it has a Repo mapping. */
  async function showFocused(): Promise<boolean> {
    if (!focusedId) return false
    const workspace = await workspaceOf(focusedId)
    const projectId = workspace?.projectId
    if (!workspace || !projectId || !(await isMapped(projectId))) return false
    const changed = shown.repo?.projectId !== projectId
    if (changed) shown.repo = { projectId, name: await repoName(projectId) }
    shown.worktree = { id: workspace.id, name: workspace.name, hostId: workspace.hostId ?? 'local', path: workspace.path }
    return changed
  }

  async function focused(workspaceId: string | undefined): Promise<void> {
    // The event also fires when the focused workspace's terminals change (§6.1).
    if (workspaceId === focusedId) return
    focusedId = workspaceId
    if (await showFocused()) await onShownRepoChanged()
  }

  orca.events.on('workspace.changed', ({ context }) => focused(context?.workspaceId))
  orca.events.on('workspace.removed', ({ workspaceId, workspaceListId }) => {
    // The event's id and the one `workspace.list` gives (`workspaceListId`) can differ.
    const removed = (id: string | undefined) => id !== undefined && (id === workspaceId || id === workspaceListId)
    // No fallback to the repo's root checkout (§6.1).
    if (removed(shown.worktree?.id)) shown.worktree = null
    // A removed workspace can't be shown again by a later recheck.
    if (removed(focusedId)) focusedId = undefined
  })

  return {
    shown,
    /** After Repo mappings or Connections change: the focused repo shows once it is mapped, and a
     *  shown repo that lost its Repo mapping is no longer shown (§6.1). */
    async recheck(): Promise<void> {
      let changed = await showFocused()
      if (!changed && shown.repo && !(await isMapped(shown.repo.projectId))) {
        shown.repo = null
        shown.worktree = null
        changed = true
      }
      if (changed) await onShownRepoChanged()
    }
  }
}

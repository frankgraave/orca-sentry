// Focus (spec §6.1): the shown repo is the last focused repo with a Repo mapping, and the shown
// worktree the last focused worktree (or folder workspace) inside it.
import type { OrcaWorkerApi } from 'orca/worker'

type Workspace = { id: string; name: string; projectId?: string | null; hostId: string | null }

export type Shown = {
  repo: { projectId: string; name: string } | null
  worktree: { id: string; name: string; hostId: string } | null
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

  async function focused(workspaceId: string | undefined): Promise<void> {
    // The event also fires when the focused workspace's terminals change (§6.1).
    if (workspaceId === focusedId) return
    focusedId = workspaceId
    if (!workspaceId) return
    const workspace = await workspaceOf(workspaceId)
    const projectId = workspace?.projectId
    if (!workspace || !projectId || !(await isMapped(projectId))) return
    const changed = shown.repo?.projectId !== projectId
    if (changed) shown.repo = { projectId, name: await repoName(projectId) }
    shown.worktree = { id: workspace.id, name: workspace.name, hostId: workspace.hostId ?? 'local' }
    if (changed) await onShownRepoChanged()
  }

  orca.events.on('workspace.changed', ({ context }) => focused(context?.workspaceId))
  orca.events.on('workspace.removed', ({ workspaceId }) => {
    // No fallback to the repo's root checkout (§6.1).
    if (shown.worktree?.id === workspaceId) shown.worktree = null
  })

  return { shown }
}

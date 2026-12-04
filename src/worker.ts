// The plugin's worker (spec §3.2). It holds the plugin's state, makes every Sentry, git and storage
// call, and runs all polling. Orca starts it when the plugin is enabled and keeps it running,
// because the manifest declares a status bar item. Orca transpiles this file when it loads.
import type { PanelScreen, Refused } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { createConnections } from './connections'
import { createFocus } from './focus'
import { createRepoMapping } from './repo-mapping'
import './protocol'
import { showPanel } from './show-panel'

const STATUS_BAR_ITEM = 'sentry'
const STATUS_BAR_COMMAND = 'sentry.openFromStatusBar'
const BASE_TOOLTIP = 'Sentry: open a worktree in a repo that uses Sentry'
const PANEL_HINT = 'Open the Sentry panel in the right sidebar'
const TOKEN_REJECTED = 'Sentry: token rejected'
/** How long a pending target waits for the panel (§6.7). */
const TARGET_TTL_MS = 5 * 60 * 1000

let stop: (() => void) | undefined

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const connections = createConnections(orca)
  const repos = createRepoMapping(orca, connections.load)
  /** Automatic mapping for unmapped repos (§5.1), then the panel lists them again. */
  const scanRepos = async () => {
    await repos.scan()
    orca.panels.post('repos.changed', {})
  }
  /** Signal 1 (§6.7): a Connection is Rejected. */
  let tokenRejected = false
  // The status bar click target (§6.7): kept until the panel takes it or it expires. `hinted` is
  // set when the panel couldn't be shown, so the tooltip says where it is.
  let pending: { target: PanelScreen; timer: ReturnType<typeof setTimeout>; hinted: boolean } | null = null

  /** Draws the status bar item from the active signals, most urgent first (§6.7). */
  const drawStatusBar = () => {
    // The base text, the shown repo's Inbox count, is `–` while there is no shown repo (§6.7).
    const base = '–'
    const tooltip = [tokenRejected && TOKEN_REJECTED, BASE_TOOLTIP, pending?.hinted && PANEL_HINT]
    return orca.host.call('statusBar.update', {
      id: STATUS_BAR_ITEM,
      ...(tokenRejected
        ? { text: `${TOKEN_REJECTED} · ${base}`, icon: 'error' as const, tone: 'danger' as const }
        : { text: base, icon: 'bug' as const, tone: 'neutral' as const }),
      tooltip: tooltip.filter(Boolean).join('\n')
    })
  }

  const readTokenRejected = async () => {
    tokenRejected = (await connections.load()).some((c) => c.status === 'Rejected')
  }

  const clearPending = async (): Promise<void> => {
    if (!pending) return
    const { timer, hinted } = pending
    pending = null
    clearTimeout(timer)
    if (hinted) await drawStatusBar()
  }
  stop = () => void clearPending()

  const focus = createFocus(orca, async (projectId) => (await repos.mappingOf(projectId)) !== undefined, () => {})
  orca.panels.handle('inbox.get', () => ({
    shownRepo: focus.shown.repo,
    shownWorktree: focus.shown.worktree && { id: focus.shown.worktree.id, name: focus.shown.worktree.name }
  }))

  orca.panels.handle('panel.takeTarget', async () => {
    const target = pending?.target ?? null
    await clearPending()
    return { target }
  })

  orca.panels.handle('repos.scan', async () => {
    await scanRepos()
    return { ok: true as const }
  })
  orca.panels.handle('repos.list', async () => ({ repos: await repos.list() }))
  orca.panels.handle('repos.projects', ({ connectionId }) => repos.projects(connectionId))
  /** Runs a repo change; when it went through, the panel lists the repos again. */
  const afterRepoChange =
    <I,>(change: (input: I) => Promise<{ ok: true } | Refused>) =>
    async (input: I) => {
      const result = await change(input)
      if (result.ok) orca.panels.post('repos.changed', {})
      return result
    }
  type RepoInput = { projectId: string }
  type RepoConnectionInput = { projectId: string; connectionId: string }
  orca.panels.handle('repos.confirm', afterRepoChange(({ projectId, connectionId }: RepoConnectionInput) => repos.confirm(projectId, connectionId)))
  orca.panels.handle('repos.pick', afterRepoChange(({ projectId, connectionId }: RepoConnectionInput) => repos.pick(projectId, connectionId)))
  orca.panels.handle(
    'repos.map',
    afterRepoChange(({ projectId, connectionId, projectIds }: RepoConnectionInput & { projectIds: string[] }) =>
      repos.map(projectId, connectionId, projectIds)
    )
  )
  orca.panels.handle('repos.detectAgain', afterRepoChange(({ projectId }: RepoInput) => repos.detectAgain(projectId)))
  orca.panels.handle('repos.markNotUsingSentry', afterRepoChange(({ projectId }: RepoInput) => repos.markNotUsingSentry(projectId)))
  orca.panels.handle(
    'repos.unmarkNotUsingSentry',
    afterRepoChange(async ({ projectId }: RepoInput) => {
      const result = await repos.unmarkNotUsingSentry(projectId)
      // Unmarking runs detection for the repo (§5.3).
      if (result.ok) void scanRepos()
      return result
    })
  )

  orca.panels.handle('connections.list', async () => ({ connections: await connections.views() }))
  orca.panels.handle('connections.orgs', ({ token }) => connections.orgs(token))
  orca.panels.handle('connections.removal', async ({ id }) => ({
    ...connections.removal(id),
    repoMappings: await repos.countFor(id)
  }))

  /** Runs a Connection change; when it went through, redraws the status bar and tells the panel. */
  const afterConnectionChange =
    <I, O extends { ok: boolean }>(change: (input: I) => Promise<O>) =>
    async (input: I): Promise<O> => {
      const result = await change(input)
      if (result.ok) {
        await readTokenRejected()
        await drawStatusBar()
        orca.panels.post('connections.changed', {})
      }
      return result
    }
  /** Add and Replace token re-run automatic mapping when they go through (§4.1 step 7, §4.3). */
  const thenScan =
    <I, O extends { ok: boolean }>(change: (input: I) => Promise<O>) =>
    async (input: I): Promise<O> => {
      const result = await change(input)
      if (result.ok) void scanRepos()
      return result
    }
  orca.panels.handle(
    'connections.add',
    thenScan(
      afterConnectionChange(({ token, org, name }: { token: string; org: string; name: string }) =>
        connections.add(token, org, name)
      )
    )
  )
  orca.panels.handle(
    'connections.replaceToken',
    thenScan(
      afterConnectionChange(({ id, token }: { id: string; token: string }) => connections.replaceToken(id, token))
    )
  )
  orca.panels.handle(
    'connections.rename',
    afterConnectionChange(({ id, name }: { id: string; name: string }) => connections.rename(id, name))
  )
  orca.panels.handle(
    'connections.remove',
    afterConnectionChange(async ({ id }: { id: string }) => {
      // The Connection goes first, so a scan running meanwhile can't map a repo to it again (§4.4).
      const result = await connections.remove(id)
      await repos.removeConnection(id)
      // Repos a removed suggestion leaves Not mapped get scanned again (§5.1).
      void scanRepos()
      return result
    })
  )

  orca.commands.register(STATUS_BAR_COMMAND, async () => {
    await clearPending()
    const target: PanelScreen = tokenRejected
      ? { screen: 'settings', tab: 'connections' }
      : { screen: 'inbox' }
    const mine = { target, timer: setTimeout(() => void clearPending(), TARGET_TTL_MS), hinted: false }
    pending = mine
    orca.panels.post('panel.targetPending', {})
    const failure = await showPanel()
    if (failure === null) return
    orca.log(failure)
    if (pending === mine) {
      mine.hinted = true
      await drawStatusBar()
    }
  })

  await readTokenRejected()
  await drawStatusBar()
  await repos.forgetRemovedRepos()
  void scanRepos()
}

export function deactivate(): void {
  stop?.()
}

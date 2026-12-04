// The plugin's worker (spec §3.2). It holds the plugin's state, makes every Sentry, git and storage
// call, and runs all polling. Orca starts it when the plugin is enabled and keeps it running,
// because the manifest declares a status bar item. Orca transpiles this file when it loads.
import type { FixAgent, PanelScreen, Refused } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { startAgentSocket } from './agent-socket'
import { createAgentTools } from './agent-tools'
import { createConnections } from './connections'
import { createFixSettings } from './fix-settings'
import { createFocus } from './focus'
import { createInbox } from './inbox'
import { createIssues } from './issue'
import { createLinked } from './linked'
import { createLinks, type Mapping } from './links'
import { createOnMerge } from './on-merge'
import type { OnMergeSignal } from './on-merge-run'
import { createRepoMapping, type Unlinking } from './repo-mapping'
import './protocol'
import { createSentryClient } from './sentry-client'
import { showPanel } from './show-panel'
import { createSkips } from './skips'

const STATUS_BAR_ITEM = 'sentry'
const STATUS_BAR_COMMAND = 'sentry.openFromStatusBar'
const BASE_TOOLTIP = 'Sentry: open a worktree in a repo that uses Sentry'
const PANEL_HINT = 'Open the Sentry panel in the right sidebar'
const TOKEN_REJECTED = 'Sentry: token rejected'
/** How long a pending target waits for the panel (§6.7). */
const TARGET_TTL_MS = 5 * 60 * 1000
/** The Inbox and Mine poll interval (§6.2). */
const POLL_MS = 60_000
/** The Linked poll interval (§6.2). */
const LINKED_POLL_MS = 2 * 60_000
/** The merge check interval, with the reconcile and the `project.list` comparison (§9.6). */
const MERGE_CHECK_MS = 10 * 60_000

let stop: (() => Promise<void>) | undefined

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const connections = createConnections(orca)
  /** What a Repo mapping change would unlink, as its confirmation says it (§5.3). */
  const unlinking = async (projectId: string, mapping: Mapping | null): Promise<Unlinking> => {
    const gone = await links.outside(projectId, mapping)
    if (gone.length === 0) return { count: 0, message: null }
    const slugs = [...new Set(gone.map((l) => repos.slugOf(l.connectionId, l.projectId)))].join(', ')
    const noun = gone.length === 1 ? 'Linked issue' : 'Linked issues'
    return { count: gone.length, message: `${gone.length} ${noun} in project ${slugs} will be unlinked` }
  }
  const repos = createRepoMapping(orca, connections.load, unlinking)
  /** Automatic mapping for unmapped repos (§5.1), then the panel lists them again; a focused repo
   *  that just got mapped becomes the shown repo (§6.1). */
  const scanRepos = async () => {
    await repos.scan()
    orca.panels.post('repos.changed', {})
    await focus.recheck()
  }
  /** Signal 1 (§6.7): a Connection is Rejected. */
  let tokenRejected = false
  /** Signal 2 (§6.7): Regression warnings, one per Sentry issue, newest `set_regression` first. */
  let regressions: { issueId: string; shortId: string }[] = []
  /** Signal 3 (§6.7): an On-merge run not yet seen. */
  let onMergeSignal: OnMergeSignal | null = null
  /** The base text (§6.7): the shown repo's Inbox count, `–` while there is no shown repo. */
  let count = '–'
  // The status bar click target (§6.7): kept until the panel takes it or it expires. `hinted` is
  // set when the panel couldn't be shown, so the tooltip says where it is.
  let pending: { target: PanelScreen; timer: ReturnType<typeof setTimeout>; hinted: boolean } | null = null

  /** Draws the status bar item from the active signals, most urgent first (§6.7). */
  const drawStatusBar = () => {
    const base = count
    // `<SHORTID> regressed` for one Sentry issue, `N regressed` for several (§6.7 signal 2).
    const regressed = regressions.length === 1 ? `${regressions[0]!.shortId} regressed` : `${regressions.length} regressed`
    const tooltip = [
      tokenRejected && TOKEN_REJECTED,
      regressions.length > 0 && regressed,
      onMergeSignal?.text,
      BASE_TOOLTIP,
      pending?.hinted && PANEL_HINT
    ]
    // Icons `key`, `rotate` and `git-merge` don't exist; `error`, `refresh` and `branch` stand in until #59.
    const signal = tokenRejected
      ? { text: `${TOKEN_REJECTED} · ${base}`, icon: 'error' as const, tone: 'danger' as const }
      : regressions.length > 0
        ? { text: `${regressed} · ${base}`, icon: 'refresh' as const, tone: 'danger' as const }
        : onMergeSignal
          ? { text: `${onMergeSignal.text} · ${base}`, icon: 'branch' as const, tone: onMergeSignal.tone }
          : { text: base, icon: 'bug' as const, tone: 'neutral' as const }
    return orca.host.call('statusBar.update', { id: STATUS_BAR_ITEM, ...signal, tooltip: tooltip.filter(Boolean).join('\n') })
  }

  /** Reads signal 3 again and redraws the status bar (§6.7). */
  const drawOnMerge = async () => {
    onMergeSignal = await onMerge.signal()
    await drawStatusBar()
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

  const client = createSentryClient(orca, connections.setStatus, async () => {
    // A poll found a Connection Rejected, Unreachable or back to OK (§4.2).
    await readTokenRejected()
    await drawStatusBar()
    orca.panels.post('connections.changed', {})
  })
  const skips = createSkips(orca)
  const links = createLinks(orca)
  const onMerge = createOnMerge({
    orca,
    client,
    links,
    loadConnections: connections.load,
    loadRepos: () => repos.load(),
    onChanged: async () => {
      await drawOnMerge()
      orca.panels.post('inbox.changed', {})
    }
  })
  /** Reads the Regression warnings again (§6.4); the status bar is drawn by the caller. */
  const readRegressions = async () => {
    regressions = await linked.warnings()
  }
  /** Links changed: the warnings are read again, and the status bar and the Inbox follow. */
  const linksChanged = async () => {
    await readRegressions()
    await showInbox()
  }
  const linked = createLinked({
    client,
    links,
    skips,
    loadConnections: connections.load,
    onChanged: async () => {
      await linksChanged()
    }
  })
  const inbox = createInbox({
    client,
    skips,
    loadConnections: connections.load,
    mappingOf: repos.mappingOf,
    shownRepo: () => focus.shown.repo,
    linkedKeys: () => linked.linkedKeys(),
    onChanged: () => showInbox()
  })
  /** Redraws the status bar count and tells the panel the Inbox changed. */
  const showInbox = async () => {
    count = (await inbox.statusCount()) ?? '–'
    await drawStatusBar()
    orca.panels.post('inbox.changed', {})
  }
  const focus = createFocus(
    orca,
    async (projectId) => (await repos.mappingOf(projectId)) !== undefined,
    // A new shown repo is polled at once (§6.2); its count shows `–` until a poll answers.
    async () => {
      await showInbox()
      await inbox.poll()
    }
  )
  const poller = setInterval(() => {
    void inbox.poll()
    void connections.load().then((all) => client.checkTokens(all))
    // Pending On-merge runs are retried once their Connection's wait or backoff is over (§9.7).
    void onMerge.retry()
  }, POLL_MS)
  const linkedPoller = setInterval(() => void linked.poll(), LINKED_POLL_MS)
  const mergeChecker = setInterval(() => void mergeCheck(), MERGE_CHECK_MS)
  let stopSocket: () => Promise<void> = async () => undefined
  stop = async () => {
    clearInterval(poller)
    clearInterval(linkedPoller)
    clearInterval(mergeChecker)
    void clearPending()
    await stopSocket()
  }

  const inboxView = async () => ({
    ...(await inbox.view()),
    shownWorktree: focus.shown.worktree && { id: focus.shown.worktree.id, name: focus.shown.worktree.name },
    linked: focus.shown.repo ? await linked.view(focus.shown.worktree) : null,
    banners: await onMerge.banners()
  })
  orca.panels.handle('inbox.get', inboxView)
  orca.panels.handle('inbox.refresh', async () => {
    // The refresh icon runs the Inbox, Mine and Linked jobs at once (§6.2).
    await Promise.all([inbox.poll(true), linked.poll(true)])
    return inboxView()
  })
  const issues = createIssues({
    orca,
    client,
    skips,
    inbox,
    loadConnections: connections.load,
    mappingOf: repos.mappingOf,
    mappedRemoteOf: async (projectId) => (await repos.load())[projectId]?.mappedRemote,
    links,
    shown: () => focus.shown
  })
  orca.panels.handle('issue.get', async ({ issueId }) => {
    const result = await issues.get(issueId)
    // Opening the Issue screen acknowledged the Sentry issue's links (§6.4).
    await readRegressions()
    await drawStatusBar()
    return result
  })
  // The agent tools, for the MCP proxy (§10).
  const tools = createAgentTools({
    orca,
    client,
    loadConnections: connections.load,
    loadRepos: repos.load,
    slugOf: repos.slugOf,
    links,
    linked,
    issues,
    linksChanged
  })
  stopSocket = await startAgentSocket(tools, (message) => orca.log(message))
  orca.panels.handle('issue.act', ({ issueId, action }) => issues.act(issueId, action))
  orca.panels.handle('issue.comment', ({ issueId, text }) => issues.comment(issueId, text))
  /** A link change shows at once: the Inbox and Linked tab change, and the new link is polled. */
  const thenLinked =
    <I, O>(change: (input: I) => Promise<O>) =>
    async (input: I): Promise<O> => {
      const result = await change(input)
      await linksChanged()
      void linked.poll()
      return result
    }
  const fixSettings = createFixSettings(orca)
  orca.panels.handle('fix.settings', () => fixSettings.read())
  orca.panels.handle('fix.save', (input) => fixSettings.save(input))
  orca.panels.handle(
    'issue.fix',
    thenLinked(({ issueId, name, agent, prompt }: { issueId: string; name: string; agent: FixAgent; prompt: string }) =>
      issues.fix(issueId, name, agent, prompt)
    )
  )
  orca.panels.handle('issue.link', thenLinked(({ issueId }: { issueId: string }) => issues.link(issueId)))
  orca.panels.handle('issue.unlink', thenLinked(({ issueId }: { issueId: string }) => issues.unlink(issueId)))
  orca.panels.handle('issue.undo', thenLinked(({ feedbackId }: { feedbackId: string }) => issues.undo(feedbackId)))
  orca.panels.handle('issue.openFile', ({ issueId, file }) => issues.openFile(issueId, file))
  orca.panels.handle('issue.openWorktree', ({ worktreeId }) => issues.openWorktree(worktreeId))
  orca.panels.handle('issue.source', ({ issueId, file, line }) => issues.source(issueId, file, line))
  orca.panels.handle('inbox.all', ({ cursor }) => inbox.all(cursor))
  orca.panels.handle('inbox.skip', ({ issueId }) => inbox.skip(issueId))
  orca.panels.handle('inbox.bringBack', () => inbox.bringBack())

  orca.panels.handle('onMerge.undo', ({ worktreeId }) => onMerge.undo(worktreeId))
  orca.panels.handle('onMerge.dismiss', ({ worktreeId }) => onMerge.dismiss(worktreeId))
  orca.panels.handle('panel.visible', async ({ visible }) => {
    await onMerge.setPanelOpen(visible)
    return { ok: true as const }
  })

  orca.panels.handle('panel.takeTarget', async () => {
    const target = pending?.target ?? null
    await clearPending()
    return { target }
  })

  orca.panels.handle('repos.scan', async () => {
    await scanRepos()
    return { ok: true as const }
  })
  orca.panels.handle('repos.list', async () => ({
    repos: (await repos.list()).map((row) => {
      // A project the polls skip after a 403 gets a line until a retry succeeds (§5.3, §6.5).
      const skipped = (row.projects ?? []).filter((p) => row.connection && inbox.isSkipped(row.connection.id, p.id))
      const noAccess = skipped.map((p) => `No access to project ${p.slug}: the Inbox skips it`)
      // A mapped repo's merge check says why it can't run, or that fetches keep failing (§5.3).
      const merges = row.connection ? onMerge.repoLines(row.projectId) : []
      return noAccess.length + merges.length === 0 ? row : { ...row, lines: [...noAccess, ...merges, ...row.lines] }
    })
  }))
  orca.panels.handle('repos.projects', ({ connectionId }) => repos.projects(connectionId))
  /** Runs a repo change; when it went through, the panel lists the repos again and the Inbox is
   *  polled, retrying skipped projects (§6.5). */
  const afterRepoChange =
    <I,>(change: (input: I) => Promise<{ ok: true } | Refused>) =>
    async (input: I) => {
      const result = await change(input)
      if (result.ok) {
        // Linked issues outside the repo's new Repo mapping go; with none, its worktrees' records (§5.3).
        const { projectId } = input as { projectId: string }
        await links.pruneRepo(projectId, (await repos.mappingOf(projectId)) ?? null)
        await readRegressions()
        orca.panels.post('repos.changed', {})
        // The shown repo may have lost its Repo mapping (§6.1).
        await focus.recheck()
        void inbox.retrySkipped()
      }
      return result
    }
  orca.panels.handle('repos.unlinking', ({ projectId, connectionId, projectIds }) =>
    unlinking(projectId, connectionId && projectIds ? { connectionId, projectIds } : null)
  )
  orca.panels.handle('repos.dismissDetected', ({ projectId }) => {
    repos.dismissDetected(projectId)
    orca.panels.post('repos.changed', {})
    return { ok: true as const }
  })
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
  orca.panels.handle('repos.setOnMerge', async ({ projectId, action }) => {
    const result = await repos.setOnMerge(projectId, action)
    if (result.ok) orca.panels.post('repos.changed', {})
    return result
  })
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
    repoMappings: await repos.countFor(id),
    linkedIssues: await links.countFor(id),
    unfinishedOnMergeRuns: await onMerge.unfinishedFor(id)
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
      afterConnectionChange(async ({ id, token }: { id: string; token: string }) => {
        const result = await connections.replaceToken(id, token)
        if (result.ok) {
          // A new token starts clean: no waits, and skipped projects and On-merge runs are retried (§4.3, §6.5, §9.7).
          client.reset(id)
          void inbox.retrySkipped()
          void onMerge.retry()
        }
        return result
      })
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
      const mappedRepos = Object.entries(await repos.load()).filter(([, r]) => r.mapping?.connectionId === id)
      // Its unfinished On-merge runs go; its done ones stay, with a Dismiss-only banner (§4.4).
      await onMerge.dropConnection(id)
      await repos.removeConnection(id)
      // Its repos' Linked issues and Worktree metadata go with their Repo mappings (§4.4).
      for (const [projectId] of mappedRepos) await links.pruneRepo(projectId, null)
      await linksChanged()
      await drawOnMerge()
      // The shown repo may have lost its Repo mapping with it (§6.1).
      await focus.recheck()
      // Repos a removed suggestion leaves Not mapped get scanned again (§5.1).
      void scanRepos()
      return result
    })
  )

  /** The `workspace.removed` path (§8.1): an immediate merge check when the worktree has Linked
   *  issues, then its links and Worktree metadata go, after any pending On-merge run (§9.8). */
  async function worktreeRemoved(worktreeId: string): Promise<void> {
    const record = await links.read(worktreeId)
    if (!record || record.removed) return
    if (record.links.length > 0) await onMerge.check(worktreeId)
    await links.removeWorktree(worktreeId)
  }

  /** The reconcile (§8.1): stored worktree ids gone from `workspace.list` take the
   *  `workspace.removed` path. Nothing is deleted when the list fails, is empty or is cut short. */
  async function reconcile(): Promise<void> {
    let listed
    try {
      listed = await orca.host.call('workspace.list', {})
    } catch {
      return
    }
    if (listed.workspaces.length === 0 || listed.truncated) return
    for (const id of await links.gone(new Set(listed.workspaces.map((w) => w.id)))) await worktreeRemoved(id)
  }
  orca.events.on('workspace.removed', async ({ workspaceId, workspaceListId }) => {
    // Records use the id `workspace.list` gives the worktree (§8.1).
    await worktreeRemoved(workspaceListId ?? workspaceId)
    await linksChanged()
  })

  /** Every 10 min (§9.6): the reconcile and the `project.list` comparison, then the merge check. */
  let checking: Promise<void> | null = null
  function mergeCheck(): Promise<void> {
    checking ??= (async () => {
      try {
        const presentRepos = await repos.forgetRemovedRepos()
        if (presentRepos) await links.forgetRepos(presentRepos)
        await reconcile()
        await onMerge.check()
        await linksChanged()
      } finally {
        checking = null
      }
    })()
    return checking
  }

  orca.commands.register(STATUS_BAR_COMMAND, async () => {
    await clearPending()
    const target: PanelScreen = tokenRejected
      ? { screen: 'settings', tab: 'connections' }
      : regressions[0]
        ? { screen: 'issue', issueId: regressions[0].issueId }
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
  await drawOnMerge()
  const presentRepos = await repos.forgetRemovedRepos()
  if (presentRepos) await links.forgetRepos(presentRepos)
  await reconcile()
  void scanRepos()
  // Runs a restart left pending go on, and a merge made while Orca was closed is found now.
  void onMerge.retry().then(() => mergeCheck())
  // The first poll runs at start (§6.2); it has work once a mapped repo has focus.
  void inbox.poll()
  void linked.poll()
}

export async function deactivate(): Promise<void> {
  await stop?.()
  stop = undefined
}

// The plugin's worker (spec §3.2). It holds the plugin's state, makes every Sentry, git and storage
// call, and runs all polling. Orca starts it when the plugin is enabled and keeps it running,
// because the manifest declares a status bar item. Orca transpiles this file when it loads.
import type { PanelScreen } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { createConnections } from './connections'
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

  orca.panels.handle('inbox.get', () => ({ shownRepo: null }))

  orca.panels.handle('panel.takeTarget', async () => {
    const target = pending?.target ?? null
    await clearPending()
    return { target }
  })

  orca.panels.handle('connections.list', async () => ({ connections: await connections.views() }))
  orca.panels.handle('connections.orgs', ({ token }) => connections.orgs(token))
  orca.panels.handle('connections.removal', ({ id }) => connections.removal(id))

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
  orca.panels.handle(
    'connections.add',
    afterConnectionChange(({ token, org, name }: { token: string; org: string; name: string }) =>
      connections.add(token, org, name)
    )
  )
  orca.panels.handle(
    'connections.replaceToken',
    afterConnectionChange(({ id, token }: { id: string; token: string }) => connections.replaceToken(id, token))
  )
  orca.panels.handle(
    'connections.rename',
    afterConnectionChange(({ id, name }: { id: string; name: string }) => connections.rename(id, name))
  )
  orca.panels.handle(
    'connections.remove',
    afterConnectionChange(({ id }: { id: string }) => connections.remove(id))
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
}

export function deactivate(): void {
  stop?.()
}

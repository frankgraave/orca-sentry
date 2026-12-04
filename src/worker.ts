// The plugin's worker (spec §3.2). It holds the plugin's state, makes every Sentry, git and storage
// call, and runs all polling. Orca starts it when the plugin is enabled and keeps it running,
// because the manifest declares a status bar item. Orca transpiles this file when it loads.
import type { OrcaWorkerApi } from 'orca/worker'
import './protocol'
import { showPanel } from './show-panel'

const STATUS_BAR_ITEM = 'sentry'
const STATUS_BAR_COMMAND = 'sentry.openFromStatusBar'
const BASE_TOOLTIP = 'Sentry: open a worktree in a repo that uses Sentry'
const PANEL_HINT = 'Open the Sentry panel in the right sidebar'
/** How long a pending target waits for the panel (§6.7). */
const TARGET_TTL_MS = 5 * 60 * 1000

let stop: (() => void) | undefined

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  // The status bar click target (§6.7): kept until the panel takes it or it expires.
  let pending: { timer: ReturnType<typeof setTimeout>; hinted: boolean } | null = null

  const setTooltip = (tooltip: string) =>
    orca.host.call('statusBar.update', { id: STATUS_BAR_ITEM, tooltip })

  const clearPending = async (): Promise<void> => {
    if (!pending) return
    const { timer, hinted } = pending
    pending = null
    clearTimeout(timer)
    if (hinted) await setTooltip(BASE_TOOLTIP)
  }
  stop = () => void clearPending()

  orca.panels.handle('inbox.get', () => ({ shownRepo: null }))

  orca.panels.handle('panel.takeTarget', async () => {
    // Only the Inbox exists yet, so it is always the target; later signals name their screens.
    const target = pending ? ({ screen: 'inbox' } as const) : null
    await clearPending()
    return { target }
  })

  orca.commands.register(STATUS_BAR_COMMAND, async () => {
    await clearPending()
    const mine = { timer: setTimeout(() => void clearPending(), TARGET_TTL_MS), hinted: false }
    pending = mine
    orca.panels.post('panel.targetPending', {})
    const failure = await showPanel()
    if (failure === null) return
    orca.log(failure)
    if (pending === mine) {
      mine.hinted = true
      await setTooltip(`${BASE_TOOLTIP}\n${PANEL_HINT}`)
    }
  })

  // The base text, the shown repo's Inbox count, is `–` while there is no shown repo (§6.7).
  await orca.host.call('statusBar.update', {
    id: STATUS_BAR_ITEM,
    text: '–',
    icon: 'bug',
    tone: 'neutral',
    tooltip: BASE_TOOLTIP
  })
}

export function deactivate(): void {
  stop?.()
}

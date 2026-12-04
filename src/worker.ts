// The plugin's worker (spec §3.2). It holds the plugin's state, makes every Sentry, git and storage
// call, and runs all polling. Orca starts it when the plugin is enabled and keeps it running,
// because the manifest declares a status bar item. Orca transpiles this file when it loads.
import type { OrcaWorkerApi } from 'orca/worker'
import './protocol'

const STATUS_BAR_ITEM = 'sentry'

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  orca.panels.handle('inbox.get', () => ({ shownRepo: null }))

  // The base text, the shown repo's Inbox count, is `–` while there is no shown repo (§6.7).
  await orca.host.call('statusBar.update', {
    id: STATUS_BAR_ITEM,
    text: '–',
    icon: 'bug',
    tone: 'neutral',
    tooltip: 'Sentry: open a worktree in a repo that uses Sentry'
  })
}

// The Sentry panel (spec §7). It has no network: it asks the worker with plugin.request.
// Orca strips the types and compiles the JSX when the panel loads.
import { atom, Button, plugin, read, Row, set, Stack, type PanelContext, type ReadonlyAtom } from 'orca'
import { InboxScreen, loadInbox } from './inbox-screen'
import { fixDraft, FixScreen } from './fix-screen'
import { closeIssue, IssueScreen, openedIssue, openIssue, reloadIssue } from './issue-screen'
import './protocol'
import { loadRepos } from './repos-tab'
import { loadConnections, Settings, showSettingsTab } from './settings'

/** The screen on show (§7.2): the Inbox, or Settings. */
const screen = atom<'inbox' | 'settings'>('inbox')

/** Whether the person can see the panel; set by `setup` before the first render. */
let visible: ReadonlyAtom<boolean>
/** Whether a status bar target may be waiting for this panel (§6.7): on mount, and on each nudge. */
let targetWanted = false
/** What the worker last heard about the panel showing: it marks On-merge runs seen (§6.7). */
let toldVisible: boolean | null = null

/** Tells the worker when the person starts or stops seeing the panel. */
function tellVisible(): void {
  const now = read(visible)
  if (now === toldVisible) return
  toldVisible = now
  void plugin.request('panel.visible', { visible: now })
}

/** Takes the screen a status bar click asked for, once the person can see the panel (§6.7). A
 *  hidden panel leaves it, so the worker can still hint when the panel could not be shown. */
function takeTargetIfVisible(): void {
  if (!targetWanted || !read(visible)) return
  targetWanted = false
  void plugin.request('panel.takeTarget').then(({ target }) => {
    if (!target) return
    set(fixDraft, null)
    if (target.screen === 'issue') {
      set(screen, 'inbox')
      return openIssue(target.issueId, null)
    }
    closeIssue()
    set(screen, target.screen)
    if (target.screen === 'settings') showSettingsTab(target.tab)
  })
}

export function setup(ctx: PanelContext): void {
  visible = ctx.visible
  targetWanted = true
  toldVisible = null
  loadInbox()
  loadConnections()
  loadRepos()
  // Opening the panel runs automatic mapping for unmapped repos (§5.1 "When it runs").
  void plugin.request('repos.scan')
  ctx.subscriptions.push(
    plugin.on('repos.changed', loadRepos),
    plugin.on('panel.targetPending', () => {
      targetWanted = true
      takeTargetIfVisible()
    }),
    plugin.on('connections.changed', () => {
      loadConnections()
      // The Inbox shows the shown repo's Connection status.
      loadInbox()
    }),
    plugin.on('inbox.changed', loadInbox),
    // A closed panel can't see new On-merge results (§6.7).
    { dispose: () => void plugin.request('panel.visible', { visible: false }) }
  )
}

export default function Panel() {
  // Reading `visible` here re-renders the panel when it shows, which is when it takes the target.
  if (read(visible)) queueMicrotask(takeTargetIfVisible)
  queueMicrotask(tellVisible)
  return read(screen) === 'settings' ? (
    <Stack gap="md">
      {/* §7.2: Back or the title on the left; Settings shows Back. No icon: Orca has no back arrow. */}
      <Row align="center">
        <Button variant="ghost" onPress={() => set(screen, 'inbox')}>
          Back
        </Button>
      </Row>
      <Settings />
    </Stack>
  ) : read(fixDraft) ? (
    <FixScreen onCreated={reloadIssue} />
  ) : read(openedIssue) ? (
    <IssueScreen />
  ) : (
    <InboxScreen
      openSettings={(tab) => {
        if (tab) showSettingsTab(tab)
        set(screen, 'settings')
      }}
    />
  )
}

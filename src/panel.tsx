// The Sentry panel (spec §7). It has no network: it asks the worker with plugin.request.
// Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Button,
  EmptyState,
  Heading,
  IconButton,
  plugin,
  read,
  Row,
  set,
  Skeleton,
  Stack,
  type PanelContext,
  type ReadonlyAtom
} from 'orca'
import './protocol'
import { loadRepos } from './repos-tab'
import { loadConnections, Settings, settingsTab } from './settings'

/** The shown repo (§6.1); undefined until the worker answers, null when there is none. */
const shownRepo = atom<null | undefined>(undefined)

/** The screen on show (§7.2): the Inbox, or Settings. */
const screen = atom<'inbox' | 'settings'>('inbox')

/** Whether the person can see the panel; set by `setup` before the first render. */
let visible: ReadonlyAtom<boolean>
/** Whether a status bar target may be waiting for this panel (§6.7): on mount, and on each nudge. */
let targetWanted = false

/** Takes the screen a status bar click asked for, once the person can see the panel (§6.7). A
 *  hidden panel leaves it, so the worker can still hint when the panel could not be shown. */
function takeTargetIfVisible(): void {
  if (!targetWanted || !read(visible)) return
  targetWanted = false
  void plugin.request('panel.takeTarget').then(({ target }) => {
    if (!target) return
    set(screen, target.screen)
    if (target.screen === 'settings') set(settingsTab, target.tab)
  })
}

export function setup(ctx: PanelContext): void {
  visible = ctx.visible
  targetWanted = true
  void plugin.request('inbox.get').then((inbox) => set(shownRepo, inbox.shownRepo))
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
    plugin.on('connections.changed', loadConnections)
  )
}

export default function Panel() {
  // Reading `visible` here re-renders the panel when it shows, which is when it takes the target.
  if (read(visible)) queueMicrotask(takeTargetIfVisible)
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
  ) : (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading>Sentry</Heading>
        <IconButton icon="settings" label="Settings" variant="ghost" onPress={() => set(screen, 'settings')} />
      </Row>
      <Inbox />
    </Stack>
  )
}

function Inbox() {
  return read(shownRepo) === undefined ? (
    <Skeleton lines={3} label="Loading the Inbox" />
  ) : (
    <EmptyState icon="bug" title="Open a worktree in a repo that uses Sentry" />
  )
}

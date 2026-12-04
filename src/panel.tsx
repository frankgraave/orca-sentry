// The Sentry panel (spec §7). It has no network: it asks the worker with plugin.request.
// Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  EmptyState,
  Heading,
  plugin,
  read,
  set,
  Skeleton,
  Stack,
  type PanelContext,
  type ReadonlyAtom
} from 'orca'
import './protocol'

/** The shown repo (§6.1); undefined until the worker answers, null when there is none. */
const shownRepo = atom<null | undefined>(undefined)

/** Whether the person can see the panel; set by `setup` before the first render. */
let visible: ReadonlyAtom<boolean>
/** Whether a status bar target may be waiting for this panel (§6.7): on mount, and on each nudge. */
let targetWanted = false

/** Takes the screen a status bar click asked for, once the person can see the panel (§6.7). A
 *  hidden panel leaves it, so the worker can still hint when the panel could not be shown. Only the
 *  Inbox exists yet, and the panel is always on it, so taking the target is all there is to do. */
function takeTargetIfVisible(): void {
  if (!targetWanted || !read(visible)) return
  targetWanted = false
  void plugin.request('panel.takeTarget')
}

export function setup(ctx: PanelContext): void {
  visible = ctx.visible
  targetWanted = true
  void plugin.request('inbox.get').then((inbox) => set(shownRepo, inbox.shownRepo))
  ctx.subscriptions.push(
    plugin.on('panel.targetPending', () => {
      targetWanted = true
      takeTargetIfVisible()
    })
  )
}

export default function Panel() {
  const repo = read(shownRepo)
  // Reading `visible` here re-renders the panel when it shows, which is when it takes the target.
  if (read(visible)) queueMicrotask(takeTargetIfVisible)
  return (
    <Stack gap="md">
      <Heading>Sentry</Heading>
      {repo === undefined ? (
        <Skeleton lines={3} label="Loading the Inbox" />
      ) : (
        <EmptyState icon="bug" title="Open a worktree in a repo that uses Sentry" />
      )}
    </Stack>
  )
}

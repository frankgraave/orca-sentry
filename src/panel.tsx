// The Sentry panel (spec §7). It has no network: it asks the worker with plugin.request.
// Orca strips the types and compiles the JSX when the panel loads.
import { atom, EmptyState, Heading, plugin, read, set, Skeleton, Stack, type PanelContext } from 'orca'
import './protocol'

/** The shown repo (§6.1); undefined until the worker answers, null when there is none. */
const shownRepo = atom<null | undefined>(undefined)

/** Takes the screen a status bar click asked for (§6.7). Only the Inbox exists yet, and the
 *  panel is always on it, so taking the target is all there is to do. */
function takeTarget(): void {
  void plugin.request('panel.takeTarget')
}

export function setup(ctx: PanelContext): void {
  void plugin.request('inbox.get').then((inbox) => set(shownRepo, inbox.shownRepo))
  takeTarget()
  ctx.subscriptions.push(plugin.on('panel.targetPending', takeTarget))
}

export default function Panel() {
  const repo = read(shownRepo)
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

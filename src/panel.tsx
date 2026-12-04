// The Sentry panel (spec §7). It has no network: it asks the worker with plugin.request.
// Orca strips the types and compiles the JSX when the panel loads.
import { atom, EmptyState, Heading, plugin, read, Row, set, Skeleton, Stack } from 'orca'
import './protocol'

/** The shown repo (§6.1); undefined until the worker answers, null when there is none. */
const shownRepo = atom<null | undefined>(undefined)

export function setup(): void {
  void plugin.request('inbox.get').then((inbox) => set(shownRepo, inbox.shownRepo))
}

export default function Panel() {
  const repo = read(shownRepo)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Sentry</Heading>
      </Row>
      {repo === undefined ? (
        <Skeleton lines={3} label="Loading the Inbox" />
      ) : (
        <EmptyState icon="bug" title="Open a worktree in a repo that uses Sentry" />
      )}
    </Stack>
  )
}

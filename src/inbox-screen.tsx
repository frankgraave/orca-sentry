// The Inbox screen (spec §7.3): the shown repo's Inbox, Mine, Linked and All tabs, from the worker's
// cache. Rows open the Issue screen (§7.4).
import {
  atom,
  Button,
  Callout,
  EmptyState,
  Heading,
  IconButton,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  Skeleton,
  Stack,
  Tab,
  Tabs,
  Text,
  update,
  type InboxView,
  type IssueRow,
  type LinkedQueue,
  type OrcaNode
} from 'orca'
import { FeedbackCallout, openIssue } from './issue-screen'
import { OnMergeBanners } from './on-merge-banners'
import './protocol'
import { REASONS, UNRESOLVED } from './reasons'

/** What the worker last said the Inbox shows; undefined until it answers. */
const inboxView = atom<InboxView | undefined>(undefined)
/** The tab on show. */
type Queue = 'inbox' | 'mine' | 'linked' | 'all'
const queue = atom<Queue>('inbox')
/** The All tab, fetched when it opens, for the repo it was fetched for (§6.3). */
type AllTab =
  | { projectId: string; loading: true; rows: IssueRow[]; count?: string; cursor: string | null }
  | { projectId: string; loading: false; rows: IssueRow[]; count: string; cursor: string | null; error?: string }
const allTab = atom<AllTab | null>(null)
/** Whether the refresh icon's poll is on its way. */
const refreshing = atom(false)

/** Asks the worker for the Inbox again; on mount and whenever it says something changed. */
export function loadInbox(): void {
  void plugin.request('inbox.get').then((view) => {
    // The All tab belongs to the repo it was fetched for.
    if (view.shownRepo?.projectId !== read(allTab)?.projectId) {
      set(allTab, null)
      if (read(queue) === 'all') set(queue, 'inbox')
    }
    set(inboxView, view)
  })
}

async function refresh(): Promise<void> {
  set(refreshing, true)
  try {
    set(inboxView, await plugin.request('inbox.refresh'))
  } finally {
    set(refreshing, false)
  }
}

/** Loads the All tab's first page, or the next one (§6.6; a button until #64 is decided). */
async function loadAll(projectId: string, more: boolean): Promise<void> {
  const current = read(allTab)
  const cursor = more && current?.projectId === projectId ? current.cursor : null
  const rows = cursor ? current!.rows : []
  set(allTab, { projectId, loading: true, rows, count: current?.count, cursor })
  const result = await plugin.request('inbox.all', cursor ? { cursor } : {})
  update(allTab, (now) => {
    if (now?.projectId !== projectId) return now
    return result.ok
      ? { projectId, loading: false, rows: [...rows, ...result.rows], count: result.count, cursor: result.cursor }
      : { projectId, loading: false, rows, count: now.count ?? '', cursor, error: result.message }
  })
}


/** One row; pressing it opens the Issue screen with the tab's rows as its frozen list (§7.4). */
function IssueItem({ issue, list, note }: { issue: IssueRow & { notFound?: boolean }; list: string[]; note?: string | null }) {
  const reason = REASONS[issue.substatus ?? ''] ?? UNRESOLVED
  const events = `${issue.events} ${issue.events === 1 ? 'event' : 'events'}`
  // A Linked issue Sentry no longer returns, or one the Linked poll hasn't answered for yet (§6.2).
  if (issue.notFound || !issue.lastSeen) {
    return (
      <ListItem icon="link" title={issue.title} onPress={() => openIssue(issue.id, list)}>
        <Text size="xs" muted tone={issue.notFound ? 'warning' : undefined}>
          {issue.notFound ? 'Not found in Sentry' : issue.shortId}
        </Text>
      </ListItem>
    )
  }
  return (
    <ListItem icon={reason.icon} title={issue.title} onPress={() => openIssue(issue.id, list)}>
      <Text size="xs" muted truncate>
        <Text size="xs" weight="medium" tone={reason.tone}>
          {reason.label}
        </Text>
        {/* file:line until #63 gives the line. */}
        {[issue.file, events].filter(Boolean).map((part) => ` · ${part}`).join('')}
        {' · '}
        <RelativeTime at={Date.parse(issue.lastSeen)} format="short" muted />
      </Text>
      {note ? (
        <Text size="xs" muted>
          {note}
        </Text>
      ) : null}
    </ListItem>
  )
}

function Issues({
  label,
  rows,
  empty,
  note
}: {
  label: string
  rows: (IssueRow & { notFound?: boolean })[]
  empty: { title: string; description?: string }
  /** A line under every row, e.g. a remote-host worktree's (§7.3). */
  note?: string | null
}) {
  if (rows.length === 0) return <EmptyState icon="check" title={empty.title} description={empty.description} />
  return (
    <List label={label}>
      {rows.map((issue) => (
        <IssueItem key={issue.id} issue={issue} list={rows.map((row) => row.id)} note={note} />
      ))}
    </List>
  )
}

/** The header every screen shares (§7.2): the title on the left, icons on the right. */
function Header({ title, subtitle, openSettings }: { title: string; subtitle?: OrcaNode; openSettings: () => void }) {
  const view = read(inboxView)
  return (
    <Row justify="between" align="center">
      <Stack gap="none">
        <Heading>{title}</Heading>
        {subtitle ?? null}
      </Stack>
      <Row gap="none">
        {view?.shownRepo ? (
          <IconButton icon="refresh" label="Refresh" variant="ghost" disabled={read(refreshing)} onPress={() => void refresh()} />
        ) : null}
        <IconButton icon="settings" label="Settings" variant="ghost" onPress={openSettings} />
      </Row>
    </Row>
  )
}

/** "Updated X ago", or that Sentry can't be reached and when the list was last updated (§7.3). */
function Updated({ view }: { view: InboxView }) {
  if (view.updatedAt === null) return null
  const unreachable = view.connection?.status === 'Unreachable'
  return (
    <Text size="xs" muted={!unreachable} tone={unreachable ? 'warning' : undefined}>
      {unreachable ? 'Sentry unreachable · last updated ' : 'Updated '}
      <RelativeTime at={view.updatedAt} format="short" muted={!unreachable} />
    </Text>
  )
}

export function InboxScreen({ openSettings }: { openSettings: (tab?: 'connections' | 'repos') => void }) {
  const view = read(inboxView)
  if (view === undefined) return <Skeleton lines={3} label="Loading the Inbox" />
  if (!view.shownRepo) {
    return (
      <Stack gap="md">
        <Header title="Sentry" openSettings={() => openSettings()} />
        <OnMergeBanners banners={view.banners} openRepos={() => openSettings('repos')} />
        <EmptyState icon="bug" title="Open a worktree in a repo that uses Sentry" />
      </Stack>
    )
  }
  return (
    <Stack gap="md">
      <Header title={`Sentry · ${view.shownRepo.name}`} subtitle={<Updated view={view} />} openSettings={() => openSettings()} />
      <OnMergeBanners banners={view.banners} openRepos={() => openSettings('repos')} />
      <FeedbackCallout />
      <Body view={view} projectId={view.shownRepo.projectId} openSettings={openSettings} />
    </Stack>
  )
}

function Body({
  view,
  projectId,
  openSettings
}: {
  view: InboxView
  projectId: string
  openSettings: (tab?: 'connections' | 'repos') => void
}) {
  if (view.connection?.status === 'Rejected') {
    return (
      <EmptyState icon="plug" title="Token rejected – replace token">
        <Button variant="outline" onPress={() => openSettings('connections')}>
          Replace token
        </Button>
      </EmptyState>
    )
  }
  if (view.noAccess) return <EmptyState icon="warning" title="No access to this repo's Sentry projects" />
  if (!view.inbox || !view.mine) {
    return view.connection?.status === 'Unreachable' ? (
      <EmptyState icon="cloud" title="Sentry can't be reached" description="The Inbox fills in once Sentry answers." />
    ) : (
      <Skeleton lines={3} label="Loading the Inbox" />
    )
  }
  const all = read(allTab)
  const allCount = all?.projectId === projectId && all.count ? ` ${all.count}` : ''
  const open = (tab: string) => {
    set(queue, tab as Queue)
    if (tab === 'all' && read(allTab)?.projectId !== projectId) void loadAll(projectId, false)
  }
  return (
    <Tabs label="Queue" value={read(queue)} onChange={open}>
      <Tab value="inbox" label={`Inbox ${view.inbox.count}`}>
        <Stack gap="sm">
          <Issues
            label="Inbox"
            rows={view.inbox.rows}
            empty={{ title: 'Inbox zero', description: 'New issues, regressions and escalations land here.' }}
          />
          {view.skipped > 0 ? (
            <Row justify="center">
              <Button size="xs" variant="ghost" onPress={() => void plugin.request('inbox.bringBack')}>
                {`${view.skipped} skipped · bring back`}
              </Button>
            </Row>
          ) : null}
        </Stack>
      </Tab>
      <Tab value="mine" label={`Mine ${view.mine.count}`}>
        <Issues label="Mine" rows={view.mine.rows} empty={{ title: 'Nothing assigned to you' }} />
      </Tab>
      <Tab value="linked" label={view.linked ? `Linked ${view.linked.count}` : 'Linked'}>
        <LinkedIssues linked={view.linked} repo={view.shownRepo?.name ?? ''} />
      </Tab>
      <Tab value="all" label={`All${allCount}`}>
        <AllIssues projectId={projectId} />
      </Tab>
    </Tabs>
  )
}

/** The Linked tab (§7.3): the shown worktree's Linked issues. */
function LinkedIssues({ linked, repo }: { linked: LinkedQueue | null; repo: string }) {
  if (!linked) return <EmptyState icon="folder" title={`Open a worktree in ${repo}`} />
  return (
    <Issues
      label="Linked"
      rows={linked.rows}
      note={linked.note}
      empty={{ title: 'Nothing linked here', description: 'Link a Sentry issue to this worktree from its Info tab.' }}
    />
  )
}

function AllIssues({ projectId }: { projectId: string }) {
  const all = read(allTab)
  if (!all || all.projectId !== projectId || (all.loading && all.rows.length === 0)) {
    return <Skeleton lines={3} label="Loading all issues" />
  }
  return (
    <Stack gap="sm">
      {/* A 429 says how long to wait (§6.5). */}
      {!all.loading && all.error ? <Callout tone="warning" title={all.error} /> : null}
      <Issues label="All" rows={all.rows} empty={{ title: 'No unresolved issues' }} />
      {all.cursor ? (
        <Button variant="outline" disabled={all.loading} onPress={() => void loadAll(projectId, true)}>
          Load more
        </Button>
      ) : null}
    </Stack>
  )
}

// PROTOTYPE, throw away. Variant C2: the triage inbox reworked after
// research/triage-inbox-ux.md (branch research/triage-inbox-ux), change list items 1–12.
import {
  atom, read, set, update, shell,
  Badge, Box, Button, Callout, CodeView, Collapsible, EmptyState, Heading, IconButton, Link, List, ListItem, RelativeTime,
  Row, Select, Separator, Skeleton, Stack, Tab, Tabs, Text
} from 'orca'
import { CURRENT_REPO, CURRENT_WORKTREE, ME, PROJECTS_WITH_RELEASES, compact, connections, type Issue } from './data'
import {
  Breadcrumbs, Comments, ConnectionsSection, IssueFacts, ReposSection, StackTrace, StartWorktreeForm, Tags,
  issues, prepareStartWorktree, repoOptions, triage
} from './shared'

// ---- State -----------------------------------------------------------------

const queue = atom('c2.queue', 'attention', { persist: 'plugin' })
const sort = atom('c2.sort', 'default', { persist: 'plugin' })
/** Personal snooze: issue id → until (ms). Never written to Sentry. */
const skipped = atom<Record<string, number>>('c2.skipped', {}, { persist: 'plugin' })
const showSkipped = atom(false)
const currentId = atom<string | null>(null)
const more = atom(false)
const starting = atom(false)
const settingsOpen = atom(false)
const undo = atom<{ label: string; before: Issue[]; skippedBefore: Record<string, number> } | null>(null)
const lastSync = atom(Date.now() - 40_000)
/** Prototype only: preview the empty/loading/error states. */
const simulate = atom('c2.simulate', 'normal', { persist: 'plugin' })
const repo = atom('c2.repo', CURRENT_REPO, { persist: 'plugin' })

// ---- Queue model -----------------------------------------------------------

const DAY = 86_400_000
const open = (i: Issue) => i.status === 'unresolved' || i.status === 'regressed'
const isSkipped = (i: Issue) => (read(skipped)[i.id] ?? 0) > Date.now()

const QUEUES: { value: string; label: string; match: (i: Issue) => boolean; sort: string }[] = [
  {
    value: 'attention', label: 'Needs attention', sort: 'priority',
    match: (i) => open(i) && (i.isNew || i.status === 'regressed' || !!i.escalating) && !i.assignee && !i.linkedWorktrees.length
  },
  { value: 'unresolved', label: 'Unresolved', sort: 'priority', match: open },
  { value: 'mine', label: 'Assigned to me', sort: 'date', match: (i) => open(i) && i.assignee === ME },
  { value: 'linked', label: 'Linked to this worktree', sort: 'date', match: (i) => i.linkedWorktrees.includes(CURRENT_WORKTREE) }
]

const PRIO = { high: 0, medium: 1, low: 2 } as const
const SORTS = [
  { value: 'default', label: 'Sort: queue default' },
  { value: 'priority', label: 'Sort: priority' },
  { value: 'date', label: 'Sort: last seen' },
  { value: 'new', label: 'Sort: first seen' },
  { value: 'freq', label: 'Sort: events' },
  { value: 'user', label: 'Sort: users' }
]

function queueItems(q: string, includeSkipped = false) {
  const def = QUEUES.find((x) => x.value === q)!
  const s = read(sort) === 'default' ? def.sort : read(sort)
  const r = read(repo)
  return read(issues)
    .filter((i) => (r === 'all' || i.repoId === r) && def.match(i) && (includeSkipped || !isSkipped(i)))
    .sort((a, b) =>
      s === 'priority' ? (PRIO[a.priority ?? 'medium'] - PRIO[b.priority ?? 'medium']) || b.lastSeen - a.lastSeen
      : s === 'new' ? b.firstSeen - a.firstSeen
      : s === 'freq' ? b.events - a.events
      : s === 'user' ? b.users - a.users
      : b.lastSeen - a.lastSeen)
}

// ---- Writes with Undo (no confirmations) -----------------------------------

function act(label: string, write: () => void) {
  set(undo, { label, before: read(issues), skippedBefore: read(skipped) })
  write()
  set(more, false)
  set(starting, false)
}

function doUndo() {
  const u = read(undo)
  if (!u) return
  set(issues, u.before)
  set(skipped, u.skippedBefore)
  set(undo, null)
}

// ---- Panel -----------------------------------------------------------------

export const VariantC2 = { name: 'Triage inbox v2', render: () => {
  if (read(settingsOpen)) return <Settings />
  return (
    <Stack gap="sm">
      <Header />
      <Body />
      <Separator />
      <PrototypeControls />
    </Stack>
  )
} }

function Header() {
  const counts = QUEUES.map((q) => ({ value: q.value, label: `${q.label} (${queueItems(q.value).length})` }))
  return (
    <Stack gap="xs">
      <Row gap="xs" justify="between">
        <Select label="Queue" labelHidden value={read(queue)} options={counts} onChange={(v) => { set(queue, v); set(currentId, null) }} />
        <Row gap="none">
          <IconButton icon="refresh" label="Refresh" size="sm" variant="ghost" onPress={() => set(lastSync, Date.now())} />
          <IconButton icon="settings" label="Settings" size="sm" variant="ghost" onPress={() => set(settingsOpen, true)} />
        </Row>
      </Row>
      <Row gap="xs">
        <Text size="xs" muted>Updated</Text><RelativeTime at={read(lastSync)} format="short" muted />
        <Text size="xs" muted>· {read(repo) === 'all' ? 'all repos' : read(repo)}</Text>
      </Row>
      <Collapsible title="View options">
        <Stack gap="xs">
          <Select label="Repo" value={read(repo)} options={repoOptions()} onChange={(v) => { set(repo, v); set(currentId, null) }} />
          <Select label="Sort" value={read(sort)} options={SORTS} onChange={(v) => set(sort, v)} />
        </Stack>
      </Collapsible>
    </Stack>
  )
}

function Body() {
  const sim = read(simulate)
  if (sim === 'loading') return <Stack gap="sm"><Skeleton shape="text" lines={2} label="Loading Sentry issues" /><Skeleton shape="block" label="Loading issue" /></Stack>
  if (sim === 'no-connection') return <EmptyState icon="plug" title="Connect Sentry" description="Add a Connection with your Sentry URL and a personal auth token."><Button icon="add" onPress={() => set(settingsOpen, true)}>Add Connection</Button></EmptyState>
  if (sim === 'no-mapping') return <EmptyState icon="folder" title="webshop isn't mapped to Sentry" description="No Sentry project matched this repo's git remote."><Row gap="xs"><Button onPress={() => set(settingsOpen, true)}>Choose projects</Button><Button variant="ghost">Not using Sentry</Button></Row></EmptyState>
  if (sim === 'not-using') return <EmptyState icon="info" title="Sentry is off for this repo" description="You marked infra-scripts as not using Sentry."><Button variant="ghost">Turn back on</Button></EmptyState>
  const rejected = sim === 'rejected'

  const items = queueItems(read(queue))
  const skippedHere = queueItems(read(queue), true).filter(isSkipped)
  const current = items.find((i) => i.id === read(currentId)) ?? items[0]
  const idx = current ? items.indexOf(current) : -1

  return (
    <Stack gap="sm">
      {rejected ? (
        <Callout tone="danger" icon="warning" title={`${connections[0].name}: token rejected`}>
          <Row justify="between"><Text size="xs">Syncing stopped. Showing data from 40 min ago.</Text><Button size="xs" onPress={() => set(settingsOpen, true)}>Replace token</Button></Row>
        </Callout>
      ) : null}
      <UndoBar failed={sim === 'write-failed'} />
      {!current ? (
        <EmptyState icon="check" title="Nothing needs attention" description={read(queue) === 'attention' ? 'New issues, regressions and escalations show up here.' : 'This queue is empty.'}>
          {read(queue) === 'attention' ? <Button variant="ghost" onPress={() => set(queue, 'unresolved')}>Show all unresolved</Button> : null}
        </EmptyState>
      ) : (
        <Stack gap="sm">
          <Row justify="between">
            <IconButton icon="collapse" label="Previous" size="xs" variant="ghost" disabled={idx <= 0} onPress={() => set(currentId, items[idx - 1].id)} />
            <Text size="xs" muted>{idx + 1} of {items.length}</Text>
            <IconButton icon="next" label="Next" size="xs" variant="ghost" disabled={idx >= items.length - 1} onPress={() => set(currentId, items[idx + 1].id)} />
          </Row>
          <Card issue={current} next={items[idx + 1] ?? items[idx - 1] ?? null} />
        </Stack>
      )}
      {skippedHere.length ? (
        <Stack gap="xs">
          <Row gap="xs">
            <Text size="xs" muted>{skippedHere.length} skipped ·</Text>
            <Link onPress={() => set(showSkipped, !read(showSkipped))}>{read(showSkipped) ? 'Hide' : 'Show'}</Link>
          </Row>
          {read(showSkipped) ? (
            <List label="Skipped">
              {skippedHere.map((i) => <ListItem title={`${i.shortId} · ${i.title}`} description="Skipped for 24 h, or until it regresses or escalates"
                onPress={() => act(`Unskipped ${i.shortId}`, () => { update(skipped, (s) => { const n = { ...s }; delete n[i.id]; return n }); set(currentId, i.id) })} />)}
            </List>
          ) : null}
        </Stack>
      ) : null}
      {items.length > 1 ? (
        <List label="Up next">
          {items.filter((i) => i !== current).slice(0, 5).map((i) => (
            <ListItem title={`${i.shortId} · ${i.title}`} description={`${signals(i).join(' · ') || 'Unresolved'} · ${compact(i.events)} events`}
              onPress={() => { set(currentId, i.id); set(more, false); set(starting, false) }} />
          ))}
        </List>
      ) : null}
    </Stack>
  )
}

function signals(i: Issue) {
  const s: string[] = []
  if (i.status === 'regressed') s.push('Regression')
  if (i.isNew) s.push('New')
  if (i.escalating) s.push('Escalating')
  return s
}

function UndoBar({ failed }: { failed: boolean }) {
  const u = read(undo)
  if (failed) {
    return (
      <Callout tone="danger" icon="error" title="Couldn't resolve WEB-FRONTEND-1E0">
        <Row justify="between"><Text size="xs">Sentry returned 503. Nothing changed.</Text><Button size="xs">Retry</Button></Row>
      </Callout>
    )
  }
  if (!u) return null
  return (
    <Callout tone="success" icon="check">
      <Row justify="between">
        <Text size="xs">{u.label}</Text>
        <Row gap="xs">
          <Button size="xs" variant="outline" onPress={doUndo}>Undo</Button>
          <IconButton icon="close" label="Dismiss" size="xs" variant="ghost" onPress={() => set(undo, null)} />
        </Row>
      </Row>
    </Callout>
  )
}

function Card({ issue, next }: { issue: Issue; next: Issue | null }) {
  const linkedHere = issue.linkedWorktrees.includes(CURRENT_WORKTREE)
  const topFrames = issue.frames.filter((f) => f.inApp).slice(0, 4)
  const top = topFrames[0]
  const afterLeave = () => set(currentId, next?.id ?? null)
  const leaves = read(queue) === 'attention'
  const hasReleases = PROJECTS_WITH_RELEASES.includes(issue.project)

  return (
    <Box border radius="lg" padding="md" background="card">
      <Stack gap="sm">
        {/* Signals first: why is this in front of me? */}
        <Row gap="xs" wrap>
          {signals(issue).map((s) => <Badge tone={s === 'Regression' ? 'danger' : s === 'Escalating' ? 'warning' : 'accent'}>{s}</Badge>)}
          {issue.priority ? <Badge tone={issue.priority === 'high' ? 'danger' : 'neutral'}>{issue.priority} priority</Badge> : null}
          {linkedHere ? <Badge tone="success">Linked here</Badge> : null}
        </Row>
        <Heading level={3}>{issue.title}</Heading>
        <Text size="xs" muted truncate>{issue.shortId} · {issue.culprit}</Text>
        <Row gap="xs" wrap>
          <Text size="xs">{compact(issue.events)} events · {compact(issue.users)} users · last seen</Text>
          <RelativeTime at={issue.lastSeen} format="short" />
          <Text size="xs">in {issue.lastRelease}</Text>
        </Row>
        {issue.status === 'regressed' && issue.resolvedIn ? (
          <Callout tone="danger" icon="warning">
            <Text size="xs">{`Regressed in ${issue.lastRelease}, was resolved in ${issue.resolvedIn}.`}</Text>
          </Callout>
        ) : null}

        {/* Top in-app frames: where to look. */}
        {topFrames.length ? (
          <CodeView label="Top in-app frames" language="text" maxHeight="sm" code={topFrames.map((f) => `${f.fn}  ${f.file}:${f.line}${f.context ? `\n    ${f.context}` : ''}`).join('\n')} />
        ) : <Text size="xs" muted>No in-app frames. Expand the full stack trace below.</Text>}
        {top ? <Button size="sm" variant="ghost" icon="file" onPress={() => act(`Opened ${top.file}:${top.line} in ${CURRENT_WORKTREE}`, () => {})}>Open {top.file.split('/').pop()}:{top.line}</Button> : null}

        {/* One primary action. */}
        {linkedHere ? (
          <Row gap="xs" wrap>
            <Button tone="accent" icon="branch" onPress={() => act(`Switched to worktree ${CURRENT_WORKTREE}`, () => {})}>Open worktree {CURRENT_WORKTREE}</Button>
            <Button variant="ghost" size="sm" onPress={() => { prepareStartWorktree(issue); set(starting, true) }}>Fix in another worktree</Button>
          </Row>
        ) : (
          <Button tone="accent" icon="branch" onPress={() => { prepareStartWorktree(issue); set(starting, true) }}>Fix in worktree</Button>
        )}
        {read(starting) ? <StartWorktreeForm issue={issue} onDone={() => { set(starting, false); if (leaves) afterLeave() }} /> : null}

        {/* Triage: one press does Sentry's default; variants behind More. */}
        <Row gap="xs" wrap>
          <Button size="sm" variant="outline" icon="check" onPress={() => { act(`Resolved ${issue.shortId}`, () => triage.resolve(issue, 'now')); afterLeave() }}>Resolve</Button>
          <Button size="sm" variant="outline" icon="pause" onPress={() => { act(`Archived ${issue.shortId} until escalating`, () => triage.archive(issue, 'archived_until_escalating')); afterLeave() }}>Archive</Button>
          <Button size="sm" variant="ghost" onPress={() => { act(`Skipped ${issue.shortId} for 24 h`, () => update(skipped, (s) => ({ ...s, [issue.id]: Date.now() + DAY }))); afterLeave() }}>Skip</Button>
          <IconButton icon="more" label="More actions" size="sm" variant={read(more) ? 'solid' : 'ghost'} onPress={() => set(more, !read(more))} />
        </Row>
        <Select label="Assignee" labelHidden placeholder={issue.assignee ? `Assigned: ${issue.assignee}` : 'Assign…'} value="" options={[
          { value: ME, label: 'Assign to me' }, { value: 'Team Frontend', label: 'Team Frontend' }, { value: 'Sanne de Vries', label: 'Sanne de Vries' }, { value: 'none', label: 'Unassign' }
        ]} onChange={(v) => { act(v !== 'none' ? `Assigned ${issue.shortId} to ${v}` : `Unassigned ${issue.shortId}`, () => triage.assign(issue, v)); if (leaves && v !== 'none') afterLeave() }} />
        {read(more) ? (
          <Box border radius="md" padding="sm" background="muted">
            <Stack gap="xs">
              {hasReleases
                ? <Button size="sm" variant="ghost" onPress={() => { act(`Resolved ${issue.shortId} in next release`, () => triage.resolve(issue, 'next')); afterLeave() }}>Resolve in next release</Button>
                : <Text size="xs" muted>Resolve in next release needs a release in {issue.project}.</Text>}
              <Button size="sm" variant="ghost" onPress={() => { act(`Archived ${issue.shortId} forever`, () => triage.archive(issue, 'archived_forever')); afterLeave() }}>Archive forever</Button>
              <Button size="sm" variant="ghost" onPress={() => { act(`Archived ${issue.shortId} for 24 hours`, () => triage.archive(issue, 'archived_until_condition_met')); afterLeave() }}>Archive for 24 hours</Button>
              <Select label="Priority" value={issue.priority ?? 'medium'} options={[{ value: 'high', label: 'High' }, { value: 'medium', label: 'Medium' }, { value: 'low', label: 'Low' }]}
                onChange={(v) => act(`Set ${issue.shortId} priority to ${v}`, () => update(issues, (l) => l.map((i) => i.id === issue.id ? { ...i, priority: v as Issue['priority'] } : i)))} />
              <Button size="sm" variant="ghost" icon="link" onPress={() => { act(`${linkedHere ? 'Unlinked' : 'Linked'} ${issue.shortId} ${linkedHere ? 'from' : 'to'} ${CURRENT_WORKTREE}`, () => triage.link(issue)); if (leaves && !linkedHere) afterLeave() }}>{linkedHere ? 'Unlink from this worktree' : 'Link to this worktree'}</Button>
              <Button size="sm" variant="ghost" icon="open-external" onPress={() => shell.openExternal(`https://acme.sentry.io/issues/${issue.id}/`)}>Open in Sentry</Button>
            </Stack>
          </Box>
        ) : null}

        {/* Everything else, one level deep. */}
        <Collapsible title="Full stack trace"><StackTrace issue={issue} /></Collapsible>
        <Collapsible title={`Breadcrumbs (${issue.breadcrumbs.length})`}><Breadcrumbs issue={issue} /></Collapsible>
        <Collapsible title="Tags and details"><Stack gap="sm"><Tags issue={issue} /><IssueFacts issue={issue} /></Stack></Collapsible>
        <Collapsible title={`Comments (${issue.comments.length})`}><Comments issue={issue} /></Collapsible>
      </Stack>
    </Box>
  )
}

function Settings() {
  return (
    <Stack gap="md">
      <Button size="sm" variant="ghost" icon="collapse" onPress={() => set(settingsOpen, false)}>Back to inbox</Button>
      <Tabs label="Settings" defaultValue="repos">
        <Tab value="repos" label="Repos"><ReposSection /></Tab>
        <Tab value="connections" label="Connections"><ConnectionsSection /></Tab>
      </Tabs>
    </Stack>
  )
}

/** Not part of the design: lets you preview states and the status bar item. */
function PrototypeControls() {
  const attention = queueItems('attention').length
  const linkedRegressed = read(issues).some((i) => i.linkedWorktrees.includes(CURRENT_WORKTREE) && i.status === 'regressed')
  return (
    <Stack gap="xs">
      <Text size="xs" weight="semibold" tone="accent">PROTOTYPE controls</Text>
      <Select label="Simulate state" value={read(simulate)} onChange={(v) => set(simulate, v)} options={[
        { value: 'normal', label: 'Normal' },
        { value: 'loading', label: 'Loading' },
        { value: 'no-connection', label: 'No Connection yet' },
        { value: 'no-mapping', label: 'Repo not mapped' },
        { value: 'not-using', label: 'Repo not using Sentry' },
        { value: 'rejected', label: 'Token rejected' },
        { value: 'write-failed', label: 'A write failed' }
      ]} />
      <Box border radius="sm" paddingX="sm" paddingY="xs" background="muted">
        <Text size="xs">Status bar preview: 🐞 Sentry {attention}{linkedRegressed ? ' · ⚠ Linked issue regressed' : ''}{read(simulate) === 'rejected' ? ' · ⚠ token rejected' : ''}</Text>
      </Box>
      <Button size="xs" variant="ghost" onPress={() => { set(issues, read(issues)); set(skipped, {}); set(undo, null) }}>Clear skipped</Button>
    </Stack>
  )
}

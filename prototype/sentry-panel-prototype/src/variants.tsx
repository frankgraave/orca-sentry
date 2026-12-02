// PROTOTYPE, throw away. Three structurally different layouts for the Sentry panel.
import {
  atom, read, set,
  Badge, Box, Button, Collapsible, EmptyState, Heading, IconButton, Input, List, ListItem, RadioGroup, Row, Select, Separator, Stack, Tab, Table, Tabs, Text
} from 'orca'
import { VariantC2 } from './variant-c2'
import { VariantC3 } from './variant-c3'
import { CURRENT_REPO, CURRENT_WORKTREE, STATUS_LABEL, compact, type Issue } from './data'
import {
  Breadcrumbs, Comments, ConnectionWarning, ConnectionsSection, FILTERS, IssueFacts, LastAction, ReposSection, StackTrace, StartWorktreeForm, StatusBadge, Tags,
  TriageControls, findIssue, issuesFor, prepareStartWorktree, repoFilter, repoOptions
} from './shared'

// ============================================================================
// A: Tabs + drill-down. Classic tracker: a filterable table, a row opens a full
// detail view that replaces the list (with Back). Repos/Connections are tabs.
// ============================================================================

const aTab = atom('issues')
const aFilter = atom('unresolved')
const aQuery = atom('')
const aOpen = atom<string | null>(null)
const aDetailTab = atom('overview')
const aStarting = atom(false)

export const VariantA = { name: 'Tabs + drill-down', render: () => {
  const open = findIssue(read(aOpen))
  if (open) return <ADetail issue={open} />
  const list = issuesFor(read(repoFilter), read(aFilter), read(aQuery))
  return (
    <Stack gap="sm">
      <ConnectionWarning />
      <LastAction />
      <Tabs label="Sentry" value={read(aTab)} onChange={(v) => set(aTab, v)}>
        <Tab value="issues" label="Issues" icon="bug">
          <Stack gap="sm">
            <Row gap="xs" wrap>
              <Select label="Repo" labelHidden value={read(repoFilter)} options={repoOptions()} onChange={(v) => set(repoFilter, v)} />
              <Select label="Filter" labelHidden value={read(aFilter)} options={FILTERS} onChange={(v) => set(aFilter, v)} />
            </Row>
            <Input label="Search" labelHidden type="search" placeholder="Search or Sentry query (is:unresolved …)" value={read(aQuery)} onChange={(v) => set(aQuery, v)} />
            <Table
              label="Sentry issues"
              columns={[
                { key: 'title', label: 'Issue', minWidth: 'md' },
                { key: 'events', label: 'Events', width: 'xs', align: 'end', sortable: true },
                { key: 'users', label: 'Users', width: 'xs', align: 'end', hideBelow: 'sm' },
                { key: 'seen', label: 'Last seen', width: 'sm', hideBelow: 'md' }
              ]}
              rows={list.map((i) => ({
                key: i.id,
                cells: {
                  title: `${i.status === 'regressed' ? '⟲ ' : i.isNew ? '● ' : ''}${i.linkedWorktrees.includes(CURRENT_WORKTREE) ? '🔗 ' : ''}${i.shortId} · ${i.title}`,
                  events: compact(i.events), users: compact(i.users), seen: { type: 'relative', at: i.lastSeen, format: 'short' }
                }
              }))}
              emptyText="No Sentry issues match."
              maxHeight="lg"
              onRowAction={({ key }) => { set(aOpen, key); set(aDetailTab, 'overview'); set(aStarting, false) }}
            />
            <Text size="xs" muted>⟲ regression · ● new · 🔗 linked to this worktree. Double-click / Enter opens.</Text>
          </Stack>
        </Tab>
        <Tab value="repos" label="Repos" icon="folder"><ReposSection /></Tab>
        <Tab value="connections" label="Connections" icon="plug"><ConnectionsSection /></Tab>
      </Tabs>
    </Stack>
  )
} }

function ADetail({ issue }: { issue: Issue }) {
  return (
    <Stack gap="sm">
      <Row justify="between">
        <Button size="sm" variant="ghost" icon="collapse" onPress={() => set(aOpen, null)}>Back</Button>
        <StatusBadge issue={issue} />
      </Row>
      <LastAction />
      <Text size="xs" muted>{issue.shortId} · {issue.project}</Text>
      <Heading level={3}>{issue.title}</Heading>
      <TriageControls issue={issue} layout="toolbar" />
      {read(aStarting)
        ? <StartWorktreeForm issue={issue} onDone={() => set(aStarting, false)} />
        : <Button icon="branch" onPress={() => { prepareStartWorktree(issue); set(aStarting, true) }}>Start worktree…</Button>}
      <Tabs label="Issue" value={read(aDetailTab)} onChange={(v) => set(aDetailTab, v)}>
        <Tab value="overview" label="Overview"><IssueFacts issue={issue} /></Tab>
        <Tab value="stack" label="Stack trace"><StackTrace issue={issue} /></Tab>
        <Tab value="crumbs" label="Breadcrumbs"><Stack gap="sm"><Breadcrumbs issue={issue} /><Tags issue={issue} /></Stack></Tab>
        <Tab value="comments" label={`Comments (${issue.comments.length})`}><Comments issue={issue} /></Tab>
      </Tabs>
    </Stack>
  )
}

// ============================================================================
// B: Worktree-first. The panel follows the focused worktree: its Linked issues
// on top, then what needs attention in this repo. Issues expand in place
// (accordion). Repos/Connections live behind a gear.
// ============================================================================

const bSettings = atom(false)
const bExpanded = atom<string | null>(null)
const bStarting = atom<string | null>(null)

export const VariantB = { name: 'Worktree-first', render: () => {
  if (read(bSettings)) {
    return (
      <Stack gap="md">
        <Row justify="between">
          <Button size="sm" variant="ghost" icon="collapse" onPress={() => set(bSettings, false)}>Back</Button>
          <Text weight="semibold">Sentry settings</Text>
        </Row>
        <LastAction />
        <ConnectionsSection />
        <Separator />
        <ReposSection />
      </Stack>
    )
  }
  const linked = issuesFor(CURRENT_REPO, 'linked')
  const regressions = issuesFor(CURRENT_REPO, 'regressed').filter((i) => !linked.includes(i))
  const fresh = issuesFor(CURRENT_REPO, 'new').filter((i) => !linked.includes(i))
  const rest = issuesFor(CURRENT_REPO, 'unresolved').filter((i) => !linked.includes(i) && !regressions.includes(i) && !fresh.includes(i))
  return (
    <Stack gap="md">
      <Row justify="between">
        <Stack gap="none">
          <Text weight="semibold">{CURRENT_WORKTREE}</Text>
          <Text size="xs" muted>webshop · web-frontend, web-api · Acme (sentry.io)</Text>
        </Stack>
        <IconButton icon="settings" label="Settings" onPress={() => set(bSettings, true)} />
      </Row>
      <ConnectionWarning />
      <LastAction />
      <Section title="Linked to this worktree" count={linked.length} items={linked} empty="Nothing linked. Link a Sentry issue below, or start a worktree from one." />
      <Section title="Regressions" count={regressions.length} items={regressions} tone="danger" />
      <Section title="New" count={fresh.length} items={fresh} tone="warning" />
      <Section title="Other unresolved" count={rest.length} items={rest} collapsed />
    </Stack>
  )
} }

function Section({ title, count, items, empty, tone, collapsed }: { title: string; count: number; items: Issue[]; empty?: string; tone?: 'danger' | 'warning'; collapsed?: boolean }) {
  return (
    <Stack gap="xs">
      <Row gap="xs"><Text weight="semibold" size="sm">{title}</Text><Badge tone={count ? tone ?? 'neutral' : 'neutral'}>{count}</Badge></Row>
      {!items.length && empty ? <Text size="xs" muted>{empty}</Text> : null}
      {collapsed
        ? <Collapsible title={`Show ${count}`} defaultOpen={false}>{items.map((i) => <BItem issue={i} />)}</Collapsible>
        : items.map((i) => <BItem issue={i} />)}
    </Stack>
  )
}

function BItem({ issue }: { issue: Issue }) {
  const open = read(bExpanded) === issue.id
  return (
    <Box border radius="md" padding="sm">
      <Stack gap="xs">
        <Row justify="between" align="start">
          <Stack gap="none">
            <Text size="sm" weight="medium">{issue.title}</Text>
            <Text size="xs" muted>{issue.shortId} · {compact(issue.events)} events · {compact(issue.users)} users · {issue.trend}</Text>
          </Stack>
          <IconButton icon={open ? 'collapse' : 'expand'} label={open ? 'Collapse' : 'Expand'} size="sm" variant="ghost" onPress={() => set(bExpanded, open ? null : issue.id)} />
        </Row>
        {open ? (
          <Stack gap="sm">
            <Row gap="xs"><StatusBadge issue={issue} /><Text size="xs" muted>{issue.culprit}</Text></Row>
            <StackTrace issue={issue} />
            <Collapsible title="Breadcrumbs & tags"><Stack gap="sm"><Breadcrumbs issue={issue} /><Tags issue={issue} /></Stack></Collapsible>
            <Collapsible title="Details"><IssueFacts issue={issue} /></Collapsible>
            <Collapsible title={`Comments (${issue.comments.length})`}><Comments issue={issue} /></Collapsible>
            <TriageControls issue={issue} layout="toolbar" />
            {read(bStarting) === issue.id
              ? <StartWorktreeForm issue={issue} onDone={() => set(bStarting, null)} />
              : <Button size="sm" icon="branch" onPress={() => { prepareStartWorktree(issue); set(bStarting, issue.id) }}>Start worktree…</Button>}
          </Stack>
        ) : null}
      </Stack>
    </Box>
  )
}

// ============================================================================
// C: Triage inbox. One Sentry issue at a time, big decisions, "next" moves on.
// The queue below is a compact list; filters are a radio row. Built for
// working down a backlog rather than browsing.
// ============================================================================

const cFilter = atom('unresolved')
const cIndex = atom(0)
const cStarting = atom(false)
const cSettings = atom(false)

export const VariantC = { name: 'Triage inbox', render: () => {
  if (read(cSettings)) {
    return (
      <Stack gap="md">
        <Button size="sm" variant="ghost" icon="collapse" onPress={() => set(cSettings, false)}>Back to inbox</Button>
        <LastAction />
        <Tabs label="Settings" defaultValue="repos">
          <Tab value="repos" label="Repos"><ReposSection /></Tab>
          <Tab value="connections" label="Connections"><ConnectionsSection /></Tab>
        </Tabs>
      </Stack>
    )
  }
  const queue = issuesFor(read(repoFilter), read(cFilter))
  const idx = Math.min(read(cIndex), Math.max(0, queue.length - 1))
  const issue = queue[idx]
  const go = (d: number) => { set(cIndex, (idx + d + queue.length) % queue.length); set(cStarting, false) }
  return (
    <Stack gap="sm">
      <Row justify="between">
        <Select label="Repo" labelHidden value={read(repoFilter)} options={repoOptions()} onChange={(v) => { set(repoFilter, v); set(cIndex, 0) }} />
        <IconButton icon="settings" label="Settings" onPress={() => set(cSettings, true)} />
      </Row>
      <RadioGroup label="Queue" labelHidden orientation="horizontal" value={read(cFilter)}
        options={FILTERS.slice(0, 5).map((f) => ({ value: f.value, label: `${f.label} (${issuesFor(read(repoFilter), f.value).length})` }))}
        onChange={(v) => { set(cFilter, v); set(cIndex, 0) }} />
      <ConnectionWarning />
      <LastAction />
      {!issue ? <EmptyState icon="check" title="Inbox zero" description="Nothing left in this queue." /> : (
        <Box border radius="lg" padding="md" background="card">
          <Stack gap="sm">
            <Row justify="between">
              <IconButton icon="collapse" label="Previous" size="sm" onPress={() => go(-1)} />
              <Text size="xs" muted>{idx + 1} of {queue.length}</Text>
              <IconButton icon="next" label="Next" size="sm" onPress={() => go(1)} />
            </Row>
            <Row gap="xs"><StatusBadge issue={issue} /><Text size="xs" muted>{issue.shortId} · {issue.project}</Text></Row>
            <Heading level={3}>{issue.title}</Heading>
            <Text size="xs" muted>{compact(issue.events)} events · {compact(issue.users)} users · last {issue.lastRelease} · {issue.trend}</Text>
            <StackTrace issue={issue} />
            <Separator />
            <Row gap="xs" wrap>
              <Button icon="branch" onPress={() => { prepareStartWorktree(issue); set(cStarting, true) }}>Fix in worktree</Button>
              <Button variant="outline" icon="check" onPress={() => go(1)}>Skip</Button>
            </Row>
            {read(cStarting) ? <StartWorktreeForm issue={issue} onDone={() => set(cStarting, false)} /> : null}
            <TriageControls issue={issue} layout="stacked" />
            <Collapsible title="Breadcrumbs, tags, details"><Stack gap="sm"><Breadcrumbs issue={issue} /><Tags issue={issue} /><IssueFacts issue={issue} /></Stack></Collapsible>
            <Collapsible title={`Comments (${issue.comments.length})`}><Comments issue={issue} /></Collapsible>
          </Stack>
        </Box>
      )}
      {queue.length > 1 ? (
        <List label="Up next">
          {queue.map((q, n) => n === idx ? null : (
            <ListItem title={`${q.shortId} · ${q.title}`} description={`${STATUS_LABEL[q.status]} · ${compact(q.events)} events`} onPress={() => { set(cIndex, n); set(cStarting, false) }} />
          ))}
        </List>
      ) : null}
    </Stack>
  )
} }

export const VARIANTS = { A: VariantA, B: VariantB, C: VariantC, C2: VariantC2, C3: VariantC3 } as const

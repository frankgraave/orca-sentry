// PROTOTYPE, throw away. Variant C3: the triage inbox with strict component discipline.
// Rules: screens instead of fold-outs (Inbox → Issue → Start worktree, plus Settings);
// every screen has the same header row; Tabs switch, Buttons act, a List lists;
// one solid button per screen, every other action an outline button in one row of equals;
// no Selects outside the Start worktree form, no Collapsibles anywhere.
import {
  atom, read, set, update, shell,
  Badge, Box, Button, Callout, CodeView, EmptyState, Grid, Heading, IconButton, Input, KeyValue, List, ListItem, RelativeTime,
  Row, Select, Separator, Stack, Tab, Table, Tabs, Text, Textarea
} from 'orca'
import { AGENTS, CURRENT_REPO, CURRENT_WORKTREE, ME, compact, connections, renderPrompt, repos, worktreeName, type Issue } from './data'
import { ConnectionsSection, ReposSection, issues, triage } from './shared'

// ---- State -----------------------------------------------------------------

type Screen = { name: 'inbox' } | { name: 'issue'; id: string } | { name: 'start'; id: string } | { name: 'settings' }
const screen = atom<Screen>({ name: 'inbox' })
const queue = atom('c3.queue', 'inbox', { persist: 'plugin' })
const section = atom('trace')
const skipped = atom<Record<string, number>>('c3.skipped', {}, { persist: 'plugin' })
const lastSync = atom(Date.now() - 40_000)
const notice = atom<{ text: string; before: Issue[]; skippedBefore: Record<string, number> } | null>(null)
const commentDraft = atom('')
const wt = atom({ name: '', agent: 'claude', prompt: '' })

// ---- Queues ----------------------------------------------------------------

const DAY = 86_400_000
const isOpen = (i: Issue) => i.status === 'unresolved' || i.status === 'regressed'
const isSkipped = (i: Issue) => (read(skipped)[i.id] ?? 0) > Date.now()
const PRIO = { high: 0, medium: 1, low: 2 } as const

const QUEUES = [
  { value: 'inbox', label: 'Inbox', hint: 'New issues, regressions and escalations nobody has picked up · by priority', match: (i: Issue) => isOpen(i) && (i.isNew || i.status === 'regressed' || !!i.escalating) && !i.assignee && !i.linkedWorktrees.length && !isSkipped(i) },
  { value: 'mine', label: 'Mine', hint: 'Assigned to you in Sentry · by priority', match: (i: Issue) => isOpen(i) && i.assignee === ME },
  { value: 'linked', label: 'Linked', hint: `Linked to ${CURRENT_WORKTREE} · by priority`, match: (i: Issue) => i.linkedWorktrees.includes(CURRENT_WORKTREE) },
  { value: 'all', label: 'All', hint: 'Every unresolved issue in this repo · by priority', match: isOpen }
]

function items(q: string) {
  const m = QUEUES.find((x) => x.value === q)!.match
  return read(issues)
    .filter((i) => i.repoId === CURRENT_REPO && m(i))
    .sort((a, b) => (PRIO[a.priority ?? 'medium'] - PRIO[b.priority ?? 'medium']) || b.lastSeen - a.lastSeen)
}

function why(i: Issue) {
  return i.status === 'regressed' ? 'Regression' : i.escalating ? 'Escalating' : i.isNew ? 'New' : i.status === 'unresolved' ? 'Unresolved' : 'Resolved'
}

function ago(t: number) {
  const m = Math.max(1, Math.round((Date.now() - t) / 60000))
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`
}

// ---- Writes ----------------------------------------------------------------

/** Every write: remember the state, apply, show one notice with Undo, move on. */
function act(text: string, write: () => void, leave: boolean, issue: Issue) {
  set(notice, { text, before: read(issues), skippedBefore: read(skipped) })
  const list = items(read(queue))
  const next = list[list.indexOf(issue) + 1] ?? list[list.indexOf(issue) - 1]
  write()
  if (leave) set(screen, next && next.id !== issue.id ? { name: 'issue', id: next.id } : { name: 'inbox' })
}

// ---- Shared frame ----------------------------------------------------------

const toInbox = () => set(screen, { name: 'inbox' })

/** The one header shape every screen uses. */
function Header({ title, back, right }: { title: string; back?: () => void; right?: any }) {
  return (
    <Row justify="between">
      <Row gap="xs">
        {back ? <Button size="sm" variant="ghost" onPress={back}>{back === toInbox ? '‹ Inbox' : '‹ Back'}</Button> : null}
        <Text weight="semibold">{title}</Text>
      </Row>
      <Row gap="none">{right}</Row>
    </Row>
  )
}

/** The one place feedback appears. */
function Notice() {
  const n = read(notice)
  const bad = connections.find((c) => c.id === repos.find((r) => r.id === CURRENT_REPO)?.connectionId && c.status !== 'ok')
  return (
    <Stack gap="xs">
      {bad ? <Callout tone="warning" icon="warning" title={`${bad.name} unreachable`}><Text size="xs">Its repos show data from {ago(bad.lastSync)}.</Text></Callout> : null}
      {n ? (
        <Callout tone="success" icon="check" title={n.text}>
          <Row gap="xs">
            <Button size="xs" variant="outline" onPress={() => { set(issues, n.before); set(skipped, n.skippedBefore); set(notice, null) }}>Undo</Button>
            <Button size="xs" variant="ghost" onPress={() => set(notice, null)}>Dismiss</Button>
          </Row>
        </Callout>
      ) : null}
    </Stack>
  )
}

export const VariantC3 = { name: 'Triage inbox v3 (strict)', render: () => {
  const s = read(screen)
  const issue = 'id' in s ? read(issues).find((i) => i.id === s.id) : undefined
  if (s.name === 'settings') return <SettingsScreen />
  if (s.name === 'issue' && issue) return <IssueScreen issue={issue} />
  if (s.name === 'start' && issue) return <StartScreen issue={issue} />
  return <InboxScreen />
} }

// ---- Inbox -----------------------------------------------------------------

/** The same pills as the issue screen, so a row reads like a small issue. */
function ReasonPills({ issue }: { issue: Issue }) {
  const tone = issue.status === 'regressed' ? 'danger' : issue.escalating ? 'warning' : issue.isNew ? 'accent' : 'neutral'
  return [
    <Badge tone={tone}>{why(issue)}</Badge>,
    issue.priority === 'high' ? <Badge tone="warning">high priority</Badge> : null,
    issue.linkedWorktrees.includes(CURRENT_WORKTREE) ? <Badge tone="success">Linked here</Badge> : null
  ]
}

function fileOf(i: Issue) {
  const f = i.frames.find((x) => x.inApp)
  return f ? `${f.file.split('/').pop()}:${f.line}` : i.culprit
}

function InboxScreen() {
  const q = read(queue)
  const list = items(q)
  const skippedCount = read(issues).filter((i) => i.repoId === CURRENT_REPO && isSkipped(i) && isOpen(i)).length
  return (
    <Stack gap="sm">
      <Header title={`Sentry · ${CURRENT_REPO}`} right={[
        <IconButton icon="refresh" label="Refresh" size="sm" variant="ghost" onPress={() => set(lastSync, Date.now())} />,
        <IconButton icon="settings" label="Settings" size="sm" variant="ghost" onPress={() => set(screen, { name: 'settings' })} />
      ]} />
      <Row gap="xs"><Text size="xs" muted>Updated</Text><RelativeTime at={read(lastSync)} format="short" muted /></Row>
      <Notice />
      <Tabs label="Queue" value={q} onChange={(v) => set(queue, v)}>
        {QUEUES.map((x) => (
          <Tab value={x.value} label={`${x.label} ${items(x.value).length}`}>
            <Text size="xs" muted>{x.hint}</Text>
            {list.length ? (
              <List label={x.label}>
                {list.map((i) => (
                  <ListItem
                    title={i.title}
                    onPress={() => { set(screen, { name: 'issue', id: i.id }); set(section, 'trace') }}
                  >
                    <Stack gap="xs">
                      <Row gap="xs" wrap>
                        <ReasonPills issue={i} />
                      </Row>
                      <Text size="xs" muted truncate>{`${fileOf(i)} · ${compact(i.events)} events · ${ago(i.lastSeen)}`}</Text>
                    </Stack>
                  </ListItem>
                ))}
              </List>
            ) : (
              <EmptyState icon="check" title={x.value === 'inbox' ? 'Inbox zero' : 'Nothing here'}
                description={x.value === 'inbox' ? 'New issues, regressions and escalations land here.' : undefined} />
            )}
          </Tab>
        ))}
      </Tabs>
      {q === 'inbox' && skippedCount ? (
        <Row justify="center"><Button size="xs" variant="ghost" onPress={() => set(skipped, {})}>{`${skippedCount} skipped · bring back`}</Button></Row>
      ) : null}
    </Stack>
  )
}

// ---- Issue -----------------------------------------------------------------

const showFramework = atom(false)
const openedFrame = atom<string | null>(null)

function openFile(issue: Issue, f: Issue['frames'][number]) {
  // Real plugin: editor.open in the worktree. No notice: opening changes nothing in Sentry.
  set(openedFrame, `${issue.id}:${f.file}:${f.line}`)
}

/** One stat: small muted label above a larger value. */
function Stat({ label, value, tone }: { label: string; value: string; tone?: 'danger' }) {
  return (
    <Box border radius="md" paddingX="sm" paddingY="xs">
      <Stack gap="none">
        <Text size="xs" muted>{label}</Text>
        <Text size="sm" weight="semibold" tone={tone} truncate>{value}</Text>
      </Stack>
    </Box>
  )
}

function IssueScreen({ issue }: { issue: Issue }) {
  const list = items(read(queue))
  const idx = list.findIndex((i) => i.id === issue.id)
  const go = (d: number) => { const n = list[idx + d]; if (n) set(screen, { name: 'issue', id: n.id }) }
  const linkedHere = issue.linkedWorktrees.includes(CURRENT_WORKTREE)
  const inbox = read(queue) === 'inbox'
  const top = issue.frames.find((f) => f.inApp)

  return (
    <Stack gap="md">
      <Header
        title={idx >= 0 ? `${idx + 1} of ${list.length}` : issue.shortId}
        back={toInbox}
        right={[
          <IconButton icon="open-external" label="Open in Sentry" size="sm" variant="ghost" onPress={() => shell.openExternal(`https://acme.sentry.io/issues/${issue.id}/`)} />,
          <IconButton icon="collapse" label="Previous issue" size="sm" variant="ghost" disabled={idx <= 0} onPress={() => go(-1)} />,
          <IconButton icon="expand" label="Next issue" size="sm" variant="ghost" disabled={idx < 0 || idx >= list.length - 1} onPress={() => go(1)} />
        ]}
      />
      <Notice />

      {/* Identity: pills at a glance, then the title. */}
      <Stack gap="xs">
        <Row gap="xs" wrap>
          <Badge tone={issue.status === 'regressed' ? 'danger' : issue.escalating ? 'warning' : 'accent'}>{why(issue)}</Badge>
          {issue.priority ? <Badge tone={issue.priority === 'high' ? 'warning' : 'neutral'}>{`${issue.priority} priority`}</Badge> : null}
          <Badge>{issue.shortId}</Badge>
          {linkedHere ? <Badge tone="success">Linked here</Badge> : null}
        </Row>
        <Heading level={1}>{issue.title}</Heading>
        {top ? (
          <Row gap="xs">
            <Text size="sm" muted>in</Text>
            <Button size="xs" variant="ghost" icon="file" tooltip={`Open ${top.file}:${top.line} in ${CURRENT_WORKTREE}`} onPress={() => openFile(issue, top)}>{`${top.file.split('/').pop()}:${top.line}`}</Button>
          </Row>
        ) : <Text size="sm" muted>{`in ${issue.culprit}`}</Text>}
      </Stack>

      {/* Facts as their own block. */}
      <Grid columns={4} gap="xs">
        <Stat label="Events" value={compact(issue.events)} />
        <Stat label="Users" value={compact(issue.users)} />
        <Stat label="Last seen" value={ago(issue.lastSeen)} />
        <Stat label="Release" value={issue.lastRelease.split('@')[1] ?? issue.lastRelease} />
      </Grid>
      {issue.status === 'regressed' && issue.resolvedIn ? (
        <Callout tone="danger" icon="warning" title={`Came back in ${issue.lastRelease}, after it was resolved in ${issue.resolvedIn}.`} />
      ) : null}

      {/* Actions: one primary, then one row of equals. */}
      <Stack gap="xs">
        <Grid columns={1}>
        {linkedHere
          ? <Button variant="solid" tone="accent" icon="branch" onPress={() => {}}>{`Open ${CURRENT_WORKTREE}`}</Button>
          : <Button variant="solid" tone="accent" icon="branch" onPress={() => { set(wt, { name: worktreeName(issue), agent: read(wt).agent, prompt: renderPrompt(issue) }); set(screen, { name: 'start', id: issue.id }) }}>Fix in worktree</Button>}
        </Grid>
        <Grid columns={4} gap="xs">
          <Button size="sm" variant="outline" onPress={() => act(`Resolved ${issue.shortId}`, () => triage.resolve(issue, 'now'), true, issue)}>Resolve</Button>
          <Button size="sm" variant="outline" onPress={() => act(`Archived ${issue.shortId} until it escalates`, () => triage.archive(issue, 'archived_until_escalating'), true, issue)}>Archive</Button>
          <Button size="sm" variant="outline" disabled={issue.assignee === ME} onPress={() => act(`Assigned ${issue.shortId} to you`, () => triage.assign(issue, ME), inbox, issue)}>Take</Button>
          <Button size="sm" variant="outline" onPress={() => act(`Skipped ${issue.shortId} for a day`, () => update(skipped, (s) => ({ ...s, [issue.id]: Date.now() + DAY })), inbox, issue)}>Skip</Button>
        </Grid>
      </Stack>

      <Separator />

      <Tabs label="Details" value={read(section)} onChange={(v) => set(section, v)}>
        <Tab value="trace" label="Trace"><TraceTab issue={issue} /></Tab>
        <Tab value="crumbs" label="Steps"><StepsTab issue={issue} /></Tab>
        <Tab value="info" label="Info"><InfoTab issue={issue} /></Tab>
        <Tab value="activity" label={`Activity ${issue.comments.length || ''}`.trim()}><ActivityTab issue={issue} /></Tab>
      </Tabs>
    </Stack>
  )
}

/** Mock source around a few frames. Real plugin: read the file from the worktree (the worker can). */
const SOURCE: Record<string, { start: number; lines: string[] }> = {
  'src/hooks/useCheckoutSession.ts:23': { start: 20, lines: [
    'async function parseSession(res: Response) {',
    '  if (!res.ok) log.warn("session fetch failed", res.status)',
    '  // the API returns an HTML error page on 502',
    '  return JSON.parse(await res.text())',
    '}',
    '',
    'export function useCheckoutSession() {'
  ] },
  'src/hooks/useCheckoutSession.ts:41': { start: 38, lines: [
    '  useEffect(() => {',
    '    (async () => {',
    '      const res = await fetch("/api/checkout/session")',
    '      const session = await parseSession(res)',
    '      setSession(session)',
    '    })()',
    '  }, [])'
  ] },
  'src/components/cart/CartTotal.tsx:18': { start: 15, lines: [
    'export function CartTotal({ items, currency }: Props) {',
    '  const { coupon } = useCart()',
    '  const discounted = applyCoupon(items, coupon)',
    '  const total = formatPrice(sum(items.map((i) => i.price * i.qty)), currency)',
    '  return <Money value={total} />',
    '}'
  ] }
}

function sourceFor(f: Issue['frames'][number]) {
  const src = SOURCE[`${f.file}:${f.line}`]
  if (!src) return f.context ? `${String(f.line).padStart(4)} ▶ ${f.context}` : null
  return src.lines.map((l, n) => `${String(src.start + n).padStart(4)} ${src.start + n === f.line ? '▶' : ' '} ${l}`).join('\n')
}

/** Trace: frames, crash first; in-app frames open in the worktree; the selected frame's source below. */
function TraceTab({ issue }: { issue: Issue }) {
  const frames = read(showFramework) ? issue.frames : issue.frames.filter((f) => f.inApp)
  const hidden = issue.frames.length - issue.frames.filter((f) => f.inApp).length
  const key = (f: Issue['frames'][number]) => `${issue.id}:${f.file}:${f.line}`
  const selected = issue.frames.find((f) => key(f) === read(openedFrame)) ?? issue.frames.find((f) => f.inApp)
  const code = selected ? sourceFor(selected) : null
  return (
    <Stack gap="sm">
      <List label="Frames">
        {frames.map((f) => (
          <ListItem
            icon={f.inApp ? 'file' : 'package'}
            title={`${f.fn}()`}
            description={`${f.file}:${f.line}`}
            current={selected === f}
            disabled={!f.inApp}
            onPress={f.inApp ? () => openFile(issue, f) : undefined}
          />
        ))}
      </List>
      <Row justify="between">
        <Text size="xs" muted>{hidden ? `${hidden} framework frames ${read(showFramework) ? 'shown' : 'hidden'}` : 'All frames are in-app'}</Text>
        {hidden ? <Button size="xs" variant="ghost" onPress={() => set(showFramework, !read(showFramework))}>{read(showFramework) ? 'Hide framework' : 'Show framework'}</Button> : null}
      </Row>
      {selected && code ? (
        <Stack gap="xs">
          <Text size="sm" weight="semibold">{`${selected.file.split('/').pop()}:${selected.line}`}</Text>
          <CodeView language="typescript" code={code} />
        </Stack>
      ) : null}
    </Stack>
  )
}

/** Steps: breadcrumbs as a timeline table, the error last. */
function StepsTab({ issue }: { issue: Issue }) {
  if (!issue.breadcrumbs.length) return <EmptyState icon="activity" title="No steps recorded" description="This event has no breadcrumbs." />
  const rows = issue.breadcrumbs.map((b, n) => {
    const [time, type, ...msg] = b.split(' ')
    return { key: String(n), cells: { time, type, message: msg.join(' ') } }
  })
  return (
    <Stack gap="xs">
      <Table label="Breadcrumbs" maxHeight="lg"
        columns={[
          { key: 'time', label: 'Time', width: 'sm' },
          { key: 'type', label: 'Type', width: 'sm', hideBelow: 'sm' },
          { key: 'message', label: 'What happened', minWidth: 'md' }
        ]}
        rows={rows} />
      <Text size="xs" muted>Oldest first. The last step is the error itself.</Text>
    </Stack>
  )
}

/** Info: one table per group, the group name as the column header. */
function InfoTable({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <Table label={title}
      columns={[{ key: 'k', label: title, width: 'md' }, { key: 'v', label: 'Value', minWidth: 'md' }]}
      rows={rows.map(([k, v], n) => ({ key: String(n), cells: { k, v } }))} />
  )
}

function InfoTab({ issue }: { issue: Issue }) {
  const linkedHere = issue.linkedWorktrees.includes(CURRENT_WORKTREE)
  const tags = issue.tags.filter((t) => t.key !== 'environment')
  return (
    <Stack gap="md">
      <InfoTable title="History" rows={[
        ['First seen', `${ago(issue.firstSeen)} in ${issue.firstRelease}`],
        ['Last seen', `${ago(issue.lastSeen)} in ${issue.lastRelease}`],
        ...(issue.resolvedIn ? [['Resolved in', issue.resolvedIn] as [string, string]] : []),
        ['Status', why(issue)]
      ]} />
      <InfoTable title="Where" rows={[
        ['Project', issue.project],
        ['Culprit', issue.culprit],
        ['Level', issue.level],
        ['Environment', issue.tags.find((t) => t.key === 'environment')?.value ?? 'production']
      ]} />
      {tags.length ? <InfoTable title="Tags" rows={tags.map((t) => [t.key, t.value] as [string, string])} /> : null}
      <InfoTable title="Ownership" rows={[
        ['Assignee', issue.assignee ?? 'Nobody'],
        ['Worktrees', issue.linkedWorktrees.join(', ') || 'None']
      ]} />
      <Button size="sm" variant="outline" icon="link" onPress={() => act(`${linkedHere ? 'Unlinked' : 'Linked'} ${issue.shortId} ${linkedHere ? 'from' : 'to'} ${CURRENT_WORKTREE}`, () => triage.link(issue), false, issue)}>
        {linkedHere ? `Unlink from ${CURRENT_WORKTREE}` : `Link to ${CURRENT_WORKTREE}`}
      </Button>
    </Stack>
  )
}

/** Activity: what happened to the issue in Sentry, comments included, newest first. */
function ActivityTab({ issue }: { issue: Issue }) {
  const events: { at: number; icon: any; title: string; description: string }[] = [
    { at: issue.firstSeen, icon: 'flag', title: 'First seen', description: `in ${issue.firstRelease}` },
    ...(issue.resolvedIn ? [
      { at: issue.firstSeen + (issue.lastSeen - issue.firstSeen) * 0.6, icon: 'check' as const, title: 'Resolved', description: `in ${issue.resolvedIn}` },
      { at: issue.lastSeen - 3_600_000, icon: 'warning' as const, title: 'Regressed', description: `came back in ${issue.lastRelease}` }
    ] : []),
    ...(issue.assignee ? [{ at: issue.firstSeen + 3_600_000, icon: 'agent' as const, title: `Assigned to ${issue.assignee}`, description: '' }] : []),
    ...issue.linkedWorktrees.map((w) => ({ at: Date.now() - 7_200_000, icon: 'branch' as const, title: `Linked to ${w}`, description: 'in Orca' })),
    ...issue.comments.map((c) => ({ at: c.at, icon: 'edit' as const, title: c.who, description: c.text }))
  ].sort((a, b) => b.at - a.at)
  return (
    <Stack gap="sm">
      <Textarea label="Comment" labelHidden placeholder="Comment on this Sentry issue…" rows={2} value={read(commentDraft)} onChange={(v) => set(commentDraft, v)} />
      <Row justify="end">
        <Button size="sm" variant="outline" disabled={!read(commentDraft).trim()} onPress={() => { act('Comment posted to Sentry', () => triage.comment(issue, read(commentDraft)), false, issue); set(commentDraft, '') }}>Comment</Button>
      </Row>
      <List label="Activity">
        {events.map((e) => <ListItem icon={e.icon} title={e.title} description={`${e.description}${e.description ? ' · ' : ''}${ago(e.at)}`} />)}
      </List>
    </Stack>
  )
}

// ---- Start worktree ----------------------------------------------------------

function StartScreen({ issue }: { issue: Issue }) {
  const v = read(wt)
  return (
    <Stack gap="md">
      <Header title="Fix in worktree" back={() => set(screen, { name: 'issue', id: issue.id })} />
      <Text size="xs" muted>{`${issue.shortId} · ${issue.title}`}</Text>
      <Input label="Worktree" value={v.name} onChange={(name) => set(wt, { ...v, name })} />
      <Select label="Agent" value={v.agent} options={AGENTS} onChange={(agent) => set(wt, { ...v, agent })} />
      <Textarea label="Prompt" rows={7} value={v.prompt} disabled={v.agent === 'none'} onChange={(prompt) => set(wt, { ...v, prompt })} />
      <Text size="xs" muted>Branches from main. The Sentry issue is linked to the new worktree.</Text>
      <Button variant="solid" tone="accent" icon="play" onPress={() => {
        act(`Created ${v.name} and linked ${issue.shortId}`, () => triage.link(issue), read(queue) === 'inbox', issue)
        if (read(queue) !== 'inbox') set(screen, { name: 'issue', id: issue.id })
      }}>Create worktree</Button>
    </Stack>
  )
}

// ---- Settings ------------------------------------------------------------------

function SettingsScreen() {
  return (
    <Stack gap="md">
      <Header title="Sentry settings" back={toInbox} />
      <Tabs label="Settings" defaultValue="repos">
        <Tab value="repos" label="Repos"><ReposSection /></Tab>
        <Tab value="connections" label="Connections"><ConnectionsSection /></Tab>
      </Tabs>
    </Stack>
  )
}

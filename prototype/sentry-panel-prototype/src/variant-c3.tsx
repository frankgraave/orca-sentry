// PROTOTYPE, throw away. Variant C3: the triage inbox with strict component discipline.
// Rules: screens instead of fold-outs (Inbox → Issue → Start worktree, plus Settings);
// every screen has the same header row; Tabs switch, Buttons act, a List lists;
// one solid button per screen, every other action an outline button in one action bar;
// no Selects outside the Start worktree form, no Collapsibles anywhere.
import {
  atom, read, set, update, shell,
  Badge, Button, Callout, CodeView, EmptyState, Heading, IconButton, Input, KeyValue, List, ListItem,
  Row, Select, Separator, Stack, Tab, Tabs, Text, Textarea
} from 'orca'
import { AGENTS, CURRENT_REPO, CURRENT_WORKTREE, ME, PROJECTS_WITH_RELEASES, compact, connections, renderPrompt, repos, worktreeName, type Issue } from './data'
import { ConnectionsSection, ReposSection, issues, triage } from './shared'

// ---- State -----------------------------------------------------------------

type Screen = { name: 'inbox' } | { name: 'issue'; id: string } | { name: 'start'; id: string } | { name: 'settings' }
const screen = atom<Screen>({ name: 'inbox' })
const queue = atom('c3.queue', 'inbox', { persist: 'plugin' })
const section = atom('trace')
const moreActions = atom(false)
const skipped = atom<Record<string, number>>('c3.skipped', {}, { persist: 'plugin' })
const notice = atom<{ text: string; before: Issue[]; skippedBefore: Record<string, number> } | null>(null)
const commentDraft = atom('')
const wt = atom({ name: '', agent: 'claude', prompt: '' })

// ---- Queues ----------------------------------------------------------------

const DAY = 86_400_000
const isOpen = (i: Issue) => i.status === 'unresolved' || i.status === 'regressed'
const isSkipped = (i: Issue) => (read(skipped)[i.id] ?? 0) > Date.now()
const PRIO = { high: 0, medium: 1, low: 2 } as const

const QUEUES = [
  { value: 'inbox', label: 'Inbox', match: (i: Issue) => isOpen(i) && (i.isNew || i.status === 'regressed' || !!i.escalating) && !i.assignee && !i.linkedWorktrees.length && !isSkipped(i) },
  { value: 'mine', label: 'Mine', match: (i: Issue) => isOpen(i) && i.assignee === ME },
  { value: 'linked', label: 'Linked', match: (i: Issue) => i.linkedWorktrees.includes(CURRENT_WORKTREE) },
  { value: 'all', label: 'All', match: isOpen }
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
  set(moreActions, false)
  if (leave) set(screen, next && next.id !== issue.id ? { name: 'issue', id: next.id } : { name: 'inbox' })
}

// ---- Shared frame ----------------------------------------------------------

/** The one header shape every screen uses. */
function Header({ title, back, right }: { title: string; back?: () => void; right?: any }) {
  return (
    <Row justify="between">
      <Row gap="xs">
        {back ? <IconButton icon="collapse" label="Back" size="sm" variant="ghost" onPress={back} /> : null}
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
        <Callout tone="success" icon="check">
          <Row justify="between">
            <Text size="xs">{n.text}</Text>
            <Button size="xs" variant="ghost" onPress={() => { set(issues, n.before); set(skipped, n.skippedBefore); set(notice, null) }}>Undo</Button>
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

function InboxScreen() {
  const q = read(queue)
  const list = items(q)
  const skippedCount = read(issues).filter((i) => i.repoId === CURRENT_REPO && isSkipped(i) && isOpen(i)).length
  return (
    <Stack gap="sm">
      <Header title={`Sentry · ${CURRENT_REPO}`} right={[
        <IconButton icon="refresh" label="Refresh" size="sm" variant="ghost" />,
        <IconButton icon="settings" label="Settings" size="sm" variant="ghost" onPress={() => set(screen, { name: 'settings' })} />
      ]} />
      <Notice />
      <Tabs label="Queue" value={q} onChange={(v) => set(queue, v)}>
        {QUEUES.map((x) => (
          <Tab value={x.value} label={`${x.label} ${items(x.value).length}`}>
            {list.length ? (
              <List label={x.label}>
                {list.map((i) => (
                  <ListItem
                    icon={i.status === 'regressed' ? 'warning' : i.escalating ? 'zap' : i.isNew ? 'bell' : 'bug'}
                    title={i.title}
                    description={`${why(i)} · ${i.shortId} · ${compact(i.events)} events · ${ago(i.lastSeen)}`}
                    onPress={() => { set(screen, { name: 'issue', id: i.id }); set(section, 'trace'); set(moreActions, false) }}
                  />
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

function IssueScreen({ issue }: { issue: Issue }) {
  const list = items(read(queue))
  const idx = list.findIndex((i) => i.id === issue.id)
  const go = (d: number) => { const n = list[idx + d]; if (n) { set(screen, { name: 'issue', id: n.id }); set(moreActions, false) } }
  const linkedHere = issue.linkedWorktrees.includes(CURRENT_WORKTREE)
  const inbox = read(queue) === 'inbox'
  const hasReleases = PROJECTS_WITH_RELEASES.includes(issue.project)
  const frames = issue.frames.filter((f) => f.inApp)

  return (
    <Stack gap="md">
      <Header
        title={idx >= 0 ? `${idx + 1} of ${list.length}` : issue.shortId}
        back={() => set(screen, { name: 'inbox' })}
        right={[
          <IconButton icon="collapse" label="Previous issue" size="sm" variant="ghost" disabled={idx <= 0} onPress={() => go(-1)} />,
          <IconButton icon="next" label="Next issue" size="sm" variant="ghost" disabled={idx < 0 || idx >= list.length - 1} onPress={() => go(1)} />
        ]}
      />
      <Notice />

      {/* Identity: what is it, why is it here. */}
      <Stack gap="xs">
        <Row gap="xs"><Badge tone={issue.status === 'regressed' ? 'danger' : issue.escalating ? 'warning' : 'accent'}>{why(issue)}</Badge>{linkedHere ? <Badge tone="success">Linked here</Badge> : null}</Row>
        <Heading level={3}>{issue.title}</Heading>
        <Text size="xs" muted>{`${issue.shortId} · ${compact(issue.events)} events · ${compact(issue.users)} users · ${ago(issue.lastSeen)} in ${issue.lastRelease}`}</Text>
        {issue.status === 'regressed' && issue.resolvedIn ? <Text size="xs" tone="danger">{`Came back in ${issue.lastRelease} after being resolved in ${issue.resolvedIn}.`}</Text> : null}
      </Stack>

      {/* The one action bar. */}
      <Stack gap="xs">
        {linkedHere
          ? <Button tone="accent" icon="branch" onPress={() => set(notice, { text: `Switched to ${CURRENT_WORKTREE}`, before: read(issues), skippedBefore: read(skipped) })}>{`Open ${CURRENT_WORKTREE}`}</Button>
          : <Button tone="accent" icon="branch" onPress={() => { set(wt, { name: worktreeName(issue), agent: read(wt).agent, prompt: renderPrompt(issue) }); set(screen, { name: 'start', id: issue.id }) }}>Fix in worktree</Button>}
        {!read(moreActions) ? (
          <Row gap="xs" wrap>
            <Button size="sm" variant="outline" onPress={() => act(`Resolved ${issue.shortId}`, () => triage.resolve(issue, 'now'), true, issue)}>Resolve</Button>
            <Button size="sm" variant="outline" onPress={() => act(`Archived ${issue.shortId} until it escalates`, () => triage.archive(issue, 'archived_until_escalating'), true, issue)}>Archive</Button>
            <Button size="sm" variant="outline" disabled={issue.assignee === ME} onPress={() => act(`Assigned ${issue.shortId} to you`, () => triage.assign(issue, ME), inbox, issue)}>Take</Button>
            <Button size="sm" variant="outline" onPress={() => act(`Skipped ${issue.shortId} for a day`, () => update(skipped, (s) => ({ ...s, [issue.id]: Date.now() + DAY })), inbox, issue)}>Skip</Button>
            <Button size="sm" variant="outline" onPress={() => set(moreActions, true)}>More</Button>
          </Row>
        ) : (
          <Row gap="xs" wrap>
            {hasReleases ? <Button size="sm" variant="outline" onPress={() => act(`Resolved ${issue.shortId} in the next release`, () => triage.resolve(issue, 'next'), true, issue)}>Resolve next release</Button> : null}
            <Button size="sm" variant="outline" onPress={() => act(`Archived ${issue.shortId} for good`, () => triage.archive(issue, 'archived_forever'), true, issue)}>Archive for good</Button>
            <Button size="sm" variant="outline" onPress={() => act(`${linkedHere ? 'Unlinked' : 'Linked'} ${issue.shortId}`, () => triage.link(issue), inbox && !linkedHere, issue)}>{linkedHere ? 'Unlink' : 'Link here'}</Button>
            <Button size="sm" variant="outline" onPress={() => shell.openExternal(`https://acme.sentry.io/issues/${issue.id}/`)}>Open in Sentry</Button>
            <Button size="sm" variant="outline" onPress={() => set(moreActions, false)}>Less</Button>
          </Row>
        )}
      </Stack>

      <Separator />

      {/* Evidence: one tab strip, nothing folded. */}
      <Tabs label="Details" value={read(section)} onChange={(v) => set(section, v)}>
        <Tab value="trace" label="Trace">
          <CodeView language="text" maxHeight="lg"
            code={(frames.length ? frames : issue.frames).map((f) => `${f.fn}  ${f.file}:${f.line}${f.context ? `\n    ${f.context}` : ''}`).join('\n')
              + (issue.frames.length > frames.length ? `\n\n+ ${issue.frames.length - frames.length} framework frames` : '')} />
        </Tab>
        <Tab value="crumbs" label="Steps">
          {issue.breadcrumbs.length ? <CodeView language="text" maxHeight="lg" code={issue.breadcrumbs.join('\n')} /> : <Text size="xs" muted>No breadcrumbs on this event.</Text>}
        </Tab>
        <Tab value="info" label="Info">
          <KeyValue items={[
            { label: 'Culprit', value: issue.culprit },
            { label: 'Project', value: issue.project },
            { label: 'First seen', value: `${ago(issue.firstSeen)} in ${issue.firstRelease}` },
            { label: 'Assignee', value: issue.assignee ?? 'Nobody' },
            { label: 'Worktrees', value: issue.linkedWorktrees.join(', ') || 'None' },
            ...issue.tags.map((t) => ({ label: t.key, value: t.value }))
          ]} />
        </Tab>
        <Tab value="comments" label={`Notes ${issue.comments.length}`}>
          <Stack gap="sm">
            {issue.comments.length ? <List label="Comments">{issue.comments.map((c) => <ListItem title={c.who} description={c.text} />)}</List> : null}
            <Textarea label="Comment" labelHidden placeholder="Add a comment to the Sentry issue…" rows={2} value={read(commentDraft)} onChange={(v) => set(commentDraft, v)} />
            <Row justify="end"><Button size="sm" variant="outline" disabled={!read(commentDraft).trim()} onPress={() => { act('Comment posted', () => triage.comment(issue, read(commentDraft)), false, issue); set(commentDraft, '') }}>Post</Button></Row>
          </Stack>
        </Tab>
      </Tabs>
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
      <Button tone="accent" icon="play" onPress={() => {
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
      <Header title="Sentry settings" back={() => set(screen, { name: 'inbox' })} />
      <Tabs label="Settings" defaultValue="repos">
        <Tab value="repos" label="Repos"><ReposSection /></Tab>
        <Tab value="connections" label="Connections"><ConnectionsSection /></Tab>
      </Tabs>
    </Stack>
  )
}

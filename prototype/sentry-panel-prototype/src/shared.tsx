// PROTOTYPE, throw away. Shared state and widgets for the three panel variants.
import {
  atom, read, set, update, shell,
  Badge, Box, Button, Callout, CodeView, Field, Input, KeyValue, List, ListItem, Row, Select, Stack, Switch, Text, Textarea
} from 'orca'
import {
  AGENTS, CURRENT_REPO, CURRENT_WORKTREE, MAPPING_LABEL, ME, STATUS_LABEL, STATUS_TONE,
  compact, connections, initialIssues, renderPrompt, repos, stackText, worktreeName,
  type Issue, type IssueStatus
} from './data'

export const issues = atom<Issue[]>(initialIssues)
/** Last stubbed mutation, shown so the user sees what the real plugin would send. */
export const lastAction = atom<string | null>(null)
export const repoFilter = atom<string>(CURRENT_REPO)

export function findIssue(id: string | null) {
  return id ? read(issues).find((i) => i.id === id) ?? null : null
}

function patch(id: string, change: Partial<Issue>, label: string) {
  update(issues, (list) => list.map((i) => (i.id === id ? { ...i, ...change } : i)))
  set(lastAction, label)
}

export const triage = {
  resolve: (i: Issue, how: string) =>
    patch(i.id, { status: (how === 'next' ? 'resolved-next' : 'resolved') as IssueStatus },
      how === 'next' ? `PUT ${i.shortId} status=resolved, inNextRelease=true` : `PUT ${i.shortId} status=resolved`),
  archive: (i: Issue, how: string) => patch(i.id, { status: 'ignored' }, `PUT ${i.shortId} status=ignored, substatus=${how}`),
  reopen: (i: Issue) => patch(i.id, { status: 'unresolved' }, `PUT ${i.shortId} status=unresolved`),
  assign: (i: Issue, who: string) => patch(i.id, { assignee: who === 'none' ? null : who }, `PUT ${i.shortId} assignedTo=${who === 'none' ? '""' : who}`),
  comment: (i: Issue, text: string) =>
    patch(i.id, { comments: [...i.comments, { who: ME, text, at: Date.now() }] }, `POST ${i.shortId}/comments`),
  link: (i: Issue) =>
    patch(i.id, { linkedWorktrees: i.linkedWorktrees.includes(CURRENT_WORKTREE) ? i.linkedWorktrees.filter((w) => w !== CURRENT_WORKTREE) : [...i.linkedWorktrees, CURRENT_WORKTREE] },
      `${i.linkedWorktrees.includes(CURRENT_WORKTREE) ? 'Unlinked' : 'Linked'} ${i.shortId} ${i.linkedWorktrees.includes(CURRENT_WORKTREE) ? 'from' : 'to'} ${CURRENT_WORKTREE}`)
}

export function issuesFor(repoId: string, filter: string, query = '') {
  const q = query.trim().toLowerCase()
  return read(issues).filter((i) => {
    if (repoId !== 'all' && i.repoId !== repoId) return false
    if (q && !`${i.shortId} ${i.title} ${i.culprit}`.toLowerCase().includes(q)) return false
    switch (filter) {
      case 'unresolved': return i.status === 'unresolved' || i.status === 'regressed'
      case 'regressed': return i.status === 'regressed'
      case 'new': return i.isNew && i.status !== 'resolved'
      case 'mine': return i.assignee === ME && !i.status.startsWith('resolved')
      case 'linked': return i.linkedWorktrees.includes(CURRENT_WORKTREE)
      case 'resolved': return i.status.startsWith('resolved') || i.status === 'ignored'
      default: return true
    }
  })
}

export const FILTERS = [
  { value: 'unresolved', label: 'Unresolved' },
  { value: 'regressed', label: 'Regressions' },
  { value: 'new', label: 'New' },
  { value: 'mine', label: 'Assigned to me' },
  { value: 'linked', label: 'Linked to this worktree' },
  { value: 'resolved', label: 'Resolved / archived' }
]

export function repoOptions() {
  return [
    ...repos.filter((r) => r.status === 'auto' || r.status === 'manual').map((r) => ({ value: r.id, label: r.id === CURRENT_REPO ? `${r.name} (this worktree)` : r.name })),
    { value: 'all', label: 'All mapped repos' }
  ]
}

export function StatusBadge({ issue }: { issue: Issue }) {
  return <Badge tone={STATUS_TONE[issue.status]}>{STATUS_LABEL[issue.status]}</Badge>
}

export function LastAction() {
  const a = read(lastAction)
  if (!a) return null
  return (
    <Callout tone="accent" icon="info" title="Prototype: would send">
      <Row justify="between">
        <Text size="xs">{a}</Text>
        <Button size="xs" variant="ghost" onPress={() => set(lastAction, null)}>OK</Button>
      </Row>
    </Callout>
  )
}

export function ConnectionWarning() {
  const bad = connections.filter((c) => c.status !== 'ok')
  if (!bad.length) return null
  return (
    <Stack gap="xs">
      {bad.map((c) => (
        <Callout tone={c.status === 'rejected' ? 'danger' : 'warning'} icon="warning" title={c.status === 'rejected' ? `${c.name}: token rejected` : `${c.name} unreachable`}>
          <Text size="xs">{c.status === 'rejected' ? 'Replace the token to resume syncing.' : `Showing data from ${Math.round((Date.now() - c.lastSync) / 60000)} min ago. Retrying.`}</Text>
        </Callout>
      ))}
    </Stack>
  )
}

// ---- Issue detail pieces ---------------------------------------------------

export function IssueFacts({ issue }: { issue: Issue }) {
  return (
    <KeyValue items={[
      { label: 'Project', value: issue.project },
      { label: 'Events / users', value: `${compact(issue.events)} / ${compact(issue.users)}` },
      { label: 'Trend (7d)', value: issue.trend, code: true },
      { label: 'First seen', value: `${Math.round((Date.now() - issue.firstSeen) / 86400000)}d ago in ${issue.firstRelease}` },
      { label: 'Last seen', value: `${Math.max(1, Math.round((Date.now() - issue.lastSeen) / 60000))} min ago in ${issue.lastRelease}` },
      { label: 'Assignee', value: issue.assignee ?? 'Unassigned' },
      { label: 'Linked worktrees', value: issue.linkedWorktrees.join(', ') || 'None' }
    ]} />
  )
}

const showSystem = atom(false)
export function StackTrace({ issue }: { issue: Issue }) {
  return (
    <Stack gap="xs">
      <Row justify="between">
        <Text size="xs" muted>{issue.culprit}</Text>
        <Switch label="System frames" checked={read(showSystem)} onChange={(v) => set(showSystem, v)} />
      </Row>
      <CodeView code={stackText(issue.frames, read(showSystem))} language="text" maxHeight="md" />
      <Text size="xs" muted>▶ = in-app frame. In the real plugin, in-app frames link to the file in this worktree.</Text>
    </Stack>
  )
}

export function Breadcrumbs({ issue }: { issue: Issue }) {
  return issue.breadcrumbs.length
    ? <CodeView code={issue.breadcrumbs.join('\n')} language="text" maxHeight="sm" />
    : <Text size="xs" muted>No breadcrumbs on this event.</Text>
}

export function Tags({ issue }: { issue: Issue }) {
  return issue.tags.length
    ? <KeyValue items={issue.tags.map((t) => ({ label: t.key, value: t.value }))} />
    : <Text size="xs" muted>No tags.</Text>
}

const commentDraft = atom('')
export function Comments({ issue }: { issue: Issue }) {
  return (
    <Stack gap="sm">
      {issue.comments.length ? (
        <List label="Comments">
          {issue.comments.map((c) => <ListItem title={c.who} description={c.text} />)}
        </List>
      ) : <Text size="xs" muted>No comments yet.</Text>}
      <Textarea label="Add a comment" labelHidden placeholder="Add a comment…" rows={2} value={read(commentDraft)} onChange={(v) => set(commentDraft, v)} />
      <Row justify="end">
        <Button size="sm" disabled={!read(commentDraft).trim()} onPress={() => { triage.comment(issue, read(commentDraft)); set(commentDraft, '') }}>Comment</Button>
      </Row>
    </Stack>
  )
}

/** Triage controls. `layout` lets each variant decide how loud they are. */
export function TriageControls({ issue, layout }: { issue: Issue; layout: 'toolbar' | 'stacked' }) {
  const resolved = issue.status.startsWith('resolved') || issue.status === 'ignored'
  const linked = issue.linkedWorktrees.includes(CURRENT_WORKTREE)
  const resolve = resolved
    ? <Button size="sm" variant="outline" icon="refresh" onPress={() => triage.reopen(issue)}>Reopen</Button>
    : <Select label="Resolve" labelHidden placeholder="Resolve…" value="" options={[
        { value: 'now', label: 'Resolve' },
        { value: 'next', label: 'Resolve in next release' }
      ]} onChange={(v) => triage.resolve(issue, v)} />
  const archive = <Select label="Archive" labelHidden placeholder="Archive…" value="" disabled={resolved} options={[
    { value: 'archived_until_escalating', label: 'Until escalating' },
    { value: 'archived_forever', label: 'Forever' },
    { value: 'archived_until_condition_met', label: 'For 24 hours' }
  ]} onChange={(v) => triage.archive(issue, v)} />
  const assign = <Select label="Assignee" labelHidden placeholder="Assign…" value="" options={[
    { value: ME, label: 'Assign to me' },
    { value: 'Team Frontend', label: 'Team Frontend' },
    { value: 'Sanne de Vries', label: 'Sanne de Vries' },
    { value: 'none', label: 'Unassign' }
  ]} onChange={(v) => triage.assign(issue, v)} />
  const link = <Button size="sm" variant="ghost" icon="link" onPress={() => triage.link(issue)}>{linked ? 'Unlink from this worktree' : 'Link to this worktree'}</Button>
  const open = <Button size="sm" variant="ghost" icon="open-external" onPress={() => shell.openExternal(`https://acme.sentry.io/issues/${issue.id}/`)}>Open in Sentry</Button>
  if (layout === 'toolbar') {
    return (
      <Stack gap="xs">
        <Row gap="xs" wrap>{resolve}{archive}{assign}</Row>
        <Row gap="xs" wrap>{link}{open}</Row>
      </Stack>
    )
  }
  return <Stack gap="xs">{resolve}{archive}{assign}{link}{open}</Stack>
}

// ---- Start worktree --------------------------------------------------------

const wtAgent = atom('sentry.agent', 'claude', { persist: 'plugin' })
const wtName = atom('')
const wtPrompt = atom('')

/** Call from the press that opens the form: prefills name and prompt for this issue. */
export function prepareStartWorktree(issue: Issue) {
  set(wtName, worktreeName(issue))
  set(wtPrompt, renderPrompt(issue))
}

export function StartWorktreeForm({ issue, onDone }: { issue: Issue; onDone: () => void }) {
  return (
    <Box border padding="sm" radius="md" background="muted">
      <Stack gap="sm">
        <Text weight="semibold">Start worktree on {issue.shortId}</Text>
        <Input label="Worktree name" value={read(wtName)} onChange={(v) => set(wtName, v)} />
        <Field label="Base branch" description="The repo's default branch, from Orca."><Text size="sm">main</Text></Field>
        <Select label="Agent" value={read(wtAgent)} options={AGENTS} onChange={(v) => set(wtAgent, v)} />
        <Select label="Model" value="default" disabled options={[{ value: 'default', label: "Agent's default" }]} />
        <Text size="xs" muted>Orca's plugin API has no model parameter yet (only the CLI does).</Text>
        <Textarea label="Prompt" rows={6} value={read(wtPrompt)} onChange={(v) => set(wtPrompt, v)} disabled={read(wtAgent) === 'none'} />
        <Text size="xs" muted>From the prompt template in Settings. {'{{shortId}}'} and {'{{title}}'} are filled in.</Text>
        <Row justify="end" gap="xs">
          <Button variant="ghost" size="sm" onPress={onDone}>Cancel</Button>
          <Button size="sm" icon="play" onPress={() => {
            triage.link(issue)
            set(lastAction, `workspace.create({ name: "${read(wtName)}", agent: "${read(wtAgent)}", prompt: … }) and link ${issue.shortId}`)
            onDone()
          }}>Create worktree</Button>
        </Row>
      </Stack>
    </Box>
  )
}

// ---- Repos and Connections -------------------------------------------------

export function ReposSection() {
  return (
    <List label="Repos">
      {repos.map((r) => {
        const conn = connections.find((c) => c.id === r.connectionId)
        const desc = r.status === 'suggested' ? r.suggestion
          : conn ? `${conn.name} · ${r.projects.join(', ')}`
          : r.status === 'none' ? 'No match found. Choose a Connection and projects.'
          : 'Suggestions and scanning are off for this repo.'
        return <ListItem icon={r.status === 'auto' || r.status === 'manual' ? 'check' : r.status === 'suggested' ? 'lightbulb' : 'folder'}
          title={`${r.name} · ${MAPPING_LABEL[r.status]}`} description={desc}
          onPress={() => set(lastAction, `Open mapping editor for ${r.name} (Connection → projects, Detect again, Not using Sentry)`)} />
      })}
    </List>
  )
}

export function ConnectionsSection() {
  return (
    <Stack gap="sm">
      <List label="Connections">
        {connections.map((c) => (
          <ListItem icon={c.status === 'ok' ? 'cloud' : 'warning'} title={`${c.name}`}
            description={`${c.host} · org ${c.org} · ${c.status === 'ok' ? 'OK' : c.status === 'rejected' ? 'Token rejected' : 'Unreachable'}`}
            onPress={() => set(lastAction, `Open Connection ${c.name}: rename, replace token, remove`)} />
        ))}
      </List>
      <Row justify="end"><Button size="sm" icon="add" variant="outline" onPress={() => set(lastAction, 'Add Connection: instance URL + token → pick org')}>Add Connection</Button></Row>
    </Stack>
  )
}

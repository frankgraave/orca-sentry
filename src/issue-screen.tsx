// The Issue screen (spec §7.4): one Sentry issue of its target repo, opened from an Inbox tab, with
// the list of that tab frozen for "x of y" and the arrows.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  CodeView,
  EmptyState,
  Grid,
  Heading,
  host,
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
  Table,
  Tabs,
  Text,
  Textarea,
  update,
  type ActivityView,
  type Feedback,
  type FrameView,
  type IconName,
  type IssueView,
  type OrcaNode,
  type TriageAction
} from 'orca'
import './protocol'
import { openFix } from './fix-screen'
import { REASONS } from './reasons'

/** The open Issue screen: the Sentry issue, and the frozen list of the tab it came from; null for
 *  the status bar's click target, which has no list (§7.4 item 1). */
type Opened = { issueId: string; list: string[] | null; acted: string[] }
export const openedIssue = atom<Opened | null>(null)
/** The fetched view of the open Sentry issue, or why it couldn't be fetched. */
const loaded = atom<{ issue?: IssueView; error?: string } | null>(null)

/** The one feedback Callout (§7.2): a result with Undo, a failed Undo with Retry, or a refusal. */
type Notice =
  | { kind: 'done'; feedback: Feedback }
  | { kind: 'undo failed'; feedback: Feedback; message: string }
  | { kind: 'refused'; message: string }
const notice = atom<Notice | null>(null)
const busy = atom(false)

const detailsTab = atom<'trace' | 'steps' | 'info' | 'activity'>('trace')
const showFramework = atom(false)
/** The frame whose source shows, by its place in the frame list. */
const selectedFrame = atom<number | null>(null)
const source = atom<{ key: string; code?: string; error?: string } | null>(null)
const commentDraft = atom('')

/** Opens the Issue screen on `issueId`, freezing `list`, the ids of the tab it came from (§7.4). */
export function openIssue(issueId: string, list: string[] | null): void {
  set(openedIssue, { issueId, list, acted: [] })
  load(issueId)
}

/** Fetches the open Sentry issue again, e.g. once Fix in worktree has linked it. */
export function reloadIssue(): void {
  const opened = read(openedIssue)
  if (opened) load(opened.issueId)
}

export function closeIssue(): void {
  set(openedIssue, null)
  set(loaded, null)
  dropRefusal()
}

/** A refusal is about the Sentry issue on show; it goes when another shows. A result keeps its
 *  Undo (§7.2). */
function dropRefusal(): void {
  if (read(notice)?.kind === 'refused') set(notice, null)
}

function load(issueId: string): void {
  set(loaded, {})
  set(selectedFrame, null)
  set(source, null)
  set(commentDraft, '')
  void plugin.request('issue.get', { issueId }).then((result) => {
    if (read(openedIssue)?.issueId !== issueId) return
    set(loaded, result.ok ? { issue: result.issue } : { error: result.message })
    if (result.ok) loadSource(result.issue)
  })
}

/** The next Sentry issue in the frozen list in `direction`, skipping those acted on (§7.4 item 1). */
function neighbour(opened: Opened, direction: 1 | -1): string | null {
  if (!opened.list) return null
  for (let at = opened.list.indexOf(opened.issueId) + direction; at >= 0 && at < opened.list.length; at += direction) {
    const id = opened.list[at]!
    if (!opened.acted.includes(id)) return id
  }
  return null
}

function go(issueId: string | null): void {
  if (!issueId) return closeIssue()
  update(openedIssue, (opened) => (opened ? { ...opened, issueId } : opened))
  dropRefusal()
  load(issueId)
}

async function act(issue: IssueView, action: TriageAction): Promise<void> {
  set(busy, true)
  try {
    const result = await plugin.request('issue.act', { issueId: issue.id, action })
    if (!result.ok) return set(notice, { kind: 'refused', message: result.message })
    set(notice, { kind: 'done', feedback: result.feedback })
    // The Sentry issue leaves the list it came from; the next one opens.
    update(openedIssue, (opened) => (opened ? { ...opened, acted: [...opened.acted, issue.id] } : opened))
    const opened = read(openedIssue)
    go(opened && neighbour(opened, 1))
  } finally {
    set(busy, false)
  }
}

async function undo(feedback: Feedback): Promise<void> {
  set(busy, true)
  try {
    const result = await plugin.request('issue.undo', { feedbackId: feedback.id })
    set(notice, result.ok ? null : { kind: 'undo failed', feedback, message: result.message })
    // The open Sentry issue shows what the Undo wrote back, e.g. a deleted comment (§7.4 item 6).
    const opened = read(openedIssue)
    if (result.ok && opened) load(opened.issueId)
  } finally {
    set(busy, false)
  }
}

/** The feedback Callout, on the Inbox and the Issue screen alike (§7.2). */
export function FeedbackCallout() {
  const shown = read(notice)
  const waiting = read(busy)
  if (!shown) return null
  const dismiss = () => set(notice, null)
  if (shown.kind === 'refused') {
    return (
      <Callout tone="danger" title={shown.message}>
        <Row gap="xs">
          <Button size="xs" variant="ghost" onPress={dismiss}>
            Dismiss
          </Button>
        </Row>
      </Callout>
    )
  }
  const failed = shown.kind === 'undo failed'
  return (
    <Callout tone={failed ? 'danger' : 'success'} title={failed ? shown.message : shown.feedback.message}>
      <Row gap="xs">
        <Button size="xs" variant="outline" disabled={waiting} onPress={() => void undo(shown.feedback)}>
          {failed ? 'Retry' : 'Undo'}
        </Button>
        <Button size="xs" variant="ghost" onPress={dismiss}>
          Dismiss
        </Button>
      </Row>
    </Callout>
  )
}

const NO_SOURCE_REMOTE = "Source isn't available for remote-host worktrees in v1"

/** Why the source can't be read, or null when the shown worktree has it (§7.4). */
function noSource(issue: IssueView): string | null {
  if (issue.source.kind === 'no worktree') return `Open a worktree in ${issue.source.repo} to see the source`
  if (issue.source.kind === 'remote host') return NO_SOURCE_REMOTE
  return null
}

function selected(issue: IssueView): FrameView | undefined {
  const at = read(selectedFrame)
  return at === null ? issue.frames.find((frame) => frame.inApp) : issue.frames[at]
}

/** Reads the selected frame's source from the shown worktree, with ▶ on its line. */
function loadSource(issue: IssueView): void {
  const frame = selected(issue)
  if (!frame || noSource(issue)) return set(source, null)
  const key = `${frame.file}:${frame.line}`
  set(source, { key })
  void plugin.request('issue.source', { issueId: issue.id, file: frame.file, line: frame.line }).then((result) => {
    if (read(source)?.key !== key) return
    if (!result.ok) return set(source, { key, error: result.message })
    const width = String(result.lines.at(-1)?.number ?? 0).length
    const code = result.lines
      .map(({ number, text }) => `${String(number).padStart(width)} ${number === frame.line ? '▶' : ' '} ${text}`)
      .join('\n')
    set(source, { key, code })
  })
}

/** Opens `file` from the shown worktree. A frame's refusal shows in the source view under it,
 *  so only the header button's refusal gets the Callout. */
function openFile(issueId: string, file: string, { quiet = false } = {}): void {
  void plugin.request('issue.openFile', { issueId, file }).then((result) => {
    if (!result.ok && !quiet) set(notice, { kind: 'refused', message: result.message })
  })
}

/** The file button's label, `file:line`, at most FILE_LABEL_MAX characters so it fits the panel: a
 *  longer path keeps its first folder and as many of its last parts as fit (`packages/…/pay.ts:41`). */
const FILE_LABEL_MAX = 50
function fileLabel(file: string, line?: number | null): string {
  const suffix = line ? `:${line}` : ''
  if (file.length + suffix.length <= FILE_LABEL_MAX) return file + suffix
  const parts = file.split('/')
  let tail = parts.at(-1)!
  for (let at = parts.length - 2; at > 0; at--) {
    const longer = `${parts[at]}/${tail}`
    if (`${parts[0]}/…/${longer}${suffix}`.length > FILE_LABEL_MAX) break
    tail = longer
  }
  return parts.length > 1 ? `${parts[0]}/…/${tail}${suffix}` : tail + suffix
}

/** Why the crash file can't open: no source at all, or the source view already found it missing. */
function fileUnavailable(issue: IssueView): string | null {
  const shownSource = read(source)
  const at = issue.location && `${issue.location.file}:${issue.location.line}`
  return noSource(issue) ?? (shownSource?.error && shownSource.key === at ? shownSource.error : null)
}

export function IssueScreen() {
  const opened = read(openedIssue)
  const shown = read(loaded)
  if (!opened) return null
  const at = opened.list?.indexOf(opened.issueId) ?? -1
  return (
    <Stack gap="md">
      {/* §7.4 item 1: ‹ Inbox, "x of y", Open in Sentry, previous / next. */}
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Button variant="ghost" size="sm" onPress={closeIssue}>
            ‹ Inbox
          </Button>
          {opened.list && at >= 0 ? <Text muted size="sm">{`${at + 1} of ${opened.list.length}`}</Text> : null}
        </Row>
        <Row gap="none">
          <IconButton
            icon="open-external"
            label="Open in Sentry"
            variant="ghost"
            disabled={!shown?.issue}
            onPress={() => shown?.issue && void host.call('shell.openExternal', { url: shown.issue.permalink })}
          />
          {opened.list ? (
            <>
              <IconButton icon="collapse" label="Previous Sentry issue" variant="ghost" disabled={!neighbour(opened, -1)} onPress={() => go(neighbour(opened, -1))} />
              <IconButton icon="expand" label="Next Sentry issue" variant="ghost" disabled={!neighbour(opened, 1)} onPress={() => go(neighbour(opened, 1))} />
            </>
          ) : null}
        </Row>
      </Row>
      <FeedbackCallout />
      {!shown?.issue ? (
        shown?.error ? (
          <EmptyState icon="warning" title={shown.error} />
        ) : (
          <Skeleton lines={6} label="Loading the Sentry issue" />
        )
      ) : (
        <IssueBody issue={shown.issue} />
      )}
    </Stack>
  )
}

function Stat({ label, value }: { label: string; value: OrcaNode }) {
  return (
    <Box border radius="md" paddingX="sm" paddingY="xs">
      <Stack gap="none">
        <Text size="xs" muted>
          {label}
        </Text>
        <Text size="sm" weight="semibold" truncate>
          {value ?? '–'}
        </Text>
      </Stack>
    </Box>
  )
}

function IssueBody({ issue }: { issue: IssueView }) {
  const reason = REASONS[issue.substatus ?? '']
  const waiting = read(busy)
  const unavailable = fileUnavailable(issue)
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Row gap="xs" wrap>
          {reason ? <Badge tone={reason.tone}>{reason.label}</Badge> : null}
          {issue.priority === 'high' ? <Badge tone="warning">high priority</Badge> : null}
          <Badge>{issue.shortId}</Badge>
          {issue.linkedHere ? <Badge tone="success">Linked here</Badge> : null}
        </Row>
        <Heading level={1}>{issue.title}</Heading>
        {/* The file button alone, at its own width: a muted "in" beside a long path was squeezed to
            "i/n". editor.open has no line, so the file opens at the top; the label keeps file:line (§7.4). */}
        {issue.location ? (
          <Row>
            <Button
              size="xs"
              variant="ghost"
              icon="file"
              disabled={unavailable !== null}
              tooltip={unavailable ?? `Open ${issue.location.file}`}
              onPress={() => issue.location && openFile(issue.id, issue.location.file)}
            >
              {fileLabel(issue.location.file, issue.location.line)}
            </Button>
          </Row>
        ) : null}
      </Stack>
      <Grid columns={4} gap="xs">
        <Stat label="Events" value={String(issue.events)} />
        <Stat label="Users" value={String(issue.users)} />
        <Stat label="Last seen" value={<RelativeTime at={Date.parse(issue.lastSeen)} format="short" />} />
        <Stat label="Release" value={issue.release} />
      </Grid>
      {issue.regression ? <Callout tone="danger" icon="warning" title={regressionText(issue.regression)} /> : null}
      {/* The solid button: Open <worktree> once linked there, else Fix in worktree on a local repo (§7.4 item 6, §7.5). */}
      {issue.openWorktree ? (
        <Button
          variant="solid"
          icon="open-external"
          onPress={() => issue.openWorktree && void openWorktree(issue.openWorktree.id)}
        >
          {`Open ${issue.openWorktree.name}`}
        </Button>
      ) : issue.canFix ? (
        <Button variant="solid" icon="branch" onPress={() => void openFix(issue)}>
          Fix in worktree
        </Button>
      ) : null}
      <Grid columns={4} gap="xs">
        {(['resolve', 'archive', 'take', 'skip'] as const).map((action) => (
          <Button key={action} size="sm" variant="outline" disabled={waiting} onPress={() => void act(issue, action)}>
            {action[0]!.toUpperCase() + action.slice(1)}
          </Button>
        ))}
      </Grid>
      <Tabs label="Details" value={read(detailsTab)} onChange={(tab) => set(detailsTab, tab as 'trace')}>
        <Tab value="trace" label="Trace">
          <Trace issue={issue} />
        </Tab>
        <Tab value="steps" label="Steps">
          <Steps issue={issue} />
        </Tab>
        <Tab value="info" label="Info">
          <Info issue={issue} />
        </Tab>
        <Tab value="activity" label="Activity">
          <Activity issue={issue} />
        </Tab>
      </Tabs>
    </Stack>
  )
}

/** §7.4 item 5. Where Sentry didn't say a release, the sentence leaves it out. */
function regressionText({ cameBackIn, resolvedIn }: NonNullable<IssueView['regression']>): string {
  const back = cameBackIn ? `Came back in ${cameBackIn}` : 'Came back'
  return `${back}, after it was resolved${resolvedIn ? ` in ${resolvedIn}` : ''}.`
}

function Trace({ issue }: { issue: IssueView }) {
  const all = read(showFramework)
  const hidden = issue.frames.filter((frame) => !frame.inApp).length
  const current = selected(issue)
  const shownSource = read(source)
  const unavailable = noSource(issue)
  const pick = (frame: FrameView) => {
    set(selectedFrame, issue.frames.indexOf(frame))
    openFile(issue.id, frame.file, { quiet: true })
    loadSource(issue)
  }
  return (
    <Stack gap="sm">
      <List label="Frames">
        {issue.frames
          .filter((frame) => all || frame.inApp)
          .map((frame) => (
            <ListItem
              key={`${frame.file}:${frame.line}:${frame.function}`}
              icon={frame.inApp ? 'file' : 'package'}
              title={`${frame.function ?? '<anonymous>'}()`}
              description={`${frame.file}${frame.line ? `:${frame.line}` : ''}`}
              current={frame === current}
              disabled={!frame.inApp}
              onPress={frame.inApp && !unavailable ? () => pick(frame) : undefined}
            />
          ))}
      </List>
      {hidden > 0 ? <Checkbox label="Show framework" checked={all} onChange={(checked) => set(showFramework, checked)} /> : null}
      {unavailable ? (
        <Text muted size="sm">
          {unavailable}
        </Text>
      ) : shownSource?.error ? (
        <Text muted size="sm">
          {shownSource.error}
        </Text>
      ) : shownSource?.code !== undefined && current ? (
        <CodeView label={`${current.file}:${current.line}`} code={shownSource.code} />
      ) : null}
    </Stack>
  )
}

function Steps({ issue }: { issue: IssueView }) {
  return (
    <Stack gap="xs">
      <Table
        label="Steps"
        columns={[
          { key: 'time', label: 'Time', width: 'sm' },
          { key: 'type', label: 'Type', width: 'sm', hideBelow: 'sm' },
          { key: 'what', label: 'What happened', minWidth: 'md' }
        ]}
        rows={issue.steps.map((step, at) => ({
          key: String(at),
          cells: { time: { type: 'relative', at: Date.parse(step.time), format: 'short' }, type: step.type, what: step.what }
        }))}
      />
      <Text size="xs" muted>
        Oldest first. The last step is the error itself.
      </Text>
    </Stack>
  )
}

/** Link to / Unlink from the worktree (§7.4 Info); Unlink's feedback has an Undo (§8.1). */
async function setLinked(issue: IssueView, link: NonNullable<IssueView['link']>): Promise<void> {
  set(busy, true)
  try {
    if (link.linked) {
      const result = await plugin.request('issue.unlink', { issueId: issue.id })
      set(notice, result.ok ? { kind: 'done', feedback: result.feedback } : { kind: 'refused', message: result.message })
    } else {
      const result = await plugin.request('issue.link', { issueId: issue.id })
      if (!result.ok) set(notice, { kind: 'refused', message: result.message })
    }
    load(issue.id)
  } finally {
    set(busy, false)
  }
}

function openWorktree(worktreeId: string): Promise<void> {
  return plugin.request('issue.openWorktree', { worktreeId }).then((result) => {
    if (!result.ok) set(notice, { kind: 'refused', message: result.message })
  })
}

function Info({ issue }: { issue: IssueView }) {
  const link = issue.link
  return (
    <Stack gap="md">
      {issue.info.map((group) => (
        <Table
          key={group.title}
          label={group.title}
          columns={[
            { key: 'label', label: group.title, width: 'md' },
            { key: 'value', label: 'Value', minWidth: 'md' }
          ]}
          rows={group.items.map((item, at) => ({ key: String(at), cells: { label: item.label, value: item.value } }))}
          emptyText="Nothing recorded"
        />
      ))}
      {link ? (
        <Button variant="outline" icon="link" disabled={read(busy)} onPress={() => void setLinked(issue, link)}>
          {link.linked ? `Unlink from ${link.worktree.name}` : `Link to ${link.worktree.name}`}
        </Button>
      ) : null}
    </Stack>
  )
}

const ACTIVITY_ICONS: Record<ActivityView['kind'], IconName> = {
  'first seen': 'flag',
  resolved: 'check',
  regressed: 'warning',
  assigned: 'agent',
  linked: 'link',
  comment: 'edit'
}

function Activity({ issue }: { issue: IssueView }) {
  const draft = read(commentDraft)
  const waiting = read(busy)
  const post = async () => {
    set(busy, true)
    try {
      const result = await plugin.request('issue.comment', { issueId: issue.id, text: draft })
      // The box keeps its text until the post succeeds (§7.4 Activity).
      if (!result.ok) return set(notice, { kind: 'refused', message: result.message })
      set(commentDraft, '')
      set(notice, { kind: 'done', feedback: result.feedback })
      load(issue.id)
      set(detailsTab, 'activity')
    } finally {
      set(busy, false)
    }
  }
  return (
    <Stack gap="sm">
      <Textarea
        label="Comment"
        labelHidden
        placeholder="Comment on this Sentry issue…"
        rows={2}
        value={draft}
        onChange={(text) => set(commentDraft, text)}
      />
      <Row justify="end">
        <Button size="sm" variant="outline" disabled={waiting || !draft.trim()} onPress={() => void post()}>
          Comment
        </Button>
      </Row>
      <Box border radius="md" paddingX="xs" paddingY="xs">
        <List label="Activity">
          {issue.activity.map((item) => (
            <ListItem key={item.id} icon={ACTIVITY_ICONS[item.kind]} title={item.text}>
              <Text size="xs" muted>
                {item.by ? `${item.by} · ` : ''}
                <RelativeTime at={Date.parse(item.at)} format="short" muted />
              </Text>
            </ListItem>
          ))}
        </List>
      </Box>
    </Stack>
  )
}

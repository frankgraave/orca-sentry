// The Issue screen's worker side (spec §7.4, §6.3 issue cache): the view of one Sentry issue of the
// shown repo, the triage writes with their Undo, comments, and the source from the shown worktree.
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { ActivityView, Feedback, FrameView, InfoGroup, IssueView, SourceAccess, SourceLine, TriageAction } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { reasonOf, refuse, type Connection, type Refusal } from './connections'
import type { Shown, ShownWorktree } from './focus'
import type { createInbox } from './inbox'
import type { RepoRecord } from './repo-mapping'
import type { SentryResponse } from './sentry-api'
import type { createSentryClient } from './sentry-client'
import type { createSkips } from './skips'

/** Detail and event are reused this long (§6.3). */
const ISSUE_CACHE_MS = 30_000
/** Lines of source shown on each side of a frame's line (§7.4 Trace). */
const SOURCE_CONTEXT = 5
/** Larger files aren't read for the source view. */
const SOURCE_MAX_BYTES = 2 * 1024 * 1024
const NO_ACCESS = 'Sentry refused this: no access to this project'

type Person = { id?: string; name?: string | null; type?: string; email?: string | null }
type SentryActivity = { id: string; type: string; data?: Record<string, unknown> | null; user?: Person | null; dateCreated: string }
/** The Sentry issue detail, as far as the Issue screen reads it (test/fixtures/sentry/issue.json). */
type IssueDetail = {
  id: string
  shortId: string
  title: string
  culprit?: string | null
  status: string
  substatus?: string | null
  statusDetails?: Record<string, unknown>
  priority?: string | null
  permalink: string
  count: string
  userCount: number
  firstSeen: string
  lastSeen: string
  level?: string
  platform?: string
  firstRelease?: { shortVersion?: string; version: string } | null
  lastRelease?: { shortVersion?: string; version: string } | null
  assignedTo?: Person | null
  project: { id: string; slug: string }
  activity?: SentryActivity[]
}
type SentryFrame = { filename?: string | null; absPath?: string | null; lineNo?: number | null; function?: string | null; inApp?: boolean }
type SentryEvent = {
  dateCreated: string
  tags?: { key: string; value: string }[]
  entries?: (
    | { type: 'exception'; data: { values?: { type?: string; value?: string; stacktrace?: { frames?: SentryFrame[] } | null }[] } }
    | { type: 'breadcrumbs'; data: { values?: { timestamp: string; type?: string; category?: string | null; message?: string | null }[] } }
    | { type: string; data: unknown }
  )[]
}
type Cached = { at: number; detail: IssueDetail; event: SentryEvent | null }
type Result = { ok: true } | Refusal

/** A frame's file as a path in the worktree (#68 interim): the filename without a URL scheme, `./`
 *  or a leading `/`. */
const repoPath = (frame: SentryFrame) =>
  (frame.filename ?? frame.absPath ?? '').replace(/^webpack:\/\/\/?/, '').replace(/^\.?\/+/, '')

const versionOf = (release: IssueDetail['firstRelease']) => release?.shortVersion ?? release?.version ?? null
const utcMinute = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`

function exceptionOf(event: SentryEvent | null) {
  const entry = event?.entries?.find((e) => e.type === 'exception') as
    | Extract<NonNullable<SentryEvent['entries']>[number], { type: 'exception' }>
    | undefined
  return entry?.data.values?.at(-1)
}

/** Frames crash first (§7.4 Trace); Sentry lists them oldest first. */
function framesOf(event: SentryEvent | null): FrameView[] {
  return [...(exceptionOf(event)?.stacktrace?.frames ?? [])].reverse().map((frame) => ({
    file: frame.inApp ? repoPath(frame) : (frame.filename ?? frame.absPath ?? ''),
    line: frame.lineNo ?? null,
    function: frame.function ?? null,
    inApp: frame.inApp === true
  }))
}

/** Breadcrumbs oldest first, ending with the error (§7.4 Steps). */
function stepsOf(event: SentryEvent | null) {
  if (!event) return []
  const entry = event.entries?.find((e) => e.type === 'breadcrumbs') as
    | Extract<NonNullable<SentryEvent['entries']>[number], { type: 'breadcrumbs' }>
    | undefined
  const crumbs = (entry?.data.values ?? []).map((crumb) => ({
    time: crumb.timestamp,
    type: crumb.category ?? crumb.type ?? 'default',
    what: crumb.message ?? ''
  }))
  const error = exceptionOf(event)
  return [...crumbs, { time: event.dateCreated, type: 'error', what: [error?.type, error?.value].filter(Boolean).join(': ') }]
}

/** The timeline entries §7.4 lists, newest first; other activity is left out. */
function activityOf(activity: SentryActivity[]): ActivityView[] {
  const views: ActivityView[] = []
  for (const item of activity) {
    const data = item.data ?? {}
    const add = (kind: ActivityView['kind'], text: string) =>
      views.push({ id: String(item.id), kind, text, at: item.dateCreated, by: item.user?.name ?? null })
    if (item.type === 'first_seen') add('first seen', 'First seen')
    else if (item.type === 'set_resolved_in_release') {
      add('resolved', data.version ? `Resolved in ${String(data.version)}` : 'Resolved in the next release')
    } else if (item.type.startsWith('set_resolved')) add('resolved', 'Resolved')
    else if (item.type === 'set_regression') add('regressed', data.version ? `Regressed in ${String(data.version)}` : 'Regressed')
    else if (item.type === 'assigned') {
      add('assigned', `Assigned to ${String(data.assigneeName ?? data.assigneeEmail ?? data.assignee ?? 'someone')}`)
    } else if (item.type === 'note') add('comment', String(data.text ?? ''))
  }
  return views.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}

/** "Came back in <release>, after it was resolved in <release>", from the newest set_regression. */
function regressionOf(detail: IssueDetail): IssueView['regression'] {
  if (detail.substatus !== 'regressed') return null
  const newest = (detail.activity ?? [])
    .filter((a) => a.type === 'set_regression')
    .sort((a, b) => Date.parse(b.dateCreated) - Date.parse(a.dateCreated))[0]
  const data = newest?.data ?? {}
  const text = (value: unknown) => (typeof value === 'string' && value ? value : null)
  return { cameBackIn: text(data.version), resolvedIn: text(data.resolved_in_version) }
}

function infoOf(detail: IssueDetail, event: SentryEvent | null, location: IssueView['location']): InfoGroup[] {
  return [
    {
      title: 'History',
      items: [
        { label: 'First seen', value: utcMinute(detail.firstSeen) },
        { label: 'Last seen', value: utcMinute(detail.lastSeen) },
        { label: 'First release', value: versionOf(detail.firstRelease) ?? '–' },
        { label: 'Last release', value: versionOf(detail.lastRelease) ?? '–' },
        { label: 'Events', value: detail.count },
        { label: 'Users', value: String(detail.userCount) }
      ]
    },
    {
      title: 'Where',
      items: [
        { label: 'Culprit', value: detail.culprit ?? '–' },
        { label: 'Location', value: location ? `${location.file}${location.line ? `:${location.line}` : ''}` : '–' },
        { label: 'Platform', value: detail.platform ?? '–' },
        { label: 'Level', value: detail.level ?? '–' }
      ]
    },
    { title: 'Tags', items: (event?.tags ?? []).map(({ key, value }) => ({ label: key, value })) },
    { title: 'Ownership', items: [{ label: 'Assigned to', value: detail.assignedTo?.name ?? 'Unassigned' }] }
  ]
}


type Deps = {
  orca: OrcaWorkerApi
  client: ReturnType<typeof createSentryClient>
  skips: ReturnType<typeof createSkips>
  inbox: ReturnType<typeof createInbox>
  loadConnections: () => Promise<Connection[]>
  mappingOf: (projectId: string) => Promise<RepoRecord['mapping'] | undefined>
  shown: () => Shown
}

export function createIssues({ orca, client, skips, inbox, loadConnections, mappingOf, shown }: Deps) {
  const cache = new Map<string, Cached>()
  /** What each feedback Callout's Undo does; in memory only (§7.4 item 6). */
  const undos = new Map<string, () => Promise<Result>>()
  let feedbackCount = 0

  /** The shown repo's mapping and Connection: the Issue screen's target repo (§7.4). */
  async function target() {
    const repo = shown().repo
    const mapping = repo && (await mappingOf(repo.projectId))
    const connection = mapping && (await loadConnections()).find((c) => c.id === mapping.connectionId)
    return repo && mapping && connection ? { repo, mapping, connection } : null
  }

  /** Why a write or fetch failed, as the Callout says it (§6.5). */
  function refusalOf(result: Exclude<SentryResponse<unknown>, { kind: 'ok' }>, connection: Connection, doing: string): Refusal {
    if (result.kind === 'status' && result.status === 403) return refuse(NO_ACCESS)
    if (result.kind === 'status' && result.status === 429) {
      const seconds = Math.max(1, Math.ceil((client.waitUntil(connection) - Date.now()) / 1000))
      return refuse(`Sentry asks to wait ${seconds} s`)
    }
    return refuse(`Couldn't ${doing}: ${reasonOf(result.kind === 'status' ? { kind: 'status', status: result.status } : result)}`)
  }

  const issuePath = (connection: Connection, issueId: string) =>
    `organizations/${connection.orgSlug}/issues/${encodeURIComponent(issueId)}/`

  /** The detail and recommended event (the latest where the server has none), reused for 30 s. */
  async function fetchIssue(connection: Connection, issueId: string): Promise<Cached | Refusal> {
    const cached = cache.get(issueId)
    if (cached && Date.now() - cached.at < ISSUE_CACHE_MS) return cached
    const path = issuePath(connection, issueId)
    const detail = await client.fetch<IssueDetail>(connection, path)
    if (detail.kind !== 'ok') return refusalOf(detail, connection, 'load the Sentry issue')
    let event = await client.fetch<SentryEvent>(connection, `${path}events/recommended/`)
    if (event.kind === 'status' && event.status === 404) event = await client.fetch<SentryEvent>(connection, `${path}events/latest/`)
    const fetched = { at: Date.now(), detail: detail.body, event: event.kind === 'ok' ? event.body : null }
    cache.set(issueId, fetched)
    return fetched
  }

  function sourceAccess(repoName: string): SourceAccess {
    const worktree = shown().worktree
    if (!worktree) return { kind: 'no worktree', repo: repoName }
    const view = { id: worktree.id, name: worktree.name }
    return worktree.hostId === 'local' ? { kind: 'worktree', worktree: view } : { kind: 'remote host', worktree: view }
  }

  /** The file's real path in the shown worktree, symlinks resolved; null when the file isn't there
   *  or resolves outside the worktree. Frame filenames come from Sentry events, so they are not
   *  trusted (§7.4). */
  async function inWorktree(file: string): Promise<string | null> {
    const worktree = shown().worktree
    if (!worktree || worktree.hostId !== 'local') return null
    try {
      const root = await realpath(worktree.path)
      const path = await realpath(join(root, file))
      const inside = relative(root, path)
      const leaves = inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)
      return inside && !leaves ? path : null
    } catch {
      return null
    }
  }

  function feedback(message: string, undo: () => Promise<Result>): Feedback {
    const id = `f${++feedbackCount}`
    undos.set(id, undo)
    return { id, message }
  }

  /** A PUT on the Sentry issue; on success the cached detail is dropped, so it is fetched again. */
  async function put(connection: Connection, issueId: string, body: Record<string, unknown>, doing: string): Promise<Result> {
    const result = await client.write(connection, issuePath(connection, issueId), { method: 'PUT', body })
    if (result.kind !== 'ok') return refusalOf(result, connection, doing)
    cache.delete(issueId)
    return { ok: true }
  }

  /** The PUT that writes back a prior status (§7.4 item 6 Undo). Sentry reads `statusDetails` in
   *  another shape than it accepts: an archive window reads as `ignoreUntil` and is written as the
   *  minutes left in `ignoreDuration`; `actor` is read-only. */
  function priorStatus(detail: IssueDetail): Record<string, unknown> {
    const read = detail.statusDetails ?? {}
    const pick = (keys: string[]) => Object.fromEntries(keys.filter((key) => read[key] != null).map((key) => [key, read[key]]))
    if (detail.status === 'ignored') {
      const statusDetails = pick(['ignoreCount', 'ignoreWindow', 'ignoreUserCount', 'ignoreUserWindow'])
      const until = typeof read.ignoreUntil === 'string' ? Date.parse(read.ignoreUntil) : NaN
      if (Number.isFinite(until)) statusDetails.ignoreDuration = Math.max(1, Math.ceil((until - Date.now()) / 60_000))
      return { status: 'ignored', substatus: detail.substatus, statusDetails }
    }
    if (detail.status === 'resolved') {
      return { status: 'resolved', statusDetails: pick(['inRelease', 'inNextRelease', 'inCommit']) }
    }
    return { status: 'unresolved' }
  }

  /** The target repo, or the refusal when there is no shown repo. */
  async function targetOrRefusal() {
    return (await target()) ?? refuse('Open a worktree in a repo that uses Sentry')
  }

  /** What Resolve and Archive write, and what the feedback says (§7.4 item 6). */
  const STATUS_WRITES = {
    resolve: { body: { status: 'resolved' }, done: 'Resolved' },
    archive: { body: { status: 'ignored', substatus: 'archived_until_escalating' }, done: 'Archived' }
  }

  return {
    async get(issueId: string): Promise<{ ok: true; issue: IssueView } | Refusal> {
      const shownTarget = await targetOrRefusal()
      if (!('connection' in shownTarget)) return shownTarget
      const { repo, mapping, connection } = shownTarget
      const fetched = await fetchIssue(connection, issueId)
      if (!('detail' in fetched)) return fetched
      const { detail, event } = fetched
      if (!mapping.projectIds.includes(String(detail.project.id))) {
        return refuse(`This Sentry issue isn't in ${repo.name}'s Sentry projects`)
      }
      const frames = framesOf(event)
      const top = frames.find((frame) => frame.inApp)
      const location = top ? { file: top.file, line: top.line } : null
      return {
        ok: true,
        issue: {
          id: String(detail.id),
          shortId: detail.shortId,
          title: detail.title,
          status: detail.status,
          substatus: detail.substatus ?? null,
          priority: detail.priority ?? null,
          permalink: detail.permalink,
          location,
          events: Number(detail.count) || 0,
          users: detail.userCount ?? 0,
          lastSeen: detail.lastSeen,
          release: versionOf(detail.lastRelease),
          regression: regressionOf(detail),
          frames,
          steps: stepsOf(event),
          info: infoOf(detail, event, location),
          activity: activityOf(detail.activity ?? []),
          source: sourceAccess(repo.name)
        }
      }
    },

    /** Resolve, Archive, Take or Skip (§7.4 item 6). The prior state is kept for Undo. */
    async act(issueId: string, action: TriageAction): Promise<{ ok: true; feedback: Feedback } | Refusal> {
      const shownTarget = await targetOrRefusal()
      if (!('connection' in shownTarget)) return shownTarget
      const { connection } = shownTarget
      // The prior state Undo writes back is at most 30 s old (§6.3).
      const fetched = await fetchIssue(connection, issueId)
      if (!('detail' in fetched)) return fetched
      const { detail } = fetched
      const name = detail.shortId

      if (action === 'skip') {
        const skipped = await inbox.skip(issueId, { projectId: String(detail.project.id), substatus: detail.substatus ?? '' })
        if (!skipped.ok) return skipped
        return {
          ok: true,
          feedback: feedback(`Skipped ${name}`, async () => {
            await skips.end([{ connectionId: connection.id, issueId }])
            await inbox.changed()
            return { ok: true }
          })
        }
      }
      if (action === 'take') {
        const prior = detail.assignedTo
        const taken = await put(connection, issueId, { assignedTo: `user:${connection.userId}` }, `take ${name}`)
        if (!taken.ok) return taken
        // Taken, it leaves the Inbox for Mine at once; the next poll confirms it.
        await inbox.move(issueId, 'inbox', 'mine', detail)
        return {
          ok: true,
          feedback: feedback(`Assigned ${name} to you`, async () => {
            const assignedTo = prior?.id ? `${prior.type ?? 'user'}:${prior.id}` : ''
            const undone = await put(connection, issueId, { assignedTo }, 'undo')
            if (!undone.ok) return undone
            // Unassigned again, it is back in the Inbox; assigned to someone else, in neither.
            if (prior?.id) await inbox.forget(issueId, ['mine'])
            else await inbox.move(issueId, 'mine', 'inbox', detail)
            void inbox.poll()
            return undone
          })
        }
      }
      const write = STATUS_WRITES[action]
      const prior = priorStatus(detail)
      const done = await put(connection, issueId, write.body, `${action} ${name}`)
      if (!done.ok) return done
      await inbox.forget(issueId, ['inbox', 'mine'])
      return {
        ok: true,
        feedback: feedback(`${write.done} ${name}`, async () => {
          const undone = await put(connection, issueId, prior, 'undo')
          if (undone.ok) void inbox.poll()
          return undone
        })
      }
    },

    /** Posts a comment; its Undo deletes it (§7.4 Activity). */
    async comment(issueId: string, text: string): Promise<{ ok: true; feedback: Feedback } | Refusal> {
      if (!text.trim()) return refuse('A comment needs some text')
      const shownTarget = await targetOrRefusal()
      if (!('connection' in shownTarget)) return shownTarget
      const { connection } = shownTarget
      const path = `${issuePath(connection, issueId)}comments/`
      const posted = await client.write<{ id: string }>(connection, path, { method: 'POST', body: { text } })
      if (posted.kind !== 'ok') return refusalOf(posted, connection, 'post the comment')
      cache.delete(issueId)
      const activityId = String(posted.body.id)
      return {
        ok: true,
        feedback: feedback('Comment posted', async () => {
          const deleted = await client.write(connection, `${path}${encodeURIComponent(activityId)}/`, { method: 'DELETE' })
          if (deleted.kind !== 'ok') return refusalOf(deleted, connection, 'undo')
          cache.delete(issueId)
          return { ok: true }
        })
      }
    },

    /** Runs a feedback's Undo. A failure keeps it, so Retry runs it again (§7.4 item 6). */
    async undo(feedbackId: string): Promise<Result> {
      const undo = undos.get(feedbackId)
      if (!undo) return refuse("Couldn't undo: it's no longer known (Orca restarted)")
      const result = await undo()
      if (!result.ok) {
        return refuse(result.message.startsWith("Couldn't undo") ? result.message : `Couldn't undo: ${result.message}`)
      }
      undos.delete(feedbackId)
      return result
    },

    /** Opens a frame's file in the shown worktree, at the top (§7.4 item 3). */
    async openFile(file: string): Promise<Result> {
      const worktree = shown().worktree
      const path = await inWorktree(file)
      if (!worktree || !path) return refuse(`${file} isn't in this worktree`)
      try {
        await orca.host.call('editor.open', { workspaceId: worktree.id, path: relative(await realpath(worktree.path), path) })
      } catch (error) {
        return refuse(`Couldn't open ${file}: ${error instanceof Error ? error.message : String(error)}`)
      }
      return { ok: true }
    },

    /** The source around `line` from the shown worktree on disk (§7.4 Trace). */
    async source(file: string, line: number | null): Promise<{ ok: true; lines: SourceLine[] } | Refusal> {
      const path = await inWorktree(file)
      if (!path) return refuse(`${file} isn't in this worktree`)
      let text: string
      try {
        if ((await stat(path)).size > SOURCE_MAX_BYTES) return refuse(`${file} is too large to show`)
        text = await readFile(path, 'utf8')
      } catch {
        return refuse(`${file} isn't in this worktree`)
      }
      const all = text.split('\n')
      const at = line ?? 1
      const from = Math.max(1, at - SOURCE_CONTEXT)
      const to = Math.min(all.length, at + SOURCE_CONTEXT)
      return { ok: true, lines: all.slice(from - 1, to).map((t, i) => ({ number: from + i, text: t })) }
    }
  }
}

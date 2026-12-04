// The Issue screen's worker side (spec §7.4, §6.3 issue cache): the view of one Sentry issue of the
// shown repo, the triage writes with their Undo, comments, and the source from the shown worktree.
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { ActivityView, Feedback, FixAgent, FrameView, InfoGroup, IssueView, SourceAccess, SourceLine, TriageAction } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { reasonOf, refuse, type Connection, type Refusal } from './connections'
import type { Shown, ShownWorktree } from './focus'
import { headSha, targetSha } from './git'
import { sameIssue, type createLinks, type WorktreeMetadata } from './links'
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
export const NO_ACCESS = 'Sentry refused this: no access to this project'

type Person = { id?: string; name?: string | null; type?: string; email?: string | null }
type SentryActivity = { id: string; type: string; data?: Record<string, unknown> | null; user?: Person | null; dateCreated: string }
/** The Sentry issue detail, as far as the Issue screen reads it (test/fixtures/sentry/issue.json). */
export type IssueDetail = {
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
export type SentryFrame = { filename?: string | null; absPath?: string | null; lineNo?: number | null; function?: string | null; inApp?: boolean }
export type SentryEvent = {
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
/** Sentry's answer when a fetch failed. */
export type Failed = Exclude<SentryResponse<unknown>, { kind: 'ok' }>

/** A frame's file as a path in the worktree (#68 interim): the filename without a URL scheme, `./`
 *  or a leading `/`. */
export const repoPath = (frame: SentryFrame) =>
  (frame.filename ?? frame.absPath ?? '').replace(/^webpack:\/\/\/?/, '').replace(/^\.?\/+/, '')

const versionOf = (release: IssueDetail['firstRelease']) => release?.shortVersion ?? release?.version ?? null
const utcMinute = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`

export function exceptionOf(event: SentryEvent | null) {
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


/** The repo the Issue screen acts on, with the worktree it reads from (§7.4 target repo). */
type Target = {
  repo: { projectId: string; name: string }
  mapping: NonNullable<RepoRecord['mapping']>
  connection: Connection
  worktree: ShownWorktree
  /** False when the target is a linked worktree's repo rather than the shown repo. */
  shownRepo: boolean
}

type Deps = {
  orca: OrcaWorkerApi
  client: ReturnType<typeof createSentryClient>
  skips: ReturnType<typeof createSkips>
  inbox: ReturnType<typeof createInbox>
  loadConnections: () => Promise<Connection[]>
  mappingOf: (projectId: string) => Promise<RepoRecord['mapping'] | undefined>
  /** The repo's mapped remote, for base at link (§8.1, §9.2). */
  mappedRemoteOf: (projectId: string) => Promise<string | undefined>
  links: ReturnType<typeof createLinks>
  shown: () => Shown
}

export function createIssues({ orca, client, skips, inbox, loadConnections, mappingOf, mappedRemoteOf, links, shown }: Deps) {
  const cache = new Map<string, Cached>()
  /** What each feedback Callout's Undo does; in memory only (§7.4 item 6). */
  const undos = new Map<string, () => Promise<Result>>()
  let feedbackCount = 0

  /** A repo's mapping and Connection, when it has both. */
  async function mapped(repo: { projectId: string; name: string }) {
    const mapping = await mappingOf(repo.projectId)
    const connection = mapping && (await loadConnections()).find((c) => c.id === mapping.connectionId)
    return mapping && connection ? { repo, mapping, connection } : null
  }

  /** A worktree as `workspace.list` has it now; null once it is gone. */
  async function worktreeOf(worktreeId: string): Promise<ShownWorktree> {
    try {
      const { workspaces } = await orca.host.call('workspace.list', {})
      const found = workspaces.find((w) => w.id === worktreeId)
      return found ? { id: found.id, name: found.name, hostId: found.hostId ?? 'local', path: found.path } : null
    } catch {
      return null
    }
  }

  /** The Orca repo's name and host from `project.list`; the id and an unknown host when it fails. */
  async function orcaRepo(projectId: string): Promise<{ name: string; hostId: string | null }> {
    try {
      const { projects } = await orca.host.call('project.list', {})
      const found = projects.find((p) => p.id === projectId)
      return { name: found?.name ?? projectId, hostId: found?.hostId ?? null }
    } catch {
      return { name: projectId, hostId: null }
    }
  }
  const repoName = async (projectId: string) => (await orcaRepo(projectId)).name
  /** Fix in worktree is only offered on repos on this machine (§7.5). */
  const canFix = async (projectId: string) => (await orcaRepo(projectId)).hostId === 'local'

  /** The Issue screen's target repo (§7.4): the shown repo when its Repo mapping covers the Sentry
   *  issue's project, otherwise the repo of the Sentry issue's most recently linked worktree, with
   *  that worktree in place of the shown one. An unlinked Sentry issue's project is checked once
   *  fetched. */
  async function targetFor(issueId: string): Promise<Target | Refusal> {
    const repo = shown().repo
    const shownTarget = repo && (await mapped(repo))
    const linked = await links.ofIssue(issueId)
    const covers = (t: NonNullable<typeof shownTarget>) =>
      linked.length === 0 ||
      linked.some(({ link }) => link.connectionId === t.connection.id && t.mapping.projectIds.includes(link.projectId))
    if (shownTarget && covers(shownTarget)) return { ...shownTarget, worktree: shown().worktree, shownRepo: true }
    const newest = [...linked].sort((a, b) => b.link.linkedAt - a.link.linkedAt).find((l) => l.metadata)
    const repoId = newest?.metadata?.repoId
    const linkedTarget = repoId && (await mapped({ projectId: repoId, name: await repoName(repoId) }))
    if (newest && linkedTarget) return { ...linkedTarget, worktree: await worktreeOf(newest.worktreeId), shownRepo: false }
    if (shownTarget) return { ...shownTarget, worktree: shown().worktree, shownRepo: true }
    return refuse('Open a worktree in a repo that uses Sentry')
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

  /** The detail and recommended event (the latest where the server has none), reused for 30 s
   *  per Connection and id (§6.3); Sentry's answer when the detail fails. */
  async function fetchCached(connection: Connection, issueId: string): Promise<Cached | Failed> {
    const key = `${connection.id}:${issueId}`
    const cached = cache.get(key)
    if (cached && Date.now() - cached.at < ISSUE_CACHE_MS) return cached
    const path = issuePath(connection, issueId)
    const detail = await client.fetch<IssueDetail>(connection, path)
    if (detail.kind !== 'ok') return detail
    let event = await client.fetch<SentryEvent>(connection, `${path}events/recommended/`)
    if (event.kind === 'status' && event.status === 404) event = await client.fetch<SentryEvent>(connection, `${path}events/latest/`)
    const fetched = { at: Date.now(), detail: detail.body, event: event.kind === 'ok' ? event.body : null }
    cache.set(key, fetched)
    return fetched
  }

  /** `fetchCached`, with a failure as the Callout says it. */
  async function fetchIssue(connection: Connection, issueId: string): Promise<Cached | Refusal> {
    const fetched = await fetchCached(connection, issueId)
    return 'detail' in fetched ? fetched : refusalOf(fetched, connection, 'load the Sentry issue')
  }
  const forget = (connection: Connection, issueId: string) => cache.delete(`${connection.id}:${issueId}`)

  /** Links a fetched Sentry issue to a worktree of `repo` if the repo's own Repo mapping has its
   *  project (§8.1); `already` when it was linked there. A first link stores the Worktree metadata. */
  async function linkDetail(
    worktree: NonNullable<ShownWorktree>,
    repo: { projectId: string; name: string },
    mapping: { connectionId: string; projectIds: string[] },
    connection: Connection,
    detail: IssueDetail
  ): Promise<{ ok: true; already: boolean } | Refusal> {
    const projectId = String(detail.project.id)
    if (connection.id !== mapping.connectionId || !mapping.projectIds.includes(projectId)) {
      return refuse(`This Sentry issue isn't in ${repo.name}'s Sentry projects`)
    }
    const link = { connectionId: connection.id, issueId: String(detail.id), shortId: detail.shortId, projectId, linkedAt: Date.now(), acknowledgedAt: null }
    const already = (await links.read(worktree.id))?.links.some((l) => sameIssue(l, link)) ?? false
    if (!already) await links.add(worktree.id, link, () => metadataOf(worktree, repo.projectId))
    return { ok: true, already }
  }

  /** Where the file button and source view read (§7.4): the target's worktree. */
  function sourceAccess({ repo, worktree }: Target): SourceAccess {
    if (!worktree) return { kind: 'no worktree', repo: repo.name }
    const view = { id: worktree.id, name: worktree.name }
    return worktree.hostId === 'local' ? { kind: 'worktree', worktree: view } : { kind: 'remote host', worktree: view }
  }

  /** The file's real path in the worktree, symlinks resolved; null when the file isn't there
   *  or resolves outside the worktree. Frame filenames come from Sentry events, so they are not
   *  trusted (§7.4). */
  async function inWorktree(worktree: ShownWorktree, file: string): Promise<string | null> {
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
    forget(connection, issueId)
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

  /** "linked in Orca" in the Activity timeline (§6.1, §7.4): every link of the Sentry issue, in any
   *  worktree, named by its worktree. */
  async function linkedActivity(...ids: string[]): Promise<ActivityView[]> {
    let names = new Map<string, string>()
    try {
      names = new Map((await orca.host.call('workspace.list', {})).workspaces.map((w) => [w.id, w.name]))
    } catch {
      // The worktree id stands in for its name.
    }
    const found = (await Promise.all([...new Set(ids)].map((id) => links.ofIssue(id)))).flat()
    return found.map(({ worktreeId, link }) => ({
      id: `link:${worktreeId}`,
      kind: 'linked',
      text: `Linked in Orca to ${names.get(worktreeId) ?? worktreeId}`,
      at: new Date(link.linkedAt).toISOString(),
      by: null
    }))
  }

  /** Link / Unlink, the "Linked here" pill and Open <worktree> (§7.4). On the shown repo they
   *  follow the shown worktree; on a linked target repo, Link and Unlink are hidden and the pill
   *  and button name the linked worktree. */
  async function linkState({ connection, worktree, shownRepo }: Target, issueId: string) {
    const view = worktree && { id: worktree.id, name: worktree.name }
    // "Linked here" names the linked worktree, so it shows only while that worktree exists.
    if (!shownRepo) return { link: null, linkedHere: view !== null, openWorktree: view }
    if (!worktree || !view) return { link: null, linkedHere: false, openWorktree: null }
    const linked = (await links.read(worktree.id))?.links.some((l) => sameIssue(l, { connectionId: connection.id, issueId })) ?? false
    return { link: { worktree: view, linked }, linkedHere: linked, openWorktree: linked ? view : null }
  }

  /** A worktree's Worktree metadata at its first link (§8.1): repo path and branch, and for a local
   *  worktree its HEAD and base at link. */
  async function metadataOf(worktree: NonNullable<ShownWorktree>, repoId: string): Promise<WorktreeMetadata> {
    let branch: string | null = null
    try {
      const { workspaces } = await orca.host.call('workspace.list', {})
      branch = workspaces.find((w) => w.id === worktree.id)?.branch ?? null
    } catch {
      // The branch stays unknown; the merge check reads git itself (§9.2).
    }
    const common = { repoId, path: worktree.path, branch }
    if (worktree.hostId !== 'local') return common
    const [head, base] = await Promise.all([headSha(worktree.path), targetSha(worktree.path, await mappedRemoteOf(repoId))])
    return { ...common, ...(head ? { headSha: head } : {}), baseAtLink: base }
  }


  /** What Resolve and Archive write, and what the feedback says (§7.4 item 6). */
  const STATUS_WRITES = {
    resolve: { body: { status: 'resolved' }, done: 'Resolved' },
    archive: { body: { status: 'ignored', substatus: 'archived_until_escalating' }, done: 'Archived' }
  }

  return {
    /** For the agent tools (§10.3): the cached fetch, a link to any worktree, and dropping a
     *  cached Sentry issue after a write. */
    fetchCached,
    linkDetail,
    forget,

    async get(issueId: string): Promise<{ ok: true; issue: IssueView } | Refusal> {
      const target = await targetFor(issueId)
      if (!('connection' in target)) return target
      const { repo, mapping, connection } = target
      const fetched = await fetchIssue(connection, issueId)
      if (!('detail' in fetched)) return fetched
      const { detail, event } = fetched
      if (!mapping.projectIds.includes(String(detail.project.id))) {
        return refuse(`This Sentry issue isn't in ${repo.name}'s Sentry projects`)
      }
      // Opening the Issue screen ends the Regression warning on every link of it (§6.4), also on
      // links still holding the old id of a merged Sentry issue (§6.2).
      const now = Date.now()
      for (const id of new Set([issueId, String(detail.id)])) await links.acknowledge({ connectionId: connection.id, issueId: id }, now)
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
          activity: [...activityOf(detail.activity ?? []), ...(await linkedActivity(issueId, String(detail.id)))].sort(
            (a, b) => Date.parse(b.at) - Date.parse(a.at)
          ),
          source: sourceAccess(target),
          ...(await linkState(target, String(detail.id))),
          canFix: await canFix(repo.projectId)
        }
      }
    },

    /** Links the Sentry issue to the shown worktree, if the repo's own Repo mapping has its
     *  project (§8.1). The worktree's first link also stores its Worktree metadata. */
    async link(issueId: string): Promise<Result> {
      const target = await targetFor(issueId)
      if (!('connection' in target)) return target
      const { repo, mapping, connection, worktree } = target
      if (!target.shownRepo || !worktree) return refuse(`Open a worktree in ${repo.name} to link this Sentry issue`)
      const fetched = await fetchIssue(connection, issueId)
      if (!('detail' in fetched)) return fetched
      const linked = await linkDetail(worktree, repo, mapping, connection, fetched.detail)
      return linked.ok ? { ok: true } : linked
    },

    /** Fix in worktree (§7.5): `workspace.create` in the target repo with `open`, the agent and its
     *  prompt (both left out for no agent, and no `baseBranch`, so Orca picks the base); then the
     *  Sentry issue is linked to the workspace id Orca returns (§8.1). */
    async fix(issueId: string, name: string, agent: FixAgent, prompt: string): Promise<{ ok: true; worktree: { id: string; name: string } } | Refusal> {
      const target = await targetFor(issueId)
      if (!('connection' in target)) return target
      const { repo, mapping, connection } = target
      if (!(await canFix(repo.projectId))) return refuse("Fix in worktree isn't available for remote-host repos in v1")
      const fetched = await fetchIssue(connection, issueId)
      if (!('detail' in fetched)) return fetched
      const { detail } = fetched
      const projectId = String(detail.project.id)
      if (!mapping.projectIds.includes(projectId)) return refuse(`This Sentry issue isn't in ${repo.name}'s Sentry projects`)
      let workspaceId: string
      try {
        const withAgent = agent === 'none' ? {} : { agent, prompt }
        ;({ workspaceId } = await orca.host.call('workspace.create', { projectId: repo.projectId, name, ...withAgent, open: true }))
      } catch (error) {
        // Orca resolves name clashes itself; any error it gives shows as it is (§7.5).
        return refuse(`Couldn't create the worktree: ${error instanceof Error ? error.message : String(error)}`)
      }
      const created = await worktreeOf(workspaceId)
      const link = { connectionId: connection.id, issueId: String(detail.id), shortId: detail.shortId, projectId, linkedAt: Date.now(), acknowledgedAt: null }
      // Not listed yet: no path to read git at, so no SHAs; the merge check fills them (§8.1).
      await links.add(workspaceId, link, async () => (created ? metadataOf(created, repo.projectId) : { repoId: repo.projectId, path: '', branch: null }))
      return { ok: true, worktree: { id: workspaceId, name: created?.name ?? name } }
    },

    /** Unlinks the Sentry issue from the shown worktree; Undo writes the link back unchanged,
     *  with its `linkedAt` and `acknowledgedAt` (§7.4 Info). */
    async unlink(issueId: string): Promise<{ ok: true; feedback: Feedback } | Refusal> {
      const target = await targetFor(issueId)
      if (!('connection' in target)) return target
      const { connection, worktree } = target
      if (!target.shownRepo || !worktree) return refuse('Open the worktree to unlink this Sentry issue from it')
      const gone = await links.remove(worktree.id, { connectionId: connection.id, issueId })
      if (!gone) return refuse(`This Sentry issue isn't linked to ${worktree.name}`)
      return {
        ok: true,
        feedback: feedback(`Unlinked from ${worktree.name}`, async () =>
          (await links.restore(worktree.id, gone)) ? { ok: true } : refuse(`${worktree.name} is no longer in Orca`)
        )
      }
    },

    /** Resolve, Archive, Take or Skip (§7.4 item 6). The prior state is kept for Undo. */
    async act(issueId: string, action: TriageAction): Promise<{ ok: true; feedback: Feedback } | Refusal> {
      const target = await targetFor(issueId)
      if (!('connection' in target)) return target
      const { connection } = target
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
      const target = await targetFor(issueId)
      if (!('connection' in target)) return target
      const { connection } = target
      const path = `${issuePath(connection, issueId)}comments/`
      const posted = await client.write<{ id: string }>(connection, path, { method: 'POST', body: { text } })
      if (posted.kind !== 'ok') return refusalOf(posted, connection, 'post the comment')
      forget(connection, issueId)
      const activityId = String(posted.body.id)
      return {
        ok: true,
        feedback: feedback('Comment posted', async () => {
          const deleted = await client.write(connection, `${path}${encodeURIComponent(activityId)}/`, { method: 'DELETE' })
          if (deleted.kind !== 'ok') return refusalOf(deleted, connection, 'undo')
          forget(connection, issueId)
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

    /** Opens a frame's file in the Sentry issue's worktree (the target's, §7.4), at the top (item 3). */
    async openFile(issueId: string, file: string): Promise<Result> {
      const target = await targetFor(issueId)
      const worktree = 'connection' in target ? target.worktree : null
      const path = await inWorktree(worktree, file)
      if (!worktree || !path) return refuse(`${file} isn't in this worktree`)
      try {
        await orca.host.call('editor.open', { workspaceId: worktree.id, path: relative(await realpath(worktree.path), path) })
      } catch (error) {
        return refuse(`Couldn't open ${file}: ${error instanceof Error ? error.message : String(error)}`)
      }
      return { ok: true }
    },

    /** Shows a worktree in Orca: the Issue screen's Open <worktree> (§7.4 item 6). */
    async openWorktree(worktreeId: string): Promise<Result> {
      try {
        await orca.host.call('workspace.open', { workspaceId: worktreeId })
        return { ok: true }
      } catch (error) {
        return refuse(`Couldn't open the worktree: ${error instanceof Error ? error.message : String(error)}`)
      }
    },

    /** The source around `line` from the Sentry issue's worktree on disk (§7.4 Trace). */
    async source(issueId: string, file: string, line: number | null): Promise<{ ok: true; lines: SourceLine[] } | Refusal> {
      const target = await targetFor(issueId)
      const path = await inWorktree('connection' in target ? target.worktree : null, file)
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

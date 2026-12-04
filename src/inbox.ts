// The shown repo's queues (spec §6.2 Inbox and Mine polls, §6.3 cache, §6.5 skipped projects, §6.6
// order and "100+", §7.3 Skip): polled every 60 s and when the shown repo changes, kept in memory.
import type { InboxView, IssueRow } from 'orca'
import type { Connection } from './connections'
import { keyOf } from './links'
import type { RepoRecord } from './repo-mapping'
import type { createSentryClient } from './sentry-client'
import { nextCursor } from './sentry-api'
import type { createSkips, Skip } from './skips'

const INBOX_QUERY = 'is:unresolved is:unassigned substatus:[new,regressed,escalating]'
const MINE_QUERY = 'is:unresolved assigned:me'
const ALL_QUERY = 'is:unresolved'
/** A skipped project is retried every 30 min (§6.5). */
const SKIPPED_RETRY_MS = 30 * 60_000

/** A Sentry issue as the issue list returns it (test/fixtures/sentry/issues.json). */
export type SentryIssue = {
  id: string
  shortId: string
  title: string
  substatus?: string | null
  priority?: string | null
  count: string
  lastSeen: string
  metadata?: { filename?: string }
  project: { id: string }
}

type Queue = { issues: SentryIssue[]; hits: number }
type Cache = { projectId: string; connectionId: string; at: number; inbox: Queue; mine: Queue }

const PRIORITY = ['high', 'medium', 'low']
const rank = (priority: string | null | undefined) => {
  const at = PRIORITY.indexOf(priority ?? '')
  return at === -1 ? PRIORITY.length : at
}
/** Priority (high, medium, low), then last seen (§6.6). */
const byPriority = (a: SentryIssue, b: SentryIssue) =>
  rank(a.priority) - rank(b.priority) || Date.parse(b.lastSeen) - Date.parse(a.lastSeen)

export const toRow = (issue: SentryIssue): IssueRow => ({
  id: String(issue.id),
  shortId: issue.shortId,
  title: issue.title,
  substatus: issue.substatus ?? null,
  // The list has no line number (#63): the file alone until that's decided.
  file: issue.metadata?.filename ?? null,
  events: Number(issue.count) || 0,
  lastSeen: issue.lastSeen
})

/** A tab's count: the rows shown, or "100+" when Sentry has more than one page (§6.6). */
const countOf = (shown: number, hits: number) => (hits > 100 ? '100+' : String(shown))
/** The All tab's count: Sentry's `X-Hits`, or "100+" (§7.3). */
const hitsCount = (hits: number) => (hits > 100 ? '100+' : String(hits))

type Deps = {
  client: ReturnType<typeof createSentryClient>
  skips: ReturnType<typeof createSkips>
  loadConnections: () => Promise<Connection[]>
  mappingOf: (projectId: string) => Promise<RepoRecord['mapping'] | undefined>
  shownRepo: () => { projectId: string; name: string } | null
  /** Every Linked issue as `connectionId:issueId`; the Inbox leaves them out (§7.3). */
  linkedKeys: () => Promise<Set<string>>
  onChanged: () => Promise<void> | void
}

export function createInbox({ client, skips, loadConnections, mappingOf, shownRepo, linkedKeys, onChanged }: Deps) {
  let cache: Cache | null = null
  /** Sentry projects that answered 403, per Connection, with when they were last tried (§6.5). */
  const skippedProjects = new Map<string, number>()
  const skippedKey = (connectionId: string, projectId: string) => `${connectionId}:${projectId}`
  const isProjectSkipped = (connectionId: string, projectId: string) => skippedProjects.has(skippedKey(connectionId, projectId))

  async function list(connection: Connection, query: string, projectIds: string[], background: boolean, cursor?: string) {
    return client.get<SentryIssue[]>(
      connection,
      `organizations/${connection.orgSlug}/issues/`,
      [
        ...projectIds.map((id): [string, string] => ['project', id]),
        ['query', query],
        ['sort', 'date'],
        ['limit', '100'],
        ...(cursor ? [['cursor', cursor] as [string, string]] : [])
      ],
      { background }
    )
  }

  /** The shown repo's mapping and Connection, when it has both. */
  async function shownMapping() {
    const repo = shownRepo()
    const mapping = repo && (await mappingOf(repo.projectId))
    const connection = mapping && (await loadConnections()).find((c) => c.id === mapping.connectionId)
    return repo && mapping && connection ? { repo, mapping, connection } : null
  }

  const hitsOf = (headers: Headers, issues: SentryIssue[]) => Number(headers.get('X-Hits')) || issues.length

  /** The Inbox of the accessible projects. A 403 for the whole request re-runs it once per project,
   *  and projects that answer 403 are skipped (§6.5). Null when the poll failed. */
  async function pollProjects(
    connection: Connection,
    projectIds: string[],
    background: boolean
  ): Promise<{ queue: Queue; covered: string[] } | null> {
    if (projectIds.length === 0) return { queue: { issues: [], hits: 0 }, covered: [] }
    const allProjects = await list(connection, INBOX_QUERY, projectIds, background)
    if (allProjects.kind === 'ok') {
      return { queue: { issues: allProjects.body, hits: hitsOf(allProjects.headers, allProjects.body) }, covered: projectIds }
    }
    if (allProjects.kind !== 'status' || allProjects.status !== 403) return null
    return pollEach(connection, projectIds, background, false)
  }

  /** One Inbox request per project; a 403 marks the project skipped. Any other failure fails the
   *  poll, except while `retrying` skipped projects: those just stay skipped. */
  async function pollEach(
    connection: Connection,
    projectIds: string[],
    background: boolean,
    retrying: boolean
  ): Promise<{ queue: Queue; covered: string[] } | null> {
    const queue: Queue = { issues: [], hits: 0 }
    const covered: string[] = []
    for (const id of projectIds) {
      const project = await list(connection, INBOX_QUERY, [id], background)
      if (project.kind === 'ok') {
        skippedProjects.delete(skippedKey(connection.id, id))
        queue.issues.push(...project.body)
        queue.hits += hitsOf(project.headers, project.body)
        covered.push(id)
      } else if (project.kind === 'status' && project.status === 403) {
        skippedProjects.set(skippedKey(connection.id, id), Date.now())
      } else if (!retrying) {
        return null
      }
    }
    return { queue, covered }
  }

  /** Ends the Skips this poll answers for: trigger 2 for every returned issue, trigger 3 for the
   *  covered projects of a successful Inbox poll (§7.3). */
  async function endSkips(connectionId: string, covered: string[], seen: SentryIssue[], inboxIds: Set<string>) {
    const active = (await skips.active()).filter((s) => s.connectionId === connectionId)
    const byId = new Map(seen.map((issue) => [String(issue.id), issue]))
    const ended = active.filter((skip: Skip) => {
      const issue = byId.get(skip.issueId)
      const substatus = issue?.substatus ?? ''
      if (issue && (substatus === 'regressed' || substatus === 'escalating') && substatus !== skip.substatus) return true
      return covered.includes(skip.projectId) && !inboxIds.has(skip.issueId)
    })
    await skips.end(ended)
  }

  let polling: Promise<void> = Promise.resolve()

  /** One Inbox and Mine poll of the shown repo. `manual` (the refresh icon, §6.2) goes through
   *  waits and retries every skipped project. */
  async function pollOnce(manual: boolean): Promise<void> {
    const shown = await shownMapping()
    if (!shown) return
    const { repo, mapping, connection } = shown
    const background = !manual
    if (background && client.blocked(connection)) return

    const now = Date.now()
    const skippedAt = (id: string) => skippedProjects.get(skippedKey(connection.id, id))
    const accessible = mapping.projectIds.filter((id) => skippedAt(id) === undefined)
    // Skipped projects are retried one request each, every 30 min or on the refresh icon (§6.5).
    const retries = mapping.projectIds.filter((id) => {
      const at = skippedAt(id)
      return at !== undefined && (manual || now - at >= SKIPPED_RETRY_MS)
    })

    const inbox = await pollProjects(connection, accessible, background)
    if (!inbox) return
    const retried = (await pollEach(connection, retries, background, true))!
    inbox.queue.issues.push(...retried.queue.issues)
    inbox.queue.hits += retried.queue.hits
    inbox.covered.push(...retried.covered)

    let mine: Queue = { issues: [], hits: 0 }
    if (inbox.covered.length > 0) {
      const result = await list(connection, MINE_QUERY, inbox.covered, background)
      if (result.kind !== 'ok') return
      mine = { issues: result.body, hits: hitsOf(result.headers, result.body) }
    }
    // The repo may have changed while Sentry answered; the next poll covers the new one.
    if (shownRepo()?.projectId !== repo.projectId) return

    const inboxIds = new Set(inbox.queue.issues.map((issue) => String(issue.id)))
    await endSkips(connection.id, inbox.covered, [...inbox.queue.issues, ...mine.issues], inboxIds)
    cache = { projectId: repo.projectId, connectionId: connection.id, at: Date.now(), inbox: inbox.queue, mine }
    await onChanged()
  }

  return {
    /** Polls the shown repo, one poll at a time. */
    poll(manual = false): Promise<void> {
      polling = polling.then(() => pollOnce(manual), () => pollOnce(manual))
      return polling
    },

    /** Polls now, retrying skipped projects: on token replace and Repo mapping edits (§6.5). */
    retrySkipped(): Promise<void> {
      for (const key of skippedProjects.keys()) skippedProjects.set(key, 0)
      return this.poll()
    },

    /** Whether a Sentry project is skipped after a 403, for the Repos line (§6.5). */
    isSkipped: isProjectSkipped,

    /** The Inbox count for the status bar (§6.7 signal 4); null with no shown repo. */
    async statusCount(): Promise<string | null> {
      const view = await this.view()
      if (!view.shownRepo) return null
      return view.inbox?.count ?? '–'
    },

    /** What the Inbox screen shows (§7.3). */
    async view(): Promise<Omit<InboxView, 'shownWorktree' | 'linked' | 'banners'>> {
      const shown = await shownMapping()
      if (!shown) {
        return { shownRepo: shownRepo(), connection: null, updatedAt: null, inbox: null, mine: null, skipped: 0, noAccess: false }
      }
      const { repo, mapping, connection } = shown
      const cached = cache?.projectId === repo.projectId && cache.connectionId === connection.id ? cache : null
      const active = (await skips.active()).filter(
        (s) => s.connectionId === connection.id && mapping.projectIds.includes(s.projectId)
      )
      const skippedIds = new Set(active.map((s) => s.issueId))
      const linked = await linkedKeys()
      const listed = cached ? cached.inbox.issues.filter((i) => !linked.has(keyOf({ connectionId: connection.id, issueId: String(i.id) }))) : []
      const inboxIssues = listed.filter((i) => !skippedIds.has(String(i.id))).sort(byPriority)
      return {
        shownRepo: repo,
        connection: { id: connection.id, name: connection.name, status: connection.status },
        updatedAt: cached?.at ?? null,
        inbox: cached ? { rows: inboxIssues.map(toRow), count: countOf(inboxIssues.length, cached.inbox.hits) } : null,
        mine: cached
          ? { rows: [...cached.mine.issues].sort(byPriority).map(toRow), count: countOf(cached.mine.issues.length, cached.mine.hits) }
          : null,
        skipped: listed.filter((i) => skippedIds.has(String(i.id))).length,
        noAccess: mapping.projectIds.length > 0 && mapping.projectIds.every((id) => isProjectSkipped(connection.id, id))
      }
    },

    /** One page of the All tab, in Sentry's last-seen order; the projects the polls skip are left
     *  out (§6.3, §6.5, §6.6). */
    async all(cursor?: string): Promise<{ ok: true; rows: IssueRow[]; count: string; cursor: string | null } | { ok: false; message: string }> {
      const shown = await shownMapping()
      if (!shown) return { ok: false, message: 'Open a worktree in a repo that uses Sentry' }
      const { mapping, connection } = shown
      const projectIds = mapping.projectIds.filter((id) => !isProjectSkipped(connection.id, id))
      if (projectIds.length === 0) return { ok: false, message: "No access to this repo's Sentry projects" }
      const result = await list(connection, ALL_QUERY, projectIds, false, cursor)
      if (result.kind === 'status' && result.status === 429) {
        // A 429 on a panel request says how long to wait (§6.5).
        const seconds = Math.max(1, Math.ceil((client.waitUntil(connection) - Date.now()) / 1000))
        return { ok: false, message: `Sentry asks to wait ${seconds} s before loading more` }
      }
      if (result.kind !== 'ok') {
        // A panel call never waits, so this is a status or no answer.
        const reason = result.kind === 'status' ? `Sentry answered ${result.status}` : result.kind === 'unreachable' ? result.reason : ''
        return { ok: false, message: `Couldn't load the Sentry issues: ${reason}` }
      }
      return {
        ok: true,
        rows: result.body.map(toRow),
        // All counts Sentry's X-Hits, not the rows loaded so far (§7.3).
        count: hitsCount(hitsOf(result.headers, result.body)),
        cursor: nextCursor(result.headers.get('link'))
      }
    },

    /** Skips a Sentry issue in the shown repo's Inbox (§7.3). `fromDetail` gives its project and
     *  substatus when the Inbox cache doesn't have it. */
    async skip(issueId: string, fromDetail?: { projectId: string; substatus: string }): Promise<{ ok: true } | { ok: false; message: string }> {
      const listed = cache?.inbox.issues.find((i) => String(i.id) === issueId)
      const issue = listed ? { projectId: String(listed.project.id), substatus: listed.substatus ?? '' } : fromDetail
      if (!cache || !issue) return { ok: false, message: 'This Sentry issue is no longer in the Inbox' }
      await skips.add({ connectionId: cache.connectionId, issueId, skippedAt: Date.now(), ...issue })
      await onChanged()
      return { ok: true }
    },

    /** A Sentry issue left these lists by an own write; the next poll confirms it (§6.3). */
    async forget(issueId: string, lists: ('inbox' | 'mine')[]): Promise<void> {
      if (!cache) return
      const keep = (issue: SentryIssue) => String(issue.id) !== issueId
      for (const list of lists) cache[list].issues = cache[list].issues.filter(keep)
      await onChanged()
    },

    /** A Sentry issue moved between lists by an own write, e.g. Take; `issue` lists it when the
     *  cache doesn't have it. The next poll confirms it (§6.3). */
    async move(issueId: string, from: 'inbox' | 'mine', to: 'inbox' | 'mine', issue: SentryIssue): Promise<void> {
      if (!cache) return
      const keep = (listed: SentryIssue) => String(listed.id) !== issueId
      const moved = cache[from].issues.find((listed) => !keep(listed)) ?? issue
      cache[from].issues = cache[from].issues.filter(keep)
      cache[to].issues = [...cache[to].issues.filter(keep), moved]
      await onChanged()
    },

    /** Tells the status bar and the panel that what the Inbox shows changed, e.g. a Skip ended. */
    changed: () => onChanged(),

    /** "bring back": ends the Skips hidden from the shown repo's Inbox (§7.3). */
    async bringBack(): Promise<{ ok: true }> {
      if (cache) {
        const ids = new Set(cache.inbox.issues.map((i) => String(i.id)))
        const active = (await skips.active()).filter((s) => s.connectionId === cache!.connectionId && ids.has(s.issueId))
        await skips.end(active)
        await onChanged()
      }
      return { ok: true }
    }
  }
}

// The Linked poll (spec §6.2) and the Linked tab (§7.3): every Linked issue across all worktrees,
// one request per Connection every 2 min, kept in worker memory only.
import type { LinkedQueue } from 'orca'
import type { Connection } from './connections'
import type { ShownWorktree } from './focus'
import { toRow, type SentryIssue } from './inbox'
import { keyOf, type createLinks, type Link } from './links'
import type { createSentryClient } from './sentry-client'
import type { createSkips } from './skips'

/** Up to 100 ids per Linked poll request (§6.2). */
const GROUPS_PER_REQUEST = 100
const REMOTE_HOST_NOTE = "Resolve on merge isn't available for remote-host worktrees in v1"

type Detail = SentryIssue & { activity?: { type: string; dateCreated: string }[] }

type Deps = {
  client: ReturnType<typeof createSentryClient>
  links: ReturnType<typeof createLinks>
  skips: ReturnType<typeof createSkips>
  loadConnections: () => Promise<Connection[]>
  onChanged: () => Promise<void> | void
}

const issueKey = (connectionId: string, issueId: string) => keyOf({ connectionId, issueId })
const issuePath = (connection: Connection, issueId: string) =>
  `organizations/${connection.orgSlug}/issues/${encodeURIComponent(issueId)}/`

export function createLinked({ client, links, skips, loadConnections, onChanged }: Deps) {
  /** What the last poll said about each Linked issue, by Connection and Sentry issue id. */
  const polled = new Map<string, SentryIssue>()
  /** Linked issues whose detail fetch answered 404 or 403 (§6.2). */
  const notFound = new Set<string>()
  /** For each regressed Linked issue: its newest `set_regression` (ms, null when it has none), and
   *  the `lastSeen` it was read at, so the detail is fetched again only after a new event (§6.4). */
  const regressions = new Map<string, { lastSeen: string; at: number | null }>()

  const newestRegression = (activity: Detail['activity']) => {
    const times = (activity ?? []).filter((a) => a.type === 'set_regression').map((a) => Date.parse(a.dateCreated))
    return times.length > 0 ? Math.max(...times) : null
  }

  /** Reads when a Linked issue last regressed. Only an issue showing `substatus=regressed` gets its
   *  detail fetched (§6.4); a detail already in hand is used as it is. A regression comes with a new
   *  event, so the detail is fetched again only once `lastSeen` moves. */
  async function checkRegression(connection: Connection, issue: Detail, background: boolean): Promise<void> {
    const key = issueKey(connection.id, String(issue.id))
    if (issue.substatus !== 'regressed') {
      regressions.delete(key)
      return
    }
    if (issue.activity) {
      regressions.set(key, { lastSeen: issue.lastSeen, at: newestRegression(issue.activity) })
      return
    }
    if (regressions.get(key)?.lastSeen === issue.lastSeen) return
    const detail = await client.get<Detail>(connection, issuePath(connection, String(issue.id)), [], { background })
    if (detail.kind === 'ok') regressions.set(key, { lastSeen: issue.lastSeen, at: newestRegression(detail.body.activity) })
  }
  let polling: Promise<void> = Promise.resolve()

  /** When the link's Sentry issue regressed, if that is after both its `linkedAt` and its
   *  `acknowledgedAt` (§6.4); null when it doesn't warn. */
  function warningAt(link: Link): number | null {
    const at = regressions.get(keyOf(link))?.at
    if (at == null || at <= link.linkedAt || (link.acknowledgedAt !== null && at <= link.acknowledgedAt)) return null
    return at
  }

  /** One detail fetch for an id the list didn't return (§6.2): a merge rewrites the links to the
   *  survivor, a 404 or 403 marks the link "Not found in Sentry". */
  async function fetchMissing(connection: Connection, issueId: string, background: boolean): Promise<void> {
    const result = await client.get<Detail>(connection, issuePath(connection, issueId), [], { background })
    const key = issueKey(connection.id, issueId)
    if (result.kind === 'ok') {
      const survivor = String(result.body.id)
      notFound.delete(key)
      polled.set(issueKey(connection.id, survivor), result.body)
      await checkRegression(connection, result.body, background)
      if (survivor !== issueId) {
        polled.delete(key)
        await links.rewrite({ connectionId: connection.id, issueId }, { issueId: survivor, shortId: result.body.shortId })
        await skips.end([{ connectionId: connection.id, issueId }])
      }
    } else if (result.kind === 'status' && (result.status === 404 || result.status === 403)) {
      notFound.add(key)
    }
  }

  /** The Linked poll for one Connection: `group=<id>…&project=-1`, 100 ids a request. A 403 on
   *  the whole request falls back to one detail request per Linked issue for this round (§6.2). */
  async function pollConnection(connection: Connection, issueIds: string[], background: boolean): Promise<void> {
    for (let at = 0; at < issueIds.length; at += GROUPS_PER_REQUEST) {
      const chunk = issueIds.slice(at, at + GROUPS_PER_REQUEST)
      const query: [string, string][] = [...chunk.map((id): [string, string] => ['group', id]), ['project', '-1']]
      const result = await client.get<SentryIssue[]>(connection, `organizations/${connection.orgSlug}/issues/`, query, { background })
      if (result.kind === 'ok') {
        const returned = new Set(result.body.map((i) => String(i.id)))
        for (const found of result.body) {
          polled.set(issueKey(connection.id, String(found.id)), found)
          notFound.delete(issueKey(connection.id, String(found.id)))
          await checkRegression(connection, found, background)
        }
        for (const id of chunk.filter((id) => !returned.has(id))) await fetchMissing(connection, id, background)
      } else if (result.kind === 'status' && result.status === 403) {
        // The rest of this Connection's Linked issues go one by one this round, too.
        for (const id of issueIds.slice(at)) await fetchMissing(connection, id, background)
        return
      } else {
        // Waiting, Unreachable or Rejected: the next round tries again (§6.5).
        return
      }
    }
  }

  async function pollOnce(manual: boolean): Promise<void> {
    const byConnection = new Map<string, Set<string>>()
    for (const record of (await links.all()).values()) {
      for (const link of record.links) {
        const ids = byConnection.get(link.connectionId) ?? new Set()
        byConnection.set(link.connectionId, ids.add(link.issueId))
      }
    }
    if (byConnection.size === 0) return
    const connections = await loadConnections()
    // A failing Connection never stalls the others (§6.5).
    await Promise.all(
      [...byConnection].map(([id, ids]) => {
        const connection = connections.find((c) => c.id === id)
        return connection ? pollConnection(connection, [...ids], !manual) : undefined
      })
    )
    await onChanged()
  }

  /** A Linked issue as the Linked tab lists it: from the last poll, else from the link alone. */
  function rowOf(link: Link) {
    const key = keyOf(link)
    const found = polled.get(key)
    if (found && !notFound.has(key)) return { ...toRow(found), notFound: false }
    return {
      id: link.issueId,
      shortId: link.shortId,
      title: link.shortId,
      substatus: null,
      file: null,
      events: 0,
      lastSeen: '',
      notFound: notFound.has(key)
    }
  }

  return {
    /** Polls every Linked issue, one poll at a time; `manual` (the refresh icon) goes through waits. */
    poll(manual = false): Promise<void> {
      polling = polling.then(() => pollOnce(manual), () => pollOnce(manual))
      return polling
    },

    /** The Linked tab (§7.3): the shown worktree's Linked issues; null with no shown worktree. */
    async view(worktree: ShownWorktree): Promise<LinkedQueue | null> {
      if (!worktree) return null
      const linked = (await links.read(worktree.id))?.links ?? []
      return {
        rows: linked.map(rowOf),
        count: String(linked.length),
        note: worktree.hostId === 'local' ? null : REMOTE_HOST_NOTE
      }
    },

    /** The Regression warnings (§6.4), one per Sentry issue, newest `set_regression` first: a link
     *  warns when its Sentry issue regressed after both its `linkedAt` and its `acknowledgedAt`. */
    async warnings(): Promise<{ issueId: string; shortId: string; at: number }[]> {
      const found = new Map<string, { issueId: string; shortId: string; at: number }>()
      for (const record of (await links.all()).values()) {
        for (const link of record.links) {
          const at = warningAt(link)
          if (at !== null) found.set(keyOf(link), { issueId: link.issueId, shortId: link.shortId, at })
        }
      }
      return [...found.values()].sort((a, b) => b.at - a.at)
    },

    /** Whether this link's Regression warning is active (§6.4). */
    warns: (link: Link) => warningAt(link) !== null,

    /** Every Linked issue, in any worktree, as `connectionId:issueId`: the Inbox leaves them out. */
    async linkedKeys(): Promise<Set<string>> {
      const keys = new Set<string>()
      for (const record of (await links.all()).values()) for (const l of record.links) keys.add(keyOf(l))
      return keys
    }
  }
}

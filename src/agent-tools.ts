// The agent tools behind the MCP proxy (spec §10.2–§10.5): addressing a Sentry issue, the eight
// tools, and every failure the agent can act on as one plain-language `isError` text.
import { realpath } from 'node:fs/promises'
import { sep } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { ago, capped, compact, issueMarkdown, stackTrace, summary, type SummaryIssue } from './agent-markdown'
import { PLUGIN_VERSION, PROTOCOL, type Picked } from './agent-protocol'
import type { Connection } from './connections'
import { exceptionOf, NO_ACCESS, repoPath, type createIssues, type Failed, type IssueDetail, type SentryEvent, type SentryFrame } from './issue'
import type { createLinked } from './linked'
import { type createLinks, type Link } from './links'
import type { RepoRecord } from './repo-mapping'
import type { createSentryClient } from './sentry-client'

const MARKER = '_— via Orca agent_'
const SETTINGS = 'Orca → Sentry → Settings'
/** sentry.io's region hosts; any other `<slug>.sentry.io` is an org subdomain (§10.2). */
const REGIONS = new Set(['us', 'de'])
/** `sort` as the tool takes it, and as Sentry's list of Sentry issues does (§10.3). */
const SORTS: Record<string, string> = { last_seen: 'date', first_seen: 'new', events: 'freq', users: 'user' }
const SEARCH_LIMIT = 25
const ISSUE_FORMS = 'a short id (PROJ-123), a numeric id or a Sentry issue URL'
const ISSUE_REQUIRED = `\`issue\` is required: ${ISSUE_FORMS}`
const notAnIssue = (issue: string) => `\`${issue}\` isn't a Sentry issue: pass ${ISSUE_FORMS}`
const rejected = (connection: Connection) => `Sentry rejected the token of Connection ${connection.name}; replace it in ${SETTINGS} → Connections`

type Answer = { text: string; isError: boolean }
const ok = (text: string): Answer => ({ text, isError: false })
const fail = (text: string): Answer => ({ text, isError: true })

/** The worktree the agent runs in, with its repo's record (§10.1 Worktree context). */
type Here = {
  worktree: { id: string; name: string; hostId: string; path: string }
  repo: { projectId: string; name: string }
  record: RepoRecord | undefined
} | null

/** A parsed `issue` (§10.2): an id or short id, with the org and event a URL names. */
type IssueRef = { id: string; urlSlug: string | null; eventId: string | null }

type Deps = {
  orca: OrcaWorkerApi
  client: ReturnType<typeof createSentryClient>
  loadConnections: () => Promise<Connection[]>
  loadRepos: () => Promise<Record<string, RepoRecord>>
  slugOf: (connectionId: string, projectId: string) => string
  links: ReturnType<typeof createLinks>
  linked: ReturnType<typeof createLinked>
  issues: ReturnType<typeof createIssues>
  /** A link changed: the Inbox, Linked tab and status bar follow. */
  linksChanged: () => Promise<void>
}

/** The org slug from `org` (§10.2): the slug, or `sentry.io/<slug>`, `<region>.sentry.io/<slug>`,
 *  with or without `https://`. */
export function orgSlugOf(org: string): string {
  const bare = org.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  const parts = bare.split('/')
  return (parts.length > 1 && /(^|\.)sentry\.io$/i.test(parts[0]!) ? parts[1]! : bare).toLowerCase()
}

/** Reads `issue` (§10.2): a URL picks its org, and its `/events/<id>/` the event; a short id or
 *  numeric id stands as it is. */
export function parseIssue(issue: string): IssueRef | { error: string } {
  const text = issue.trim()
  if (/^\d+$/.test(text) || /^[A-Za-z0-9][A-Za-z0-9_]*(-[A-Za-z0-9_]+)*-[A-Za-z0-9]+$/.test(text)) {
    return { id: text, urlSlug: null, eventId: null }
  }
  let url: URL
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    return { error: notAnIssue(issue) }
  }
  const host = url.hostname.toLowerCase()
  if (!text.includes('/') || !(host === 'sentry.io' || host.endsWith('.sentry.io'))) {
    return text.includes('/') || text.includes('.')
      ? { error: 'Sentry for Orca supports sentry.io only' }
      : { error: notAnIssue(issue) }
  }
  const eventId = /\/events\/([^/]+)/.exec(url.pathname)?.[1] ?? null
  const sub = host === 'sentry.io' ? null : host.slice(0, -'.sentry.io'.length)
  if (sub && !REGIONS.has(sub)) {
    const id = /\/issues\/([^/]+)/.exec(url.pathname)?.[1]
    return id ? { id: decodeURIComponent(id), urlSlug: sub, eventId } : { error: `${issue} isn't a Sentry issue URL` }
  }
  const match = /\/organizations\/([^/]+)\/issues\/([^/]+)/.exec(url.pathname)
  return match ? { id: decodeURIComponent(match[2]!), urlSlug: match[1]!.toLowerCase(), eventId } : { error: `${issue} isn't a Sentry issue URL` }
}

export function createAgentTools({ orca, client, loadConnections, loadRepos, slugOf, links, linked, issues, linksChanged }: Deps) {
  /** The worktree whose path contains `cwd`, the longest path winning (§10.1). */
  async function worktreeAt(cwd: string) {
    let workspaces
    try {
      workspaces = (await orca.host.call('workspace.list', {})).workspaces
    } catch {
      return null
    }
    const inside = (path: string) => cwd === path || cwd.startsWith(path.endsWith(sep) ? path : `${path}${sep}`)
    // A worktree path may go through a symlink (macOS /tmp); the agent's cwd never does.
    const real = async (path: string) => realpath(path).catch(() => path)
    const matches = await Promise.all(
      workspaces.filter((w) => w.path && w.projectId).map(async (w) => ({ w, at: [w.path, await real(w.path)].find(inside) }))
    )
    return matches.filter((m) => m.at).sort((a, b) => b.at!.length - a.at!.length)[0]?.w ?? null
  }

  async function hereOf(cwd: string): Promise<Here> {
    const found = await worktreeAt(cwd)
    if (!found) return null
    const projectId = found.projectId ?? ''
    let name = projectId
    try {
      name = (await orca.host.call('project.list', {})).projects.find((p) => p.id === projectId)?.name ?? name
    } catch {
      // The repo id stands in for its name.
    }
    return {
      worktree: { id: found.id, name: found.name, hostId: found.hostId ?? 'local', path: found.path },
      repo: { projectId, name },
      record: (await loadRepos())[projectId]
    }
  }

  /** The org a call names (§10.2): the URL's, or a given `org`; an error when they differ. */
  function slugFor(org: string | undefined, urlSlug: string | null): string | null | Answer {
    const given = org ? orgSlugOf(org) : null
    if (urlSlug && given && given !== urlSlug) return fail(`\`org\` ${given} contradicts the URL's org ${urlSlug}; leave \`org\` out or fix it`)
    return urlSlug ?? given
  }

  /** The one Connection for an org slug; none, or the same org twice, is an error (§10.2). */
  function bySlug(all: Connection[], slug: string): Connection | Answer {
    const matches = all.filter((c) => c.orgSlug.toLowerCase() === slug)
    if (matches.length === 0) return fail(`No Connection for org \`${slug}\`; add it in ${SETTINGS} → Connections`)
    if (matches.length > 1) return fail(`Org \`${slug}\` has several Connections: ${matches.map((c) => c.name).join(', ')}; remove the extra ones in ${SETTINGS} → Connections`)
    return matches[0]!
  }

  const choices = (all: Connection[]) => all.map((c) => `${c.name} (\`${c.orgSlug}\`)`).join(', ')

  /** The Connection a call uses (§10.2): the URL's org, a given `org`, the worktree's Repo mapping,
   *  or the only Connection there is. */
  async function connectionFor(here: Here, org: string | undefined, urlSlug: string | null): Promise<Connection | Answer> {
    const all = await loadConnections()
    if (all.length === 0) return fail(`No Connection yet; add one in ${SETTINGS} → Connections`)
    const slug = slugFor(org, urlSlug)
    if (typeof slug !== 'string' && slug !== null) return slug
    let picked: Connection | undefined
    if (slug) {
      const named = bySlug(all, slug)
      if ('isError' in named) return named
      picked = named
    } else {
      const mapped = here?.record?.mapping
      picked = mapped ? all.find((c) => c.id === mapped.connectionId) : all.length === 1 ? all[0] : undefined
      if (!picked) {
        return fail(`There are several Connections: ${choices(all)}. Pass \`org\`, or a full Sentry issue URL (https://<org>.sentry.io/issues/<id>/)`)
      }
    }
    if (picked!.status === 'Rejected') return fail(rejected(picked!))
    return picked!
  }

  /** What a failed Sentry call tells the agent (§10.5). */
  function failure(result: Failed, connection: Connection, notFound?: string): Answer {
    if (result.kind === 'status') {
      if (result.status === 404 && notFound) return fail(notFound)
      if (result.status === 403) return fail(NO_ACCESS)
      if (result.status === 401) return fail(rejected(connection))
      if (result.status === 429) {
        const reset = Number(result.headers.get('X-Sentry-Rate-Limit-Reset'))
        const seconds = Number.isFinite(reset) && reset > 0 ? Math.max(1, Math.ceil(reset - Date.now() / 1000)) : 60
        return fail(`Sentry is rate-limiting ${connection.name}; try again in ${seconds} s`)
      }
      return fail(`Sentry answered ${result.status} for ${connection.name}; try again later`)
    }
    return fail(`Sentry is unreachable for ${connection.name} (${result.reason}); try again later`)
  }

  /** The Sentry issue `issue` names, fetched (30 s cache, §6.3), with its Connection. */
  async function resolve(here: Here, args: Record<string, unknown>) {
    if (typeof args.issue !== 'string' || !args.issue.trim()) return fail(ISSUE_REQUIRED)
    const ref = parseIssue(args.issue)
    if ('error' in ref) return fail(ref.error)
    const connection = await connectionFor(here, stringArg(args.org), ref.urlSlug)
    if ('isError' in connection) return connection
    const fetched = await issues.fetchCached(connection, ref.id)
    if (!('detail' in fetched)) return failure(fetched, connection, `Sentry issue ${ref.id} not found in ${connection.orgSlug}`)
    return { ref, connection, ...fetched }
  }

  const noWorktree = (tool: string) =>
    fail(`${tool} needs an Orca worktree, and this agent isn't running in one. Start the agent in an Orca worktree.`)

  /** A Sentry issue's frames with repo paths from Sentry's code mappings
   *  (`stacktrace-link`, §10.3); a frame Sentry has none for keeps its own path (#68 interim). */
  async function repoPaths(connection: Connection, detail: IssueDetail, frames: SentryFrame[]) {
    const files = [...new Set(frames.filter((f) => f.inApp && f.filename).map((f) => f.filename!))].slice(0, 30)
    const paths = new Map<string, string>()
    await Promise.all(
      files.map(async (file) => {
        const result = await client.get<{ config?: { stackRoot?: string; sourceRoot?: string } | null }>(
          connection,
          `projects/${connection.orgSlug}/${detail.project.slug}/stacktrace-link/`,
          [['file', file]],
          { background: false }
        )
        const config = result.kind === 'ok' ? result.body?.config : null
        if (config?.stackRoot !== undefined && config.sourceRoot !== undefined && file.startsWith(config.stackRoot)) {
          paths.set(file, `${config.sourceRoot}${file.slice(config.stackRoot.length)}`.replace(/^\/+/, ''))
        }
      })
    )
    return frames.map((frame) => ({ frame, path: (frame.filename && paths.get(frame.filename)) ?? (frame.inApp ? repoPath(frame) : '') }))
  }

  const tools: Record<string, (here: Here, args: Record<string, unknown>, picked: Picked) => Promise<Answer>> = {
    async sentry_status(here, _args, picked) {
      const userData = process.env.ORCA_USER_DATA_PATH
      const all = await loadConnections()
      const mapping = here?.record?.mapping
      const repoState = !here
        ? 'No worktree: this agent isn\'t running in an Orca worktree.'
        : here.record?.notUsingSentry
          ? `Worktree ${here.worktree.name} in repo ${here.repo.name}: marked Not using Sentry.`
          : mapping
            ? `Worktree ${here.worktree.name} in repo ${here.repo.name}: mapped to ${all.find((c) => c.id === mapping.connectionId)?.orgSlug ?? '?'} / ${mapping.projectIds.map((p) => slugOf(mapping.connectionId, p)).join(', ')}.`
            : `Worktree ${here.worktree.name} in repo ${here.repo.name}: no Repo mapping (map it in ${SETTINGS} → Repos).`
      return ok(
        [
          `Orca instance: pid ${process.pid}${userData ? `, ${userData}` : ''}; picked because it ${picked === 'knows this worktree' ? 'knows this worktree' : `is ${picked}`}.`,
          repoState,
          all.length === 0 ? `Connections: none (add one in ${SETTINGS} → Connections).` : `Connections:\n${all.map((c) => `- ${c.name}: org \`${c.orgSlug}\`, ${c.status}`).join('\n')}`,
          `Plugin ${PLUGIN_VERSION}, protocol ${PROTOCOL}.`
        ].join('\n\n')
      )
    },

    async linked_issues(here) {
      if (!here) return noWorktree('linked_issues')
      const stored = (await links.read(here.worktree.id))?.links ?? []
      if (stored.length === 0) return ok(`No Linked issues in ${here.worktree.name}.`)
      const connections = await loadConnections()
      const found = new Map<string, SummaryIssue>()
      const unavailable = new Map<string, string>()
      for (const connectionId of new Set(stored.map((l) => l.connectionId))) {
        const connection = connections.find((c) => c.id === connectionId)
        const ids = stored.filter((l) => l.connectionId === connectionId).map((l) => l.issueId)
        const why = !connection ? 'its Connection was removed' : connection.status === 'Rejected' ? `Connection ${connection.name} is Rejected` : null
        if (why || !connection) {
          for (const id of ids) unavailable.set(`${connectionId}:${id}`, why!)
          continue
        }
        const result = await client.get<SummaryIssue[]>(
          connection,
          `organizations/${connection.orgSlug}/issues/`,
          [...ids.map((id): [string, string] => ['group', id]), ['project', '-1']],
          { background: false }
        )
        if (result.kind === 'ok') for (const issue of result.body) found.set(`${connectionId}:${issue.id}`, issue)
        else {
          const reason = result.kind === 'status' ? `Sentry answered ${result.status}` : result.kind === 'unreachable' ? `Sentry is unreachable (${result.reason})` : 'waiting'
          for (const id of ids) unavailable.set(`${connectionId}:${id}`, reason)
        }
      }
      const item = (link: Link) => {
        const key = `${link.connectionId}:${link.issueId}`
        const linkedLine = `linked ${ago(link.linkedAt)}${linked.warns(link) ? ' · ⚠ regressed since linked' : ''}`
        const issue = found.get(key)
        if (issue) return summary(issue, [linkedLine])
        const reason = unavailable.get(key) ?? 'not found in Sentry'
        return `- **${link.shortId}** (${link.issueId}) in project ${slugOf(link.connectionId, link.projectId)}: details unavailable: ${reason}\n  ${linkedLine}`
      }
      return ok(capped(`${stored.length} Linked issue${stored.length === 1 ? '' : 's'} in ${here.worktree.name}:\n\n${stored.map(item).join('\n')}`, 'use get_issue for one Sentry issue'))
    },

    async get_issue(here, args) {
      const found = await resolve(here, args)
      if ('isError' in found) return found
      const { ref, connection, detail } = found
      const want = stringArg(args.event) ?? ref.eventId
      let event: SentryEvent | null = found.event
      let label = 'recommended'
      if (want) {
        const path = `organizations/${connection.orgSlug}/issues/${encodeURIComponent(String(detail.id))}/events/${encodeURIComponent(want)}/`
        const fetched = await client.get<SentryEvent>(connection, path, [], { background: false })
        if (fetched.kind !== 'ok') return failure(fetched as Failed, connection, `Event ${want} not found for ${detail.shortId}; pass \`event\` as latest, oldest or an event id`)
        event = fetched.body
        label = want
      }
      const frames = [...(exceptionOf(event)?.stacktrace?.frames ?? [])]
      const trace = stackTrace(await repoPaths(connection, detail, frames), args.full_stacktrace === true)
      return ok(capped(issueMarkdown(detail, event, trace, label), 'leave out `full_stacktrace`, or ask list_events for other events'))
    },

    async search_issues(here, args) {
      const sortArg = stringArg(args.sort) ?? 'last_seen'
      const sort = SORTS[sortArg]
      if (!sort) return fail(`\`sort\` must be one of ${Object.keys(SORTS).join(', ')}`)
      const org = stringArg(args.org)
      if (!org && here?.record?.notUsingSentry) return fail(`${here.repo.name} is marked Not using Sentry in Orca; pass \`org\` to search an org`)
      const connection = await connectionFor(here, org, null)
      if ('isError' in connection) return connection
      const mapping = !org && here?.record?.mapping?.connectionId === connection.id ? here.record.mapping : null
      const projects = mapping ? mapping.projectIds : ['-1']
      const query = stringArg(args.query) ?? 'is:unresolved'
      const result = await client.get<SummaryIssue[]>(
        connection,
        `organizations/${connection.orgSlug}/issues/`,
        [...projects.map((p): [string, string] => ['project', p]), ['query', query], ['sort', sort], ['limit', String(SEARCH_LIMIT)]],
        { background: false }
      )
      if (result.kind === 'waiting') return fail(`Sentry is rate-limiting ${connection.name}; try again later`)
      if (result.kind !== 'ok') return failure(result, connection)
      const hits = Number(result.headers.get('X-Hits'))
      const total = Number.isFinite(hits) && hits > 0 ? (hits > 100 ? '100+' : String(hits)) : String(result.body.length)
      const scope = mapping ? mapping.projectIds.map((p) => slugOf(connection.id, p)).join(', ') : 'all projects'
      const header = `${result.body.length} of ${total} in ${connection.orgSlug} / ${scope} · sort ${sortArg}`
      return ok(capped([header, '', ...result.body.map((issue) => summary(issue))].join('\n'), 'narrow `query`'))
    },

    async list_events(here, args) {
      const limit = args.limit === undefined ? 25 : Number(args.limit)
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail('`limit` must be a whole number from 1 to 100')
      const found = await resolve(here, args)
      if ('isError' in found) return found
      const { connection, detail } = found
      type EventRow = { eventID?: string; id: string; dateCreated: string; tags?: { key: string; value: string }[] }
      const result = await client.get<EventRow[]>(
        connection,
        `organizations/${connection.orgSlug}/issues/${encodeURIComponent(String(detail.id))}/events/`,
        [['per_page', String(limit)]],
        { background: false }
      )
      if (result.kind === 'waiting') return fail(`Sentry is rate-limiting ${connection.name}; try again later`)
      if (result.kind !== 'ok') return failure(result, connection)
      const rows = result.body.slice(0, limit)
      const tag = (row: EventRow, key: string) => row.tags?.find((t) => t.key === key)?.value
      const lines = rows.map((row) =>
        [`- ${row.eventID ?? row.id}`, row.dateCreated, tag(row, 'release') && `release ${tag(row, 'release')}`, tag(row, 'environment')].filter(Boolean).join(' · ')
      )
      const total = Number(detail.count)
      const more = Number.isFinite(total) && total > rows.length
        ? `\n\n${rows.length} of ${compact(total)} events; pass \`limit\` up to 100, or use \`get_issue\` with \`event\`.`
        : ''
      return ok(`Events of **${detail.shortId}** (${detail.id}), newest first:\n${detail.permalink}\n\n${lines.join('\n')}${more}`)
    },

    async link_issue(here, args) {
      if (!here) return noWorktree('link_issue')
      if (here.record?.notUsingSentry) return fail(`${here.repo.name} is marked Not using Sentry in Orca, so nothing can be linked here`)
      const mapping = here.record?.mapping
      if (!mapping) return fail(`${here.repo.name} has no Repo mapping; map it in ${SETTINGS} → Repos first`)
      const found = await resolve(here, args)
      if ('isError' in found) return found
      const { connection, detail } = found
      const done = await issues.linkDetail(here.worktree, here.repo, mapping, connection, detail)
      if (!done.ok) return fail(`${detail.shortId} isn't in ${here.repo.name}'s Sentry projects; only Sentry issues from its own Repo mapping can be linked`)
      if (done.already) return ok(`${detail.shortId} was already linked to this worktree`)
      await linksChanged()
      void linked.poll()
      return ok(`Linked ${detail.shortId} (${detail.id}) to ${here.worktree.name}\n${detail.permalink}`)
    },

    async unlink_issue(here, args) {
      if (!here) return noWorktree('unlink_issue')
      if (typeof args.issue !== 'string' || !args.issue.trim()) return fail(ISSUE_REQUIRED)
      const ref = parseIssue(args.issue)
      if ('error' in ref) return fail(ref.error)
      const slug = slugFor(stringArg(args.org), ref.urlSlug)
      if (typeof slug !== 'string' && slug !== null) return slug
      const connections = await loadConnections()
      // An org is checked as for any tool, though unlinking needs no Sentry call (§10.5).
      const named = slug ? bySlug(connections, slug) : null
      if (named && 'isError' in named) return named
      const stored = (await links.read(here.worktree.id))?.links ?? []
      // The stored link knows its id, short id and Connection.
      const gone = stored.find(
        (l) => (l.issueId === ref.id || l.shortId.toLowerCase() === ref.id.toLowerCase()) && (!named || l.connectionId === named.id)
      )
      if (!gone) return ok(`${ref.id} was not linked to this worktree; nothing changed`)
      await links.remove(here.worktree.id, gone)
      await linksChanged()
      const org = connections.find((c) => c.id === gone.connectionId)?.orgSlug
      return ok(`Unlinked ${gone.shortId} (${gone.issueId}) from ${here.worktree.name}${org ? `\nhttps://${org}.sentry.io/issues/${gone.issueId}/` : ''}`)
    },

    async add_comment(here, args) {
      const text = stringArg(args.text)
      if (!text?.trim()) return fail('`text` is required: the comment, in Markdown')
      const found = await resolve(here, args)
      if ('isError' in found) return found
      const { connection, detail } = found
      // The marker is always the last line, and never twice (§10.3).
      const body = text.trimEnd().endsWith(MARKER) ? text : `${text}\n\n${MARKER}`
      const path = `organizations/${connection.orgSlug}/issues/${encodeURIComponent(String(detail.id))}/comments/`
      const posted = await client.write(connection, path, { method: 'POST', body: { text: body } })
      if (posted.kind !== 'ok') return failure(posted, connection)
      issues.forget(connection, String(detail.id))
      return ok(`Posted a comment on ${detail.shortId} (${detail.id})\n${detail.permalink}`)
    }
  }

  return {
    /** Whether this worker's `workspace.list` has a worktree containing `cwd` (§10.1 step 2). */
    knows: async (cwd: string) => (await worktreeAt(cwd)) !== null,

    async call(tool: string, args: Record<string, unknown>, cwd: string, picked: Picked): Promise<Answer> {
      const run = tools[tool]
      if (!run) return fail(`Unknown tool ${tool}`)
      return run(await hereOf(cwd), args, picked)
    }
  }
}

const stringArg = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)



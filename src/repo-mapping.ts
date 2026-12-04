// Repo mapping (spec §5): which Sentry projects belong to each Orca repo, under one Connection.
// Repo states and Repo mappings live together under one `storage` key (§2.1 key layout).
import type { OnMergeAction, RepoRow } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { refuse, REMOVED, tokenKey, type Connection, type Refusal } from './connections'
import { readRemotes, type Remote } from './git-config'
import type { Mapping } from './links'
import { matchesSentryRepo } from './remote-match'
import { getAllPages } from './sentry-api'

const STORAGE_KEY = 'repos'

/** A possible Repo mapping found by automatic mapping: one Connection's matched projects and the
 *  remote that won (§5.1). */
export type Candidate = { connectionId: string; projectIds: string[]; remote: string }

/** What's stored per Orca `projectId` (§2.1 Repo mapping and Repo state). */
export type RepoRecord = {
  mapping?: { connectionId: string; projectIds: string[]; origin: 'auto' | 'manual' }
  /** The git remote automatic mapping matched; kept through user edits. */
  mappedRemote?: string
  /** Repo status `Suggested`, while there is no saved Repo mapping. */
  suggested?: Candidate[]
  /** Repo status `Not using Sentry`. */
  notUsingSentry?: true
  /** The On-merge action (§9.1), stored only when changed from `next-release`. */
  onMerge?: 'resolve' | 'off'
}

export type { OnMergeAction }
/** A repo's On-merge action (§9.1). */
export const onMergeOf = (record: RepoRecord | undefined): OnMergeAction => record?.onMerge ?? 'next-release'

type OrcaProject = { id: string; name: string; kind: 'git' | 'folder'; hostId: string; path: string }
type SentryRepo = { id: string; name: string; url?: string | null }
type CodeMapping = { projectId: string; repoId: string }
type ProjectRepo = { projectId: string; repositoryId: string }
type SentryProject = { id: string; slug: string }

/** One Connection's view of Sentry for matching: its repos, and the projects of each repo. */
type SentryIndex = { repos: SentryRepo[]; projectsByRepo: Map<string, string[]>; projects: SentryProject[] }

const isLocal = (project: OrcaProject) => project.hostId === 'local'

type Result = { ok: true } | Refusal

/** The lines under a repo's row that this slice knows about (§5.3). */
function linesOf(repo: OrcaProject, record: RepoRecord): string[] {
  if (isLocal(repo)) return []
  return record.mapping
    ? ["Agent tools and Fix in worktree aren't available for remote hosts in v1"]
    : ["Pick a Sentry project (remote host, can't read git)"]
}

/** What a Repo mapping change would unlink, with the confirmation's text (§5.3). */
export type Unlinking = { count: number; message: string | null }

/** Repo mapping over the worker's storage, Orca's `project.list`, git config files and Sentry. */
export function createRepoMapping(
  orca: OrcaWorkerApi,
  loadConnections: () => Promise<Connection[]>,
  unlinking: (projectId: string, mapping: Mapping | null) => Promise<Unlinking>
) {
  const load = async (): Promise<Record<string, RepoRecord>> =>
    ((await orca.storage.get(STORAGE_KEY)) as Record<string, RepoRecord> | null) ?? {}

  /** Every write is a load-change-save under one queue, so a slow scan can't overwrite an edit or a
   *  Connection removal that landed while it waited on Sentry. */
  let writing: Promise<unknown> = Promise.resolve()
  function write(change: (records: Record<string, RepoRecord>) => void | Promise<void>): Promise<void> {
    const run = async () => {
      const records = await load()
      await change(records)
      await orca.storage.set(STORAGE_KEY, records)
    }
    const next = writing.then(run, run)
    writing = next.catch(() => undefined)
    return next
  }

  /** The Orca repos (§5.3): git projects from `project.list`; null when it fails. #61 decides
   *  whether folders belong. */
  async function orcaRepos(): Promise<{ repos: OrcaProject[]; complete: boolean } | null> {
    try {
      const { projects, truncated } = await orca.host.call('project.list', {})
      return { repos: (projects as OrcaProject[]).filter((p) => p.kind === 'git'), complete: !truncated }
    } catch {
      return null
    }
  }

  /** Sentry projects per Connection, kept in memory for naming them in the list. */
  const projectNames = new Map<string, SentryProject[]>()

  /** One Connection's repos and their projects (§5.1 steps 2-3); null when Sentry can't answer. */
  async function indexOf(connection: Connection): Promise<SentryIndex | null> {
    const token = await orca.secrets.get(tokenKey(connection.id))
    if (!token) return null
    const base = connection.apiBaseUrl
    const org = connection.orgSlug
    const [repos, mappings, projects] = await Promise.all([
      getAllPages<SentryRepo>(base, `organizations/${org}/repos/`, token),
      getAllPages<CodeMapping>(base, `organizations/${org}/code-mappings/`, token),
      getAllPages<SentryProject>(base, `organizations/${org}/projects/`, token)
    ])
    if (repos.kind !== 'ok' || mappings.kind !== 'ok' || projects.kind !== 'ok') return null
    projectNames.set(connection.id, projects.body.map(({ id, slug }) => ({ id, slug })))

    const projectsByRepo = new Map<string, string[]>()
    const add = (repoId: string, projectId: string) => {
      const list = projectsByRepo.get(repoId) ?? []
      if (!list.includes(projectId)) projectsByRepo.set(repoId, [...list, projectId])
    }
    for (const mapping of mappings.body) add(String(mapping.repoId), String(mapping.projectId))
    const perProject = await Promise.all(
      projects.body.map((project) => getAllPages<ProjectRepo>(base, `projects/${org}/${project.slug}/repo/`, token))
    )
    for (const result of perProject) {
      if (result.kind !== 'ok') continue
      for (const link of result.body) add(String(link.repositoryId), String(link.projectId))
    }
    return { repos: repos.body.map((repo) => ({ ...repo, id: String(repo.id) })), projectsByRepo, projects: projects.body }
  }

  /** The Connection's candidate for a repo with these remotes, or null when none matches (§5.1). */
  function candidateFor(connectionId: string, index: SentryIndex, remotes: Remote[]): Candidate | null {
    const matched = remotes
      .map((remote) => {
        const repo = index.repos.find((r) => matchesSentryRepo(remote.url, r) && index.projectsByRepo.has(r.id))
        return repo ? { remote, projectIds: index.projectsByRepo.get(repo.id)! } : null
      })
      .filter((match) => match !== null)
    // `origin` wins, then the order in .git/config.
    const winner = matched.find((m) => m.remote.name === 'origin') ?? matched[0]
    return winner ? { connectionId, projectIds: winner.projectIds, remote: winner.remote.name } : null
  }

  /** Every Connection's candidate for one repo, from indexes fetched once per scan. */
  async function detect(project: OrcaProject, indexes: Map<string, SentryIndex>): Promise<Candidate[]> {
    const remotes = await readRemotes(project.path)
    return [...indexes]
      .map(([connectionId, index]) => candidateFor(connectionId, index, remotes))
      .filter((candidate) => candidate !== null)
  }

  async function indexes(): Promise<{ indexes: Map<string, SentryIndex>; complete: boolean }> {
    const usable = (await loadConnections()).filter((c) => c.status !== 'Rejected')
    const results = await Promise.all(usable.map(async (c) => [c.id, await indexOf(c)] as const))
    const found = new Map<string, SentryIndex>()
    for (const [id, index] of results) if (index) found.set(id, index)
    return { indexes: found, complete: found.size === usable.length }
  }

  let scanning: Promise<void> = Promise.resolve()

  /** "Detect again" results on mapped repos, in worker memory only (§5.1). `confirm` is a single
   *  match that would unlink Linked issues: it waits for the §5.3 confirmation. */
  const detected = new Map<
    string,
    { kind: 'several'; candidates: Candidate[] } | { kind: 'none' } | { kind: 'confirm'; candidate: Candidate; message: string }
  >()

  /** Changes one repo's record; a change ends any "Detect again" result shown under it. A new
   *  Repo mapping keeps the repo's On-merge action; without one the action goes (§5.3). */
  function change(projectId: string, next: (record: RepoRecord) => RepoRecord): Promise<void> {
    detected.delete(projectId)
    return write((records) => {
      const before = records[projectId] ?? {}
      const after = next(before)
      records[projectId] = after.mapping && before.onMerge ? { ...after, onMerge: before.onMerge } : after
    })
  }

  /** The candidates whose Connection still exists, so a scan never maps to a removed one. */
  async function stillConnected(candidates: Candidate[]): Promise<Candidate[]> {
    const ids = new Set((await loadConnections()).map((c) => c.id))
    return candidates.filter((c) => ids.has(c.connectionId))
  }

  const mappedAuto = (candidate: Candidate): RepoRecord => ({
    mapping: { connectionId: candidate.connectionId, projectIds: candidate.projectIds, origin: 'auto' },
    mappedRemote: candidate.remote
  })

  /** Automatic mapping for every unmapped local repo (§5.1 "When it runs"). While a Connection
   *  can't be read, a single match isn't saved: the missing one might have matched too. */
  async function scanUnmapped(): Promise<void> {
    const listed = await orcaRepos()
    if (!listed) return
    const isUnmapped = (record: RepoRecord | undefined) => !record?.mapping && !record?.notUsingSentry
    const before = await load()
    const unmapped = listed.repos.filter((repo) => isLocal(repo) && isUnmapped(before[repo.id]))
    if (unmapped.length === 0) return
    const { indexes: found, complete } = await indexes()
    const results = await Promise.all(unmapped.map(async (repo) => [repo.id, await detect(repo, found)] as const))
    const connected = new Map(await Promise.all(results.map(async ([id, c]) => [id, await stillConnected(c)] as const)))
    // Applied last, to each repo that is still unmapped: an edit made meanwhile wins.
    await write((records) => {
      for (const [projectId, candidates] of connected) {
        const record = records[projectId] ?? {}
        if (!isUnmapped(record)) continue
        if (candidates.length === 1 && complete) {
          records[projectId] = mappedAuto(candidates[0]!)
        } else if (candidates.length > 1) {
          records[projectId] = { ...record, suggested: candidates }
        } else if (complete && record.suggested) {
          const { suggested: _gone, ...rest } = record
          records[projectId] = rest
        }
      }
    })
  }

  return {
    load,

    /** Runs automatic mapping for unmapped repos, one scan at a time. */
    scan(): Promise<void> {
      scanning = scanning.then(scanUnmapped, scanUnmapped)
      return scanning
    },

    /** Confirms one candidate of a Suggested repo: Mapped (auto) with its remote (§5.1). */
    async confirm(projectId: string, connectionId: string): Promise<Result> {
      const candidate = (await load())[projectId]?.suggested?.find((c) => c.connectionId === connectionId)
      if (!candidate) return refuse('This suggestion is gone')
      await change(projectId, () => mappedAuto(candidate))
      return { ok: true }
    },

    /** Picks a "Detect again" candidate: Mapped (auto) with its remote, not a user edit (§5.1). */
    async pick(projectId: string, connectionId: string): Promise<Result> {
      const result = detected.get(projectId)
      const candidate =
        result?.kind === 'several'
          ? result.candidates.find((c) => c.connectionId === connectionId)
          : result?.kind === 'confirm' && result.candidate.connectionId === connectionId
            ? result.candidate
            : undefined
      if (!candidate) return refuse('Run Detect again first')
      await change(projectId, () => mappedAuto(candidate))
      return { ok: true }
    },

    /** Maps a repo by hand, or edits its projects or Connection: a user edit, saved as Mapped
     *  (manual), keeping the mapped remote (§5.2, §5.3). */
    async map(projectId: string, connectionId: string, projectIds: string[]): Promise<Result> {
      if (projectIds.length === 0) return refuse('Pick at least one project')
      if (!(await loadConnections()).some((c) => c.id === connectionId)) return refuse(REMOVED)
      await change(projectId, ({ mappedRemote }) => ({
        mapping: { connectionId, projectIds: [...new Set(projectIds)], origin: 'manual' },
        ...(mappedRemote ? { mappedRemote } : {})
      }))
      return { ok: true }
    },

    /** The projects a Connection's token can see, to tick for a manual mapping (§5.2). */
    async projects(connectionId: string): Promise<{ ok: true; projects: SentryProject[] } | Refusal> {
      const connection = (await loadConnections()).find((c) => c.id === connectionId)
      if (!connection) return refuse(REMOVED)
      const token = await orca.secrets.get(tokenKey(connectionId))
      const result = token
        ? await getAllPages<SentryProject>(connection.apiBaseUrl, `organizations/${connection.orgSlug}/projects/`, token)
        : null
      if (result?.kind !== 'ok') return refuse(`Couldn't list ${connection.name}'s projects`)
      const projects = result.body.map(({ id, slug }) => ({ id: String(id), slug }))
      projectNames.set(connectionId, projects)
      return { ok: true, projects }
    },

    /** "Detect again" for one repo (§5.1). A mapped repo is only replaced by a single match; an
     *  unmapped one gets what automatic mapping gives it. */
    async detectAgain(projectId: string): Promise<Result> {
      const repo = (await orcaRepos())?.repos.find((r) => r.id === projectId)
      if (!repo) return refuse('This repo is no longer in Orca')
      if (!isLocal(repo)) return refuse("Can't read git on a remote host")
      if ((await load())[projectId]?.notUsingSentry) return refuse('This repo is marked Not using Sentry')
      const { indexes: found } = await indexes()
      const candidates = await stillConnected(await detect(repo, found))
      const record = (await load())[projectId] ?? {}
      if (record.notUsingSentry) return refuse('This repo is marked Not using Sentry')
      if (candidates.length === 1) {
        // Linked issues outside the new Repo mapping go through the confirmation first (§5.1, §5.3).
        const { message } = record.mapping ? await unlinking(projectId, candidates[0]!) : { message: null }
        if (message) detected.set(projectId, { kind: 'confirm', candidate: candidates[0]!, message })
        else await change(projectId, () => mappedAuto(candidates[0]!))
      } else if (record.mapping) {
        detected.set(projectId, candidates.length > 1 ? { kind: 'several', candidates } : { kind: 'none' })
      } else if (candidates.length > 1) {
        await change(projectId, ({ mappedRemote: _none, ...rest }) => ({ ...rest, suggested: candidates }))
      } else {
        await change(projectId, ({ suggested: _gone, ...rest }) => rest)
        detected.set(projectId, { kind: 'none' })
      }
      return { ok: true }
    },

    /** Marks a repo Not using Sentry: its Repo mapping goes, and it is never scanned (§5.3). */
    async markNotUsingSentry(projectId: string): Promise<Result> {
      await change(projectId, () => ({ notUsingSentry: true }))
      return { ok: true }
    },

    /** Sets a mapped repo's On-merge action (§9.1); the default isn't stored. */
    async setOnMerge(projectId: string, action: OnMergeAction): Promise<Result> {
      let mapped = false
      await write((records) => {
        const record = records[projectId]
        if (!record?.mapping) return
        mapped = true
        const { onMerge: _old, ...rest } = record
        records[projectId] = action === 'next-release' ? rest : { ...rest, onMerge: action }
      })
      return mapped ? { ok: true } : { ok: false, message: "This repo isn't mapped to Sentry" }
    },

    /** Back to Not mapped; automatic mapping runs for it again (§5.3). */
    async unmarkNotUsingSentry(projectId: string): Promise<Result> {
      await change(projectId, () => ({}))
      return { ok: true }
    },

    /** Drops a "Detect again" result: Cancel on its confirmation keeps the old mapping (§5.1). */
    dismissDetected(projectId: string): void {
      detected.delete(projectId)
    },

    /** A Sentry project's slug, when a listing named it; else its id. */
    slugOf(connectionId: string, projectId: string): string {
      return projectNames.get(connectionId)?.find((p) => p.id === projectId)?.slug ?? projectId
    },

    /** The repo's Repo mapping, if it has one. */
    async mappingOf(projectId: string): Promise<RepoRecord['mapping'] | undefined> {
      return (await load())[projectId]?.mapping
    },

    /** How many Repo mappings belong to a Connection (§4.4). */
    async countFor(connectionId: string): Promise<number> {
      return Object.values(await load()).filter((r) => r.mapping?.connectionId === connectionId).length
    },

    /** Deletes a removed Connection's Repo mappings; their repos are Not mapped again (§4.4). */
    removeConnection(connectionId: string): Promise<void> {
      return write((records) => {
        for (const [projectId, record] of Object.entries(records)) {
          if (record.mapping?.connectionId === connectionId) delete records[projectId]
          else if (record.suggested?.some((c) => c.connectionId === connectionId)) {
            const left = record.suggested.filter((c) => c.connectionId !== connectionId)
            // One candidate left isn't a suggestion (§5.1): Not mapped, and the next scan decides.
            records[projectId] = left.length > 1 ? { ...record, suggested: left } : {}
          }
        }
        for (const [projectId, result] of detected) {
          if (result.kind === 'several' && result.candidates.some((c) => c.connectionId === connectionId)) {
            detected.delete(projectId)
          }
        }
      })
    },

    /** Deletes the records of repos gone from `project.list` (§5.4), and gives the repos still
     *  there. Nothing goes, and null comes back, when the list fails, is empty, or is cut short. */
    async forgetRemovedRepos(): Promise<Set<string> | null> {
      const listed = await orcaRepos()
      if (!listed || listed.repos.length === 0 || !listed.complete) return null
      const present = new Set(listed.repos.map((r) => r.id))
      await write((records) => {
        for (const id of Object.keys(records)) if (!present.has(id)) delete records[id]
      })
      return present
    },

    /** Settings → Repos (§5.3): every Orca repo with its status. */
    async list(): Promise<RepoRow[]> {
      const listed = await orcaRepos()
      if (!listed) return []
      const records = await load()
      const connections = await loadConnections()
      const nameOf = (id: string) => connections.find((c) => c.id === id)?.name ?? ''
      const projectsOf = (connectionId: string, ids: string[]) => {
        const known = projectNames.get(connectionId) ?? []
        return ids.map((id) => ({ id, slug: known.find((p) => p.id === id)?.slug ?? id }))
      }
      const candidateView = (c: Candidate) => ({
        connection: { id: c.connectionId, name: nameOf(c.connectionId) },
        projects: projectsOf(c.connectionId, c.projectIds)
      })
      return listed.repos.map((repo): RepoRow => {
        const record = records[repo.id] ?? {}
        const result = detected.get(repo.id)
        const common = {
          projectId: repo.id,
          name: repo.name,
          remoteHost: !isLocal(repo),
          ...(result
            ? {
                detected:
                  result.kind === 'none'
                    ? { kind: 'none' as const }
                    : result.kind === 'confirm'
                      ? { kind: 'confirm' as const, candidate: candidateView(result.candidate), message: result.message }
                      : {
                          kind: 'several' as const,
                          candidates: result.candidates.map(candidateView)
                        }
              }
            : {}),
          lines: linesOf(repo, record)
        }
        if (record.mapping) {
          const { connectionId, projectIds, origin } = record.mapping
          return {
            ...common,
            status: origin === 'auto' ? 'Mapped (auto)' : 'Mapped (manual)',
            connection: { id: connectionId, name: nameOf(connectionId) },
            projects: projectsOf(connectionId, projectIds),
            onMerge: onMergeOf(record)
          }
        }
        if (record.notUsingSentry) return { ...common, status: 'Not using Sentry' }
        if (record.suggested) {
          return {
            ...common,
            status: 'Suggested',
            candidates: record.suggested.map(candidateView)
          }
        }
        return { ...common, status: 'Not mapped' }
      })
    }
  }
}

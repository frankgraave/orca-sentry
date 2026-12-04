// Repo mapping (spec §5): which Sentry projects belong to each Orca repo, under one Connection.
// Repo states and Repo mappings live together under one `storage` key (§2.1 key layout).
import type { RepoRow } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { tokenKey, type Connection } from './connections'
import { readRemotes, type Remote } from './git-config'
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
}

type OrcaProject = { id: string; name: string; kind: 'git' | 'folder'; hostId: string; path: string }
type SentryRepo = { id: string; name: string; url?: string | null }
type CodeMapping = { projectId: string; repoId: string }
type ProjectRepo = { projectId: string; repositoryId: string }
type SentryProject = { id: string; slug: string }

/** One Connection's view of Sentry for matching: its repos, and the projects of each repo. */
type SentryIndex = { repos: SentryRepo[]; projectsByRepo: Map<string, string[]>; projects: SentryProject[] }

const isLocal = (project: OrcaProject) => project.hostId === 'local'

export function createRepoMapping(orca: OrcaWorkerApi, loadConnections: () => Promise<Connection[]>) {
  const load = async (): Promise<Record<string, RepoRecord>> =>
    ((await orca.storage.get(STORAGE_KEY)) as Record<string, RepoRecord> | null) ?? {}
  const save = (records: Record<string, RepoRecord>) => orca.storage.set(STORAGE_KEY, records)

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

  /** Automatic mapping for every unmapped local repo (§5.1 "When it runs"). While a Connection
   *  can't be read, a single match isn't saved: the missing one might have matched too. */
  async function scanUnmapped(): Promise<void> {
    const listed = await orcaRepos()
    if (!listed) return
    const records = await load()
    const unmapped = listed.repos.filter(
      (repo) => isLocal(repo) && !records[repo.id]?.mapping && !records[repo.id]?.notUsingSentry
    )
    if (unmapped.length === 0) return
    const { indexes: found, complete } = await indexes()
    for (const repo of unmapped) {
      const candidates = await detect(repo, found)
      const record = records[repo.id] ?? {}
      if (candidates.length === 1 && complete) {
        const [only] = candidates as [Candidate]
        records[repo.id] = {
          mapping: { connectionId: only.connectionId, projectIds: only.projectIds, origin: 'auto' },
          mappedRemote: only.remote
        }
      } else if (candidates.length > 1) {
        records[repo.id] = { ...record, suggested: candidates }
      } else if (complete && record.suggested) {
        const { suggested: _gone, ...rest } = record
        records[repo.id] = rest
      }
    }
    await save(records)
  }

  return {
    load,

    /** Runs automatic mapping for unmapped repos, one scan at a time. */
    scan(): Promise<void> {
      scanning = scanning.then(scanUnmapped, scanUnmapped)
      return scanning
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
      return listed.repos.map((repo): RepoRow => {
        const record = records[repo.id] ?? {}
        const base = { projectId: repo.id, name: repo.name, remoteHost: !isLocal(repo) }
        if (record.mapping) {
          const { connectionId, projectIds, origin } = record.mapping
          return {
            ...base,
            status: origin === 'auto' ? 'Mapped (auto)' : 'Mapped (manual)',
            connection: { id: connectionId, name: nameOf(connectionId) },
            projects: projectsOf(connectionId, projectIds)
          }
        }
        if (record.notUsingSentry) return { ...base, status: 'Not using Sentry' }
        if (record.suggested) {
          return {
            ...base,
            status: 'Suggested',
            candidates: record.suggested.map((c) => ({
              connection: { id: c.connectionId, name: nameOf(c.connectionId) },
              projects: projectsOf(c.connectionId, c.projectIds)
            }))
          }
        }
        return { ...base, status: 'Not mapped' }
      })
    }
  }
}

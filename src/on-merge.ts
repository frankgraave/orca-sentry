// Resolve on merge (spec §9): the merge check per repo and worktree, the On-merge runs it starts,
// their retries and Undo. Every run is saved before its first Sentry call and after each one, so a
// restart picks up exactly where it stopped (§9.7).
import type { OnMergeBanner } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import type { Connection } from './connections'
import * as git from './git'
import type { IssueDetail } from './issue'
import type { createLinks, WorktreeRecord } from './links'
import { bannerOf, mergeComment, owes, resolvedBy, showsBanner, signalOf, type OnMergeRun, type RunIssue } from './on-merge-run'
import { onMergeOf, type RepoRecord } from './repo-mapping'
import type { SentryResponse } from './sentry-api'
import type { createSentryClient } from './sentry-client'

/** Failed fetches in a row before Settings → Repos says so (§9.2 step 2). */
const FETCH_FAILURES_SHOWN = 3
const NO_RELEASE_DATA = 'No release data'

type Client = ReturnType<typeof createSentryClient>
type Links = ReturnType<typeof createLinks>
/** Worktrees and repos on SSH or runtime hosts get no merge check (§9.9). */
const isLocal = (on: { hostId?: string | null }) => (on.hostId ?? 'local') === 'local'
type Project = { id: string; name: string; kind?: string; hostId?: string | null; path: string }
type Workspace = { id: string; name: string; hostId?: string | null; path: string; branch?: string | null }

/** What a Sentry answer means for a run (§9.4, §9.7): go on, a final reason, or wait for a retry. */
type Verdict = { kind: 'ok' } | { kind: 'final'; reason: string } | { kind: 'wait' }

/** Sentry's own words in a 400's body. */
function detailOf(body: unknown): string {
  if (body && typeof body === 'object' && 'detail' in body) return String((body as { detail: unknown }).detail)
  return typeof body === 'string' && body ? body : JSON.stringify(body ?? 'bad request')
}

/** §9.4: a 400, a 403 not on the org endpoint and a 404 are final; 401, 429, 5xx and no answer wait. */
function verdictOf(result: SentryResponse<unknown> | { kind: 'waiting' }): Verdict {
  if (result.kind === 'ok') return { kind: 'ok' }
  if (result.kind !== 'status') return { kind: 'wait' }
  if (result.status === 400) return { kind: 'final', reason: `Sentry refused: ${detailOf(result.body)}` }
  // A run never calls the org endpoint, so its 403s are all about the project.
  if (result.status === 403) return { kind: 'final', reason: 'Sentry refused: no access to this project' }
  if (result.status === 404) return { kind: 'final', reason: 'Not found in Sentry' }
  return { kind: 'wait' }
}

/** The worktree's merge-check facts for this round: where its commit comes from. */
type InScope = { id: string; record: WorktreeRecord & { metadata: NonNullable<WorktreeRecord['metadata']> }; worktree: Workspace | null }

export function createOnMerge({
  orca,
  client,
  links,
  loadConnections,
  loadRepos,
  onChanged
}: {
  orca: OrcaWorkerApi
  client: Client
  links: Links
  loadConnections: () => Promise<Connection[]>
  loadRepos: () => Promise<Record<string, RepoRecord>>
  /** A run was found, moved on, was undone or dismissed: the status bar and the panel follow. */
  onChanged: () => Promise<void>
}) {
  /** Failed fetches in a row per repo, with the last error (§9.2 step 2). */
  const fetchFailures = new Map<string, { remote: string; count: number; error: string }>()
  /** Why a repo's worktrees aren't checked (§5.3), per repo. */
  const unchecked = new Map<string, string>()
  /** Whether the person can see the panel (§6.7 seen flag). */
  let panelOpen = false
  /** One run's Sentry calls at a time, per worktree. */
  const busy = new Map<string, Promise<unknown>>()
  function exclusive<T>(worktreeId: string, job: () => Promise<T>): Promise<T> {
    const next = (busy.get(worktreeId) ?? Promise.resolve()).then(job, job)
    busy.set(worktreeId, next.catch(() => undefined))
    return next
  }

  async function projects(): Promise<Project[] | null> {
    try {
      return (await orca.host.call('project.list', {})).projects as Project[]
    } catch {
      return null
    }
  }
  async function workspaces(): Promise<Workspace[] | null> {
    try {
      const listed = await orca.host.call('workspace.list', {})
      return listed.truncated ? null : (listed.workspaces as Workspace[])
    } catch {
      return null
    }
  }

  /** Checks one repo's worktrees in scope (§9.2): the fetch, the target ref, then each worktree. */
  async function checkRepo(repo: Project, record: RepoRecord, worktrees: InScope[]): Promise<void> {
    const remote = await git.checkedRemote(repo.path, record.mappedRemote)
    if (!remote) {
      unchecked.set(repo.id, "Worktrees aren't checked for merges: no usable git remote")
      return
    }
    const fetched = await git.fetchRemote(repo.path, remote)
    if (fetched.ok) fetchFailures.delete(repo.id)
    else {
      const before = fetchFailures.get(repo.id)
      fetchFailures.set(repo.id, { remote, count: (before?.remote === remote ? before.count : 0) + 1, error: fetched.error })
    }
    const target = await git.targetRef(repo.path, remote)
    if (!target) {
      unchecked.set(repo.id, `Worktrees aren't checked for merges: no ${remote}/HEAD, ${remote}/main or ${remote}/master`)
      return
    }
    unchecked.delete(repo.id)
    for (const scoped of worktrees) await checkWorktree(repo, record, scoped, target.sha)
  }

  /** The merge check of one worktree (§9.2 step 4); a merge starts its run. */
  async function checkWorktree(repo: Project, repoRecord: RepoRecord, { id, record, worktree }: InScope, target: string): Promise<void> {
    const { metadata } = record
    let commit: string | null
    if (worktree) {
      commit = await git.headSha(worktree.path)
      // Each check saves the last-seen head SHA (§8.1).
      if (commit && commit !== metadata.headSha) await saveMetadata(id, { headSha: commit })
    } else {
      commit = await git.removedWorktreeCommit(repo.path, metadata.branch, metadata.headSha)
    }
    if (!commit) return
    let base = metadata.baseAtLink
    if (!base) {
      // A missing base at link is filled at the first check with a target ref (§8.1).
      base = await git.mergeBase(repo.path, commit, target)
      if (!base) return
      await saveMetadata(id, { baseAtLink: base })
    }
    if (!(await git.isMerged(repo.path, commit, base, target))) return
    await startRun(id, record, repo, repoRecord, worktree, commit)
  }

  async function saveMetadata(id: string, change: Partial<NonNullable<WorktreeRecord['metadata']>>): Promise<void> {
    await links.update(id, (record) => record?.metadata && { ...record, metadata: { ...record.metadata, ...change } })
  }

  /** Saves the run of a merge just found (§9.7), then carries it out. One run per worktree, ever. */
  async function startRun(id: string, record: WorktreeRecord, repo: Project, repoRecord: RepoRecord, worktree: Workspace | null, sha: string): Promise<void> {
    const action = onMergeOf(repoRecord)
    // A run never spans Connections: it takes its repo's.
    const connectionId = repoRecord.mapping?.connectionId ?? record.links[0]!.connectionId
    const issues: RunIssue[] =
      action === 'off'
        ? []
        : record.links
            .filter((l) => l.connectionId === connectionId)
            .map((l) => ({ issueId: l.issueId, shortId: l.shortId, projectId: l.projectId, outcome: null, comment: null }))
    const run: OnMergeRun = {
      state: action === 'off' || issues.length === 0 ? 'done' : 'pending',
      sha,
      branch: record.metadata?.branch ?? worktree?.branch ?? null,
      action,
      connectionId,
      projectId: repo.id,
      // A worktree already gone has no display name left: its branch stands in (#75).
      worktreeName: worktree?.name ?? record.metadata?.branch ?? id,
      repoName: repo.name,
      foundAt: Date.now(),
      issues,
      undo: null,
      dismissed: false,
      seen: panelOpen
    }
    let started = false
    await links.update(id, (current) => {
      // Another check may have found it meanwhile.
      if (!current || current.run) return current
      started = true
      return { ...current, run }
    })
    if (!started) return
    if (owes(run)) await work(id, { panel: false })
    else await links.settle(id)
    await onChanged()
  }

  /** Whether a project has a release (§9.4); null when Sentry won't say, so its Sentry issues go
   *  straight to the `inNextRelease` PUT; `wait` when the run must wait. */
  async function hasRelease(connection: Connection, projectId: string): Promise<boolean | null | 'wait'> {
    const path = `organizations/${connection.orgSlug}/releases/`
    const result = await client.get<unknown[]>(connection, path, [['project', projectId], ['per_page', '1']], { background: true })
    if (result.kind === 'ok') return Array.isArray(result.body) && result.body.length > 0
    if (result.kind === 'status' && [400, 403, 404].includes(result.status)) return null
    return 'wait'
  }

  const issuePath = (connection: Connection, issueId: string) => `organizations/${connection.orgSlug}/issues/${encodeURIComponent(issueId)}/`

  /** Carries out what a pending run still owes (§9.4, §9.7); false when it has to wait. */
  async function carryOut(run: OnMergeRun, connection: Connection, save: () => Promise<void>): Promise<boolean> {
    const releases = new Map<string, boolean | null>()
    for (const issue of run.issues) {
      if (issue.outcome === null) {
        // The status re-check, right before acting (§9.3).
        const checked = await client.get<IssueDetail>(connection, issuePath(connection, issue.issueId), [], { background: true })
        const recheck = verdictOf(checked)
        if (recheck.kind === 'wait') return false
        if (recheck.kind === 'final' || checked.kind !== 'ok') {
          Object.assign(issue, { outcome: 'skipped', reason: recheck.kind === 'final' ? recheck.reason : '' })
          await save()
          continue
        }
        const detail = checked.body
        const survivor = String(detail.id)
        if (survivor !== issue.issueId) {
          // Sentry merged it (§6.2): the run acts on the surviving Sentry issue, once.
          if (run.issues.some((other) => other !== issue && other.issueId === survivor)) {
            Object.assign(issue, { outcome: 'skipped', reason: `merged into ${detail.shortId}, already in this run` })
            await save()
            continue
          }
          Object.assign(issue, { mergedFrom: issue.mergedFrom ?? issue.shortId, issueId: survivor, shortId: detail.shortId })
        }
        if (detail.status !== 'unresolved') {
          Object.assign(issue, { outcome: 'skipped', reason: detail.status === 'ignored' ? 'archived' : `already ${detail.status}` })
          await save()
          continue
        }
        let outcome: 'next-release' | 'resolved' | 'no-release' = run.action === 'resolve' ? 'resolved' : 'next-release'
        if (outcome === 'next-release') {
          if (!releases.has(issue.projectId)) {
            const found = await hasRelease(connection, issue.projectId)
            if (found === 'wait') return false
            releases.set(issue.projectId, found)
          }
          if (releases.get(issue.projectId) === false) outcome = 'no-release'
        }
        const path = issuePath(connection, issue.issueId)
        const body = outcome === 'next-release' ? { status: 'resolved', statusDetails: { inNextRelease: true } } : { status: 'resolved' }
        let put = await client.write(connection, path, { method: 'PUT', body })
        if (outcome === 'next-release' && put.kind === 'status' && put.status === 400 && JSON.stringify(put.body ?? '').includes(NO_RELEASE_DATA)) {
          // The safety net (§9.4): a project without releases gets a plain resolve.
          outcome = 'no-release'
          put = await client.write(connection, path, { method: 'PUT', body: { status: 'resolved' } })
        }
        const written = verdictOf(put)
        if (written.kind === 'wait') return false
        Object.assign(issue, written.kind === 'final' ? { outcome: 'skipped', reason: written.reason } : { outcome })
        await save()
      }
      if (resolvedBy(issue) && issue.comment === null) {
        const posted = verdictOf(await postComment(connection, issue.issueId, mergeComment(run, issue)))
        if (posted.kind === 'wait') return false
        issue.comment = posted.kind === 'ok' ? 'posted' : { failed: posted.reason }
        await save()
      }
    }
    return true
  }

  const postComment = (connection: Connection, issueId: string, text: string) =>
    client.write(connection, `${issuePath(connection, issueId)}comments/`, { method: 'POST', body: { text } })

  /** Carries out what an Undo still owes (§9.5); false when it has to wait. */
  async function undoCalls(run: OnMergeRun, connection: Connection, save: () => Promise<void>): Promise<boolean> {
    for (const issue of run.issues.filter(resolvedBy)) {
      if (!issue.undo) {
        const put = verdictOf(await client.write(connection, issuePath(connection, issue.issueId), { method: 'PUT', body: { status: 'unresolved' } }))
        if (put.kind === 'wait') return false
        issue.undo = put.kind === 'ok' ? 'set-back' : { failed: `couldn't undo: ${put.reason}` }
        await save()
      }
      if (issue.undo === 'set-back' && !issue.undoComment) {
        // Comments come in pairs: only a posted merge comment gets "Undone in Orca".
        if (issue.comment !== 'posted') issue.undoComment = 'not-needed'
        else {
          const posted = verdictOf(await postComment(connection, issue.issueId, 'Undone in Orca'))
          if (posted.kind === 'wait') return false
          issue.undoComment = posted.kind === 'ok' ? 'posted' : { failed: `"Undone in Orca" not added: ${posted.reason}` }
        }
        await save()
      }
    }
    return true
  }

  /** Moves a run on as far as Sentry lets it. Background work waits while the Connection is
   *  blocked (§6.5); an Undo pressed in the panel goes through. */
  function work(id: string, { panel }: { panel: boolean }): Promise<void> {
    return exclusive(id, async () => {
      const run = (await links.read(id))?.run
      if (!run || !owes(run)) return
      const connection = (await loadConnections()).find((c) => c.id === run.connectionId)
      if (!connection || (!panel && client.blocked(connection))) return
      const save = () => links.setRun(id, run)
      if (run.undo === 'pending') {
        if (!(await undoCalls(run, connection, save))) return
        run.undo = 'done'
      } else {
        if (!(await carryOut(run, connection, save))) return
        run.state = 'done'
        // Its result reaches the status bar unless the panel is open (§6.7 seen flag).
        run.seen = panelOpen
      }
      await save()
      await links.settle(id)
      await onChanged()
    })
  }

  /** Every stored run, by worktree id. */
  async function runs(): Promise<[string, OnMergeRun][]> {
    return [...(await links.all())].flatMap(([id, record]) => (record.run ? [[id, record.run] as [string, OnMergeRun]] : []))
  }

  /** Changes a run, if the worktree still has one. */
  async function changeRun(id: string, change: (run: OnMergeRun) => OnMergeRun): Promise<void> {
    await links.update(id, (record) => record?.run && { ...record, run: change(record.run) })
  }

  return {
    /** The merge check (§9.6) of every local worktree in scope (§9.3), or of one worktree just
     *  removed (`only`, with its saved repo path and branch). */
    async check(only?: string): Promise<void> {
      const listed = await projects()
      if (!listed) return
      const present = only ? null : await workspaces()
      if (!only && !present) return
      const repos = await loadRepos()
      const byRepo = new Map<string, InScope[]>()
      for (const [id, record] of await links.all()) {
        if (only ? id !== only : record.removed) continue
        const { metadata } = record
        if (record.run || record.links.length === 0 || !metadata) continue
        const worktree = present?.find((w) => w.id === id) ?? null
        if (!only && (!worktree || !isLocal(worktree))) continue
        byRepo.set(metadata.repoId, [...(byRepo.get(metadata.repoId) ?? []), { id, record: { ...record, metadata }, worktree }])
      }
      for (const repo of listed) {
        const record = repos[repo.id]
        if (!isLocal(repo) || !record?.mapping) continue
        const worktrees = byRepo.get(repo.id)
        if (worktrees) await checkRepo(repo, record, worktrees)
      }
    },

    /** Moves on every run that still owes Sentry writes (§9.7), e.g. after a backoff ends. */
    async retry(): Promise<void> {
      for (const [id, run] of await runs()) if (owes(run)) await work(id, { panel: false })
    },

    /** Undo on a banner (§9.5): cancels a pending run, then sets back what it resolved. */
    async undo(id: string): Promise<{ ok: true } | { ok: false; message: string }> {
      let refused: string | null = null
      await exclusive(id, () =>
        changeRun(id, (run) => {
          const offered = run.state === 'pending' || (run.undo === null && !run.connectionRemoved && run.issues.some(resolvedBy))
          if (!offered) {
            refused = 'There is nothing to undo'
            return run
          }
          const issues = run.issues.map((issue): RunIssue => {
            if (issue.outcome === null) return { ...issue, outcome: 'cancelled' }
            // A merge comment still owed is dropped (§9.5).
            return resolvedBy(issue) && issue.comment === null ? { ...issue, comment: 'cancelled' } : issue
          })
          return { ...run, state: 'done', issues, undo: 'pending' }
        })
      )
      if (refused) return { ok: false, message: refused }
      await onChanged()
      await work(id, { panel: true })
      return { ok: true }
    },

    /** Dismiss on a banner (§9.5); never while the run owes Sentry writes. A dismissed run of a
     *  gone worktree is deleted (§9.8). */
    async dismiss(id: string): Promise<{ ok: true } | { ok: false; message: string }> {
      const run = (await links.read(id))?.run
      if (!run || owes(run)) return { ok: false, message: "This On-merge run can't be dismissed while it's pending" }
      await exclusive(id, () =>
        links.update(id, (record) => {
          if (!record?.run) return record
          return record.removed ? undefined : { ...record, run: { ...record.run, dismissed: true } }
        })
      )
      await onChanged()
      return { ok: true }
    },

    /** Every undismissed banner, newest first (§7.3). */
    async banners(): Promise<OnMergeBanner[]> {
      const repos = await loadRepos()
      return (await runs())
        .filter(([, run]) => showsBanner(run))
        .sort(([, a], [, b]) => b.foundAt - a.foundAt)
        .map(([id, run]) => bannerOf(id, run, Boolean(repos[run.projectId]?.mapping)))
    },

    /** Signal 3 (§6.7). */
    async signal() {
      return signalOf((await runs()).map(([, run]) => run))
    },

    /** The panel shows or hides; showing it marks every run seen (§6.7). */
    async setPanelOpen(open: boolean): Promise<void> {
      panelOpen = open
      if (!open) return
      const unseen = (await runs()).filter(([, run]) => !run.seen)
      // Under the run's lock, so a run being carried out can't save over the flag.
      for (const [id] of unseen) await exclusive(id, () => changeRun(id, (run) => ({ ...run, seen: true })))
      if (unseen.length > 0) await onChanged()
    },

    /** The lines Settings → Repos shows under a repo's row (§5.3). */
    repoLines(projectId: string): string[] {
      const failed = fetchFailures.get(projectId)
      const lines = unchecked.has(projectId) ? [unchecked.get(projectId)!] : []
      if (failed && failed.count >= FETCH_FAILURES_SHOWN) lines.push(`Can't fetch ${failed.remote}: ${failed.error}. Merges may be detected late`)
      return lines
    },

    /** The Connection's runs that still owe Sentry writes, for the removal confirmation (§4.4). */
    async unfinishedFor(connectionId: string): Promise<number> {
      return (await runs()).filter(([, run]) => run.connectionId === connectionId && owes(run)).length
    },

    /** Connection removal (§4.4): its unfinished runs are deleted; its done runs stay, with a
     *  Dismiss-only banner. */
    async dropConnection(connectionId: string): Promise<void> {
      for (const [id, run] of await runs()) {
        if (run.connectionId !== connectionId) continue
        await exclusive(id, () => links.connectionRemoved(id))
      }
    }
  }
}

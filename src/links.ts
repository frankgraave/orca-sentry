// Linked issues and Worktree metadata (spec §2.1, §8.1): stored per worktree under one key, as
// `worktree:<id>`, with every write a load-change-save under one queue.
import type { OrcaWorkerApi } from 'orca/worker'
import { owes, showsBanner, type OnMergeRun } from './on-merge-run'

const PREFIX = 'worktree:'

/** A Sentry issue linked to a worktree (§2.1 Linked issue). */
export type Link = {
  connectionId: string
  issueId: string
  shortId: string
  projectId: string
  linkedAt: number
  acknowledgedAt: number | null
}

/** A worktree's git facts, kept for its whole life (§2.1 Worktree metadata). `repoId` is its Orca
 *  repo; the SHAs are there for local worktrees only, and `baseAtLink` is null while missing. */
export type WorktreeMetadata = {
  repoId: string
  path: string
  branch: string | null
  headSha?: string
  baseAtLink?: string | null
}

/** A worktree's record. Its On-merge run outlives its links (§9.8): `removed` once the worktree is
 *  gone, and `dropLater` when its links and Worktree metadata go once the run is done (§5.3, §5.4). */
export type WorktreeRecord = { links: Link[]; metadata?: WorktreeMetadata; run?: OnMergeRun; removed?: true; dropLater?: true }

/** What is left of a record once its links and Worktree metadata are to go (§8.1, §9.8): a run
 *  that still owes Sentry writes keeps everything until it is done; a done run is kept while the
 *  worktree exists, and after that only while its banner shows. */
function dropped(record: WorktreeRecord, worktreeGone: boolean): WorktreeRecord | undefined {
  const { run } = record
  if (!run) return undefined
  if (owes(run)) return { ...record, ...(worktreeGone ? { removed: true as const } : { dropLater: true as const }) }
  if (worktreeGone || record.removed) return showsBanner(run) ? { links: [], run, removed: true } : undefined
  return { links: [], run }
}

/** The part of a Repo mapping that decides which links it keeps. */
export type Mapping = { connectionId: string; projectIds: string[] }
const covers = (mapping: Mapping, link: Link) => link.connectionId === mapping.connectionId && mapping.projectIds.includes(link.projectId)

/** One Sentry issue under one Connection: what a link is about. */
export type IssueKey = Pick<Link, 'connectionId' | 'issueId'>

/** The key the worker's maps and the Inbox use for a Sentry issue under a Connection. */
export const keyOf = ({ connectionId, issueId }: IssueKey) => `${connectionId}:${issueId}`

export const sameIssue = (a: IssueKey, b: IssueKey) =>
  a.connectionId === b.connectionId && a.issueId === b.issueId

export function createLinks(orca: OrcaWorkerApi) {
  const keyOf = (worktreeId: string) => `${PREFIX}${worktreeId}`
  const read = async (worktreeId: string) =>
    ((await orca.storage.get(keyOf(worktreeId))) as WorktreeRecord | null) ?? undefined

  let writing: Promise<unknown> = Promise.resolve()
  /** Changes one worktree's record; `change` returning undefined deletes it. */
  function write<T>(worktreeId: string, change: (record: WorktreeRecord | undefined) => { record: WorktreeRecord | undefined; result: T }): Promise<T> {
    const run = async () => {
      const { record, result } = change(await read(worktreeId))
      if (record) await orca.storage.set(keyOf(worktreeId), record)
      else await orca.storage.delete(keyOf(worktreeId))
      return result
    }
    const next = writing.then(run, run)
    writing = next.catch(() => undefined)
    return next
  }

  /** Every stored worktree record, by worktree id. */
  async function all(): Promise<Map<string, WorktreeRecord>> {
    const ids = (await orca.storage.keys()).filter((key) => key.startsWith(PREFIX)).map((key) => key.slice(PREFIX.length))
    const records = await Promise.all(ids.map(async (id) => [id, await read(id)] as const))
    return new Map(records.filter((entry): entry is [string, WorktreeRecord] => entry[1] !== undefined))
  }

  return {
    read,
    all,

    /** Stores a link; `metadata` is made only at the worktree's first link (§8.1). Linking a
     *  Sentry issue that is already linked here changes nothing. */
    add(worktreeId: string, link: Link, metadata: () => Promise<WorktreeMetadata>): Promise<void> {
      return (async () => {
        const fresh = (await read(worktreeId))?.metadata ? undefined : await metadata()
        await write(worktreeId, (record) => {
          const links = record?.links ?? []
          if (links.some((l) => sameIssue(l, link))) return { record, result: undefined }
          return { record: { ...record, links: [...links, link], metadata: record?.metadata ?? fresh }, result: undefined }
        })
      })()
    },

    /** Deletes one link, never the Worktree metadata (§8.1); the deleted link, for Undo. */
    remove(worktreeId: string, issue: IssueKey): Promise<Link | undefined> {
      return write(worktreeId, (record) => {
        const gone = record?.links.find((l) => sameIssue(l, issue))
        if (!record || !gone) return { record, result: undefined }
        return { record: { ...record, links: record.links.filter((l) => l !== gone) }, result: gone }
      })
    },

    /** A merged Sentry issue (§6.2): every link to `from` now names the survivor. Where a worktree
     *  already links the survivor the two become one, with the earliest `linkedAt` and the latest
     *  `acknowledgedAt`. The project id stays: Sentry merges only within a project. */
    async rewrite(from: IssueKey, to: { issueId: string; shortId: string }): Promise<void> {
      for (const [worktreeId, stored] of await all()) {
        if (!stored.links.some((l) => sameIssue(l, from))) continue
        await write(worktreeId, (record) => {
          if (!record) return { record, result: undefined }
          const survivor = { connectionId: from.connectionId, issueId: to.issueId }
          const links: Link[] = []
          for (const link of record.links) {
            const moved = sameIssue(link, from) ? { ...link, ...to } : link
            const at = links.findIndex((l) => sameIssue(l, survivor))
            if (!sameIssue(moved, survivor) || at === -1) {
              links.push(moved)
              continue
            }
            const kept = links[at]!
            const acks = [kept.acknowledgedAt, moved.acknowledgedAt].filter((a): a is number => a !== null)
            links[at] = { ...kept, linkedAt: Math.min(kept.linkedAt, moved.linkedAt), acknowledgedAt: acks.length ? Math.max(...acks) : null }
          }
          return { record: { ...record, links }, result: undefined }
        })
      }
    },

    /** Every link of one Sentry issue, in any worktree, with that worktree's metadata. */
    async ofIssue(issueId: string): Promise<{ worktreeId: string; link: Link; metadata?: WorktreeMetadata }[]> {
      const found = []
      for (const [worktreeId, record] of await all()) {
        for (const link of record.links) if (link.issueId === issueId) found.push({ worktreeId, link, metadata: record.metadata })
      }
      return found
    },

    /** Opening the Issue screen acknowledges every link of the Sentry issue, in any worktree (§6.4). */
    async acknowledge(issue: IssueKey, at: number): Promise<void> {
      for (const [worktreeId, stored] of await all()) {
        if (!stored.links.some((l) => sameIssue(l, issue))) continue
        await write(worktreeId, (record) => ({
          record: record && { ...record, links: record.links.map((l) => (sameIssue(l, issue) ? { ...l, acknowledgedAt: at } : l)) },
          result: undefined
        }))
      }
    },

    /** Changes one worktree's record as a whole; undefined deletes it. */
    update(worktreeId: string, change: (record: WorktreeRecord | undefined) => WorktreeRecord | undefined): Promise<void> {
      return write(worktreeId, (record) => ({ record: change(record), result: undefined }))
    },

    /** Saves a worktree's On-merge run (§9.7), keeping the rest of its record. */
    setRun(worktreeId: string, run: OnMergeRun): Promise<void> {
      return write(worktreeId, (record) => ({ record: { ...(record ?? { links: [] }), run }, result: undefined }))
    },

    /** The worktree is gone (§8.1 `workspace.removed`): its Linked issues and Worktree metadata
     *  are deleted, after any On-merge run still owing Sentry writes is done (§9.8). */
    removeWorktree(worktreeId: string): Promise<void> {
      return write(worktreeId, (record) => ({ record: record && dropped(record, true), result: undefined }))
    },

    /** A run stopped owing Sentry writes: what was waiting for it goes now (§9.8). */
    settle(worktreeId: string): Promise<void> {
      return write(worktreeId, (record) => {
        if (!record?.run || owes(record.run)) return { record, result: undefined }
        if (record.removed) return { record: dropped(record, true), result: undefined }
        return { record: record.dropLater ? dropped(record, false) : record, result: undefined }
      })
    },

    /** Its On-merge run's Connection was removed (§4.4): a run still owing Sentry writes is
     *  deleted, with whatever was waiting for it; a done one stays, marked. */
    connectionRemoved(worktreeId: string): Promise<void> {
      return write(worktreeId, (record) => {
        if (!record?.run) return { record, result: undefined }
        if (!owes(record.run)) return { record: { ...record, run: { ...record.run, connectionRemoved: true } }, result: undefined }
        const { run: _gone, removed, dropLater, ...rest } = record
        return { record: removed || dropLater ? undefined : rest, result: undefined }
      })
    },

    /** The worktree ids with a record whose worktree `workspace.list` no longer has, for the
     *  reconcile (§8.1); those already handled as removed aren't listed again. */
    async gone(present: Set<string>): Promise<string[]> {
      return [...(await all())].filter(([id, record]) => !present.has(id) && !record.removed).map(([id]) => id)
    },

    /** Deletes the records of worktrees whose repo is gone from `project.list` (§5.4); their
     *  pending On-merge runs finish first. */
    async forgetRepos(present: Set<string>): Promise<void> {
      for (const [id, record] of await all()) {
        if (record.metadata && !present.has(record.metadata.repoId)) await this.dropRecord(id)
      }
    },

    /** Deletes a worktree's Linked issues and Worktree metadata while the worktree stays; its
     *  On-merge run stays (§9.8), and a pending one finishes first (§5.3). */
    dropRecord(worktreeId: string): Promise<void> {
      return write(worktreeId, (record) => ({ record: record && dropped(record, false), result: undefined }))
    },

    /** The repo's Linked issues a Repo mapping would leave out (§5.3); with no mapping, all of them. */
    async outside(repoId: string, mapping: Mapping | null): Promise<Link[]> {
      const found: Link[] = []
      for (const record of (await all()).values()) {
        if (record.metadata?.repoId !== repoId) continue
        found.push(...record.links.filter((l) => !mapping || !covers(mapping, l)))
      }
      return found
    },

    /** After a Repo mapping change (§5.3): links outside the new mapping go. With no mapping left
     *  (*Not using Sentry*, Connection removal) the worktrees' Worktree metadata goes too. */
    async pruneRepo(repoId: string, mapping: Mapping | null): Promise<void> {
      for (const [id, stored] of await all()) {
        if (stored.metadata?.repoId !== repoId) continue
        if (!mapping) {
          await this.dropRecord(id)
          continue
        }
        await write(id, (record) => ({
          record: record && { ...record, links: record.links.filter((l) => covers(mapping, l)) },
          result: undefined
        }))
      }
    },

    /** How many Linked issues a Connection has, for the removal confirmation (§4.4). */
    async countFor(connectionId: string): Promise<number> {
      let count = 0
      for (const record of (await all()).values()) count += record.links.filter((l) => l.connectionId === connectionId).length
      return count
    },

    /** Writes a deleted link back unchanged (§7.4 Unlink Undo); false when the worktree's record
     *  is gone with the worktree, so no link comes back without its Worktree metadata. */
    restore(worktreeId: string, link: Link): Promise<boolean> {
      return write(worktreeId, (record) => {
        if (!record) return { record, result: false }
        const links = record.links.filter((l) => !sameIssue(l, link))
        return { record: { ...record, links: [...links, link] }, result: true }
      })
    }
  }
}

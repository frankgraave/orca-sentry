// Linked issues and Worktree metadata (spec §2.1, §8.1): stored per worktree under one key, as
// `worktree:<id>`, with every write a load-change-save under one queue.
import type { OrcaWorkerApi } from 'orca/worker'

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

export type WorktreeRecord = { links: Link[]; metadata?: WorktreeMetadata }

export const sameIssue = (a: Pick<Link, 'connectionId' | 'issueId'>, b: Pick<Link, 'connectionId' | 'issueId'>) =>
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
          return { record: { links: [...links, link], metadata: record?.metadata ?? fresh }, result: undefined }
        })
      })()
    },

    /** Deletes one link, never the Worktree metadata (§8.1); the deleted link, for Undo. */
    remove(worktreeId: string, issue: Pick<Link, 'connectionId' | 'issueId'>): Promise<Link | undefined> {
      return write(worktreeId, (record) => {
        const gone = record?.links.find((l) => sameIssue(l, issue))
        if (!record || !gone) return { record, result: undefined }
        return { record: { ...record, links: record.links.filter((l) => l !== gone) }, result: gone }
      })
    },

    /** A merged Sentry issue (§6.2): every link to `from` now names the survivor. Where a worktree
     *  already links the survivor the two become one, with the earliest `linkedAt` and the latest
     *  `acknowledgedAt`. The project id stays: Sentry merges only within a project. */
    async rewrite(from: Pick<Link, 'connectionId' | 'issueId'>, to: { issueId: string; shortId: string }): Promise<void> {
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
    async acknowledge(issue: Pick<Link, 'connectionId' | 'issueId'>, at: number): Promise<void> {
      for (const [worktreeId, stored] of await all()) {
        if (!stored.links.some((l) => sameIssue(l, issue))) continue
        await write(worktreeId, (record) => ({
          record: record && { ...record, links: record.links.map((l) => (sameIssue(l, issue) ? { ...l, acknowledgedAt: at } : l)) },
          result: undefined
        }))
      }
    },

    /** Writes a deleted link back unchanged (§7.4 Unlink Undo). */
    restore(worktreeId: string, link: Link): Promise<void> {
      return write(worktreeId, (record) => {
        const links = (record?.links ?? []).filter((l) => !sameIssue(l, link))
        return { record: { ...record, links: [...links, link] }, result: undefined }
      })
    }
  }
}

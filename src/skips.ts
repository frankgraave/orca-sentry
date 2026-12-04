// Skips (spec §7.3): a personal snooze of a Sentry issue in plugin storage; nothing goes to Sentry.
import type { OrcaWorkerApi } from 'orca/worker'

const STORAGE_KEY = 'skips'
/** A Skip ends 24 h after it was made (§7.3 trigger 1). */
const SKIP_MS = 24 * 60 * 60 * 1000

/** A stored Skip (§2.1). */
export type Skip = { connectionId: string; issueId: string; projectId: string; skippedAt: number; substatus: string }

const keyOf = (connectionId: string, issueId: string) => `${connectionId}:${issueId}`

export function createSkips(orca: OrcaWorkerApi) {
  const load = async (): Promise<Record<string, Skip>> =>
    ((await orca.storage.get(STORAGE_KEY)) as Record<string, Skip> | null) ?? {}

  let writing: Promise<unknown> = Promise.resolve()
  /** Load-change-save under one queue, like the Repo states. */
  function write(change: (skips: Record<string, Skip>) => void): Promise<void> {
    const run = async () => {
      const skips = await load()
      change(skips)
      await orca.storage.set(STORAGE_KEY, skips)
    }
    const next = writing.then(run, run)
    writing = next.catch(() => undefined)
    return next
  }

  return {
    /** The Skips still running; ended ones (trigger 1) are deleted on the way. */
    async active(): Promise<Skip[]> {
      const now = Date.now()
      const all = await load()
      const expired = Object.entries(all).filter(([, skip]) => now - skip.skippedAt >= SKIP_MS)
      if (expired.length > 0) {
        await write((skips) => {
          for (const [key] of expired) delete skips[key]
        })
      }
      return Object.values(all).filter((skip) => now - skip.skippedAt < SKIP_MS)
    },

    add(skip: Skip): Promise<void> {
      return write((skips) => {
        skips[keyOf(skip.connectionId, skip.issueId)] = skip
      })
    },

    /** Ends these Skips (any trigger); a Skip is deleted as soon as it ends (§7.3). */
    end(ended: { connectionId: string; issueId: string }[]): Promise<void> {
      if (ended.length === 0) return Promise.resolve()
      return write((skips) => {
        for (const { connectionId, issueId } of ended) delete skips[keyOf(connectionId, issueId)]
      })
    }
  }
}

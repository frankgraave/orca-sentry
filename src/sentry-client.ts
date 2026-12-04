// Every org call after a Connection is added goes through here (spec §4.2, §6.5): it keeps each
// Connection's status, its 429 wait and its Unreachable backoff, and when it last sent anything.
import type { OrcaWorkerApi } from 'orca/worker'
import { tokenKey, type Connection, type ConnectionStatus } from './connections'
import { request, type SentryResponse, type Write } from './sentry-api'

/** Unreachable backoff: 1, 2, 4, 8 min, then 15 min (§6.5). */
const BACKOFF_MS = [1, 2, 4, 8, 15].map((min) => min * 60_000)
/** A Connection that sent nothing for this long gets a token check (§6.2). */
const TOKEN_CHECK_MS = 10 * 60_000
/** A 429 without `X-Sentry-Rate-Limit-Reset` waits 60 s (§6.5). */
const DEFAULT_RATE_LIMIT_MS = 60_000

/** A call's outcome; `waiting` when a background call was held back (Rejected, 429 or backoff). */
type CallResult<T> = SentryResponse<T> | { kind: 'waiting' }

type Health = { waitUntil: number; backoffUntil: number; failures: number; lastSentAt: number }

export function createSentryClient(
  orca: OrcaWorkerApi,
  setStatus: (id: string, status: ConnectionStatus) => Promise<boolean>,
  onStatusChanged: () => void
) {
  const byConnection = new Map<string, Health>()
  // Silence counts from worker start, so a start doesn't check every token at once.
  const startedAt = Date.now()
  const healthOf = (id: string): Health => {
    let found = byConnection.get(id)
    if (!found) byConnection.set(id, (found = { waitUntil: 0, backoffUntil: 0, failures: 0, lastSentAt: startedAt }))
    return found
  }

  async function changeStatus(connection: Connection, status: ConnectionStatus): Promise<void> {
    if (await setStatus(connection.id, status)) onStatusChanged()
  }

  /** Whether background jobs for the Connection must wait: Rejected, a 429, or backoff (§6.5). */
  function blocked(connection: Connection): boolean {
    const now = Date.now()
    const health = healthOf(connection.id)
    return connection.status === 'Rejected' || now < health.waitUntil || now < health.backoffUntil
  }

  /** Sends `<org path>` to the Connection's region URL and records what the answer says about the
   *  Connection (§4.2, §6.5). */
  async function call<T>(
    connection: Connection,
    path: string,
    query: [string, string][],
    write?: Write
  ): Promise<SentryResponse<T>> {
    const token = await orca.secrets.get(tokenKey(connection.id))
    if (!token) return { kind: 'unreachable', reason: 'no token' }
    const search = new URLSearchParams(query).toString()
    const url = `${connection.apiBaseUrl}/api/0/${path}${search ? `?${search}` : ''}`
    const health = healthOf(connection.id)
    health.lastSentAt = Date.now()
    const result = await request<T>(url, token, write)

    if (result.kind === 'ok') {
      health.failures = 0
      health.backoffUntil = 0
      if (connection.status === 'Unreachable') await changeStatus(connection, 'OK')
    } else if (result.kind === 'unreachable' || result.status >= 500) {
      health.backoffUntil = Date.now() + BACKOFF_MS[Math.min(health.failures, BACKOFF_MS.length - 1)]!
      health.failures += 1
      if (connection.status === 'OK') await changeStatus(connection, 'Unreachable')
    } else if (result.status === 429) {
      const reset = Number(result.headers.get('X-Sentry-Rate-Limit-Reset'))
      // A 429 starts or extends the wait, never shortens it (§6.5).
      const until = Number.isFinite(reset) && reset > 0 ? reset * 1000 : Date.now() + DEFAULT_RATE_LIMIT_MS
      health.waitUntil = Math.max(health.waitUntil, until)
    } else if (result.status === 401 || (result.status === 403 && path === `organizations/${connection.orgSlug}/`)) {
      await changeStatus(connection, 'Rejected')
    }
    return result
  }

  return {
    blocked,

    /** When a 429 wait for the Connection ends (ms), for the wait time a panel shows (§6.5). */
    waitUntil: (connection: Connection) => healthOf(connection.id).waitUntil,

    /** Forgets a Connection's waits, e.g. after its token is replaced (§4.3). */
    reset(id: string): void {
      byConnection.delete(id)
    },

    /** GETs `<org path>`. A background call waits while the Connection is blocked; panel calls
     *  always go through (§6.5). */
    async get<T>(
      connection: Connection,
      path: string,
      query: [string, string][],
      { background }: { background: boolean }
    ): Promise<CallResult<T>> {
      if (background && blocked(connection)) return { kind: 'waiting' }
      return call<T>(connection, path, query)
    },

    /** A GET for the panel (§6.5): it goes through waits. */
    fetch<T>(connection: Connection, path: string): Promise<SentryResponse<T>> {
      return call<T>(connection, path, [])
    },

    /** A PUT, POST or DELETE from the panel (§7.4); writes never wait. */
    write<T>(connection: Connection, path: string, write: Write): Promise<SentryResponse<T>> {
      return call<T>(connection, path, [], write)
    },

    /** The token check (§6.2): `GET /organizations/{org}/` for each Connection that sent nothing in
     *  the last 10 min. Each runs on its own, so a slow Connection doesn't hold up the others. */
    async checkTokens(connections: Connection[]): Promise<void> {
      const now = Date.now()
      const due = connections.filter((c) => now - healthOf(c.id).lastSentAt >= TOKEN_CHECK_MS)
      await Promise.all(due.map((c) => this.get(c, `organizations/${c.orgSlug}/`, [], { background: true })))
    }
  }
}

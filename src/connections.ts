// Connections (spec §4): adding, listing, replacing a token, renaming and removing. The worker
// holds them in `storage` and their tokens in `secrets` (§2.1, §3.3).
import type { ConnectionView, Refused } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { getJson, sentryIoUrl, UNEXPECTED, type SentryResult } from './sentry-api'

const STORAGE_KEY = 'connections'
/** The scopes a token needs (§4.1 step 3), in the order the refusal names them. */
const REQUIRED_SCOPES = ['org:read', 'project:read', 'event:read', 'event:write']

/** A Connection's status (§4.2). */
export type ConnectionStatus = ConnectionView['status']

/** A Connection as stored (§2.1). */
export type Connection = {
  id: string
  name: string
  /** The org's region URL, e.g. `https://de.sentry.io`. */
  apiBaseUrl: string
  orgSlug: string
  orgId: string
  /** The token owner's Sentry user id. */
  userId: string
  status: ConnectionStatus
}

type SentryOrg = { id: string; slug: string; name: string; links: { regionUrl: string } }
type SentryRoot = { auth: { scopes: string[] }; user: { id: string } }

/** A refused change, with the message its form shows (§4.1, §4.3). */
export type Refusal = Refused

const REJECTED = 'Sentry rejected this token'
/** The refusal for a change to a Connection that was removed meanwhile. */
export const REMOVED = 'This Connection was removed'
const NO_KEYRING = 'Saving a token needs a system keyring, and this computer has none. Nothing was saved.'
const cantReach = (org: string) => `This token can't reach ${org}`

/** The secrets key of a Connection's token (§2.1). */
export const tokenKey = (id: string) => `connection:${id}:token`

/** A refusal with this message. */
export const refuse = (message: string): Refusal => ({ ok: false, message })

/** Why a failed call failed, for "Couldn't … : <reason>" (§4.1). */
export function reasonOf(result: Exclude<SentryResult<unknown>, { kind: 'ok' }>): string {
  return result.kind === 'status' ? `Sentry answered ${result.status}` : result.reason
}

/** The Connections store and its checks against Sentry, over the worker's storage and secrets. */
export function createConnections(orca: OrcaWorkerApi) {
  const load = async (): Promise<Connection[]> =>
    ((await orca.storage.get(STORAGE_KEY)) as Connection[] | null) ?? []

  let writing: Promise<unknown> = Promise.resolve()
  /** Load-change-save under one queue, so a background status change can't overwrite an edit.
   *  `next` returns the new list, or undefined to leave it; the result says whether it saved. */
  function change(next: (connections: Connection[]) => Connection[] | undefined): Promise<boolean> {
    const run = async () => {
      const changed = next(await load())
      if (changed) await orca.storage.set(STORAGE_KEY, changed)
      return changed !== undefined
    }
    const done = writing.then(run, run)
    writing = done.catch(() => undefined)
    return done
  }

  /** The orgs the token reaches (§4.1 step 2). */
  async function listOrgs(token: string): Promise<{ ok: true; orgs: SentryOrg[] } | Refusal> {
    const result = await getJson<SentryOrg[]>(sentryIoUrl(), 'organizations/', token)
    if (result.kind === 'status' && result.status === 401) return refuse(REJECTED)
    if (result.kind !== 'ok') return refuse(`Couldn't list the token's organizations: ${reasonOf(result)}`)
    if (!Array.isArray(result.body)) return refuse(`Couldn't list the token's organizations: ${UNEXPECTED}`)
    if (result.body.length === 0) return refuse("This token can't reach any organization")
    return { ok: true, orgs: result.body }
  }

  /** The token's user id, once its scopes are checked (§4.1 step 3). */
  async function checkScopes(token: string): Promise<{ ok: true; userId: string } | Refusal> {
    const result = await getJson<SentryRoot>(sentryIoUrl(), '', token)
    if (result.kind === 'status' && result.status === 401) return refuse(REJECTED)
    if (result.kind !== 'ok') return refuse(`Couldn't check the token with Sentry: ${reasonOf(result)}`)
    const scopes = result.body?.auth?.scopes
    const userId = result.body?.user?.id
    if (!Array.isArray(scopes) || typeof userId !== 'string') {
      return refuse(`Couldn't check the token with Sentry: ${UNEXPECTED}`)
    }
    const missing = REQUIRED_SCOPES.filter((scope) => !scopes.includes(scope))
    if (missing.length > 0) {
      return refuse(
        `This token is missing ${missing.join(', ')}. It needs org:read, project:read, event:read and event:write.`
      )
    }
    return { ok: true, userId }
  }

  /** The org itself, on its region URL (§4.1 step 4, §4.3 check 1). */
  async function getOrg(
    token: string,
    org: { regionUrl: string; slug: string; name: string }
  ): Promise<{ ok: true; org: SentryOrg } | Refusal> {
    const result = await getJson<SentryOrg>(org.regionUrl, `organizations/${org.slug}/`, token)
    if (result.kind === 'status' && (result.status === 401 || result.status === 403)) return refuse(REJECTED)
    if (result.kind === 'status' && result.status === 404) return refuse(cantReach(org.name))
    if (result.kind !== 'ok') return refuse(`Couldn't reach ${org.name}: ${reasonOf(result)}`)
    if (typeof result.body?.id !== 'string') return refuse(`Couldn't reach ${org.name}: ${UNEXPECTED}`)
    return { ok: true, org: result.body }
  }

  /** Stores the token, or refuses as having no keyring when the OS keyring refuses it (§3.3). */
  async function storeToken(id: string, token: string): Promise<Refusal | null> {
    try {
      await orca.secrets.set(tokenKey(id), token)
      return null
    } catch {
      return refuse(NO_KEYRING)
    }
  }

  const hasKeyring = async () => (await orca.host.call('secrets.protection', {})).status === 'os-keyring'

  return {
    load,

    /** Every Connection as the panel sees it: no token, the org by its slug. */
    async views(): Promise<ConnectionView[]> {
      return (await load()).map(({ id, name, orgSlug, status }) => ({ id, name, org: orgSlug, status }))
    },

    /** The orgs a token reaches, for the Add form's org picker (§4.1 step 2). */
    async orgs(token: string): Promise<{ ok: true; orgs: { slug: string; name: string }[] } | Refusal> {
      const listed = await listOrgs(token)
      if (!listed.ok) return listed
      return { ok: true, orgs: listed.orgs.map(({ slug, name }) => ({ slug, name })) }
    },

    /** Checks the token against `orgSlug` and saves a new Connection (§4.1 steps 3-6). */
    async add(token: string, orgSlug: string, name: string): Promise<{ ok: true; id: string } | Refusal> {
      if (!(await hasKeyring())) return refuse(NO_KEYRING)
      const listed = await listOrgs(token)
      if (!listed.ok) return listed
      const listedOrg = listed.orgs.find((org) => org.slug === orgSlug)
      if (!listedOrg) return refuse(cantReach(orgSlug))
      const scopes = await checkScopes(token)
      if (!scopes.ok) return scopes
      const reached = await getOrg(token, { ...listedOrg, regionUrl: listedOrg.links.regionUrl })
      if (!reached.ok) return reached

      const connection: Connection = {
        id: crypto.randomUUID(),
        name: name.trim() || reached.org.name,
        apiBaseUrl: listedOrg.links.regionUrl,
        orgSlug: reached.org.slug,
        orgId: reached.org.id,
        userId: scopes.userId,
        status: 'OK'
      }
      const failed = await storeToken(connection.id, token)
      if (failed) return failed
      await change((all) => [...all, connection])
      return { ok: true, id: connection.id }
    },

    /** Checks a new token for this Connection's org and stores it under the same key (§4.3). A
     *  failed check changes nothing. */
    async replaceToken(id: string, token: string): Promise<{ ok: true } | Refusal> {
      const connection = (await load()).find((c) => c.id === id)
      if (!connection) return refuse(REMOVED)
      const org = { regionUrl: connection.apiBaseUrl, slug: connection.orgSlug, name: connection.name }
      const reached = await getOrg(token, org)
      if (!reached.ok) return reached
      const scopes = await checkScopes(token)
      if (!scopes.ok) return scopes
      if (reached.org.id !== connection.orgId) return refuse(cantReach(connection.name))

      const failed = await storeToken(id, token)
      if (failed) return failed
      const saved = await change((all) =>
        all.some((c) => c.id === id)
          ? all.map((c) => (c.id === id ? { ...c, userId: scopes.userId, status: 'OK' as const } : c))
          : undefined
      )
      // The Connection may have been removed while Sentry answered; then its token goes too (§4.4).
      if (!saved) {
        await orca.secrets.delete(tokenKey(id))
        return refuse(REMOVED)
      }
      return { ok: true }
    },

    /** Records a Connection's status after a call (§4.2); false when it didn't change. */
    setStatus(id: string, status: ConnectionStatus): Promise<boolean> {
      return change((all) => {
        const connection = all.find((c) => c.id === id)
        if (!connection || connection.status === status) return undefined
        return all.map((c) => (c.id === id ? { ...c, status } : c))
      })
    },

    /** Renames the Connection; the name can't be empty. */
    async rename(id: string, name: string): Promise<{ ok: true } | Refusal> {
      const trimmed = name.trim()
      if (!trimmed) return refuse('A Connection needs a name')
      const saved = await change((all) =>
        all.some((c) => c.id === id) ? all.map((c) => (c.id === id ? { ...c, name: trimmed } : c)) : undefined
      )
      return saved ? { ok: true } : refuse(REMOVED)
    },

    /** What removing the Connection deletes, for the confirmation (§4.4). Repo mappings, Linked
     *  issues and On-merge runs aren't stored yet, so each count is 0. */
    removal(_id: string) {
      return { repoMappings: 0, linkedIssues: 0, unfinishedOnMergeRuns: 0 }
    },

    /** Deletes the Connection and its token (§4.4). Nothing changes in Sentry. */
    async remove(id: string): Promise<{ ok: true }> {
      await orca.secrets.delete(tokenKey(id))
      await change((all) => all.filter((c) => c.id !== id))
      return { ok: true }
    }
  }
}

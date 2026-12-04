// The worker as worker tests start it (spec §12.2): against the fake Sentry, with the repo `api`
// mapped under Connection c1 and focused on worktree api-1.
import { mkdtempSync, rmSync } from 'node:fs'
import { mock } from 'node:test'
import { afterEach, assert, beforeEach, mockHost, mountWorker } from 'orca/testing'
import * as main from '../src/worker'
import { startFakeSentry, type FakeSentry } from './fake-sentry/fake-sentry'

/** The recorded org's Sentry projects (test/fixtures/sentry/projects.json). */
export const NODE = '4512539982823504'
export const NODE_M4 = '4512542308237392'

/** The fake Sentry of the running test; `useFakeSentry` starts one per test. */
export let sentry: FakeSentry
/** The workers the running test started, deactivated after it even when an assertion failed, so
 *  their 60 s timer can't keep the test file running. */
const started: { deactivate(): unknown }[] = []

/** Starts a fake Sentry before each test and points the worker at it; resets fake timers after. */
export function useFakeSentry(): void {
  const realHome = process.env.HOME
  beforeEach(async () => {
    sentry = await startFakeSentry()
    process.env.ORCA_SENTRY_TEST_BASE_URL = sentry.url
    // The worker's agent socket goes in a HOME of the test's own (§10.1), short enough for a
    // socket path, never in the real one.
    process.env.HOME = mkdtempSync('/tmp/sfo-')
  })
  afterEach(async () => {
    for (const worker of started.splice(0)) await worker.deactivate()
    rmSync(process.env.HOME!, { recursive: true, force: true })
    process.env.HOME = realHome
    delete process.env.ORCA_SENTRY_TEST_BASE_URL
    mock.timers.reset()
    await sentry.close()
  })
}

/** A Sentry issue as the list returns it, with the fields the Inbox reads. */
export function issue(id: string, fields: Record<string, unknown> = {}) {
  return {
    id,
    shortId: `NODE-${id}`,
    title: `Error ${id}`,
    culprit: `run(src/${id}.ts)`,
    substatus: 'new',
    priority: 'medium',
    count: '1',
    lastSeen: '2026-12-03T10:00:00Z',
    metadata: { filename: `src/${id}.ts` },
    project: { id: NODE, slug: 'node' },
    ...fields
  }
}

/** A stored Connection on the fake Sentry; c1 is the one the repo `api` is mapped under. */
export const connection = (fields: Record<string, unknown> = {}) => ({
  id: 'c1',
  name: 'OrcaSen',
  apiBaseUrl: sentry.url,
  orgSlug: 'orcasen',
  orgId: '4512539974631424',
  userId: '5244445',
  status: 'OK',
  ...fields
})

export type StartOptions = {
  projectIds?: string[]
  storage?: Record<string, unknown>
  secrets?: Record<string, string>
  /** Where worktree api-1 is on disk, and its host. */
  worktree?: { path?: string; hostId?: string }
  /** Host call results in place of the defaults, e.g. another `workspace.list`. */
  results?: Record<string, unknown>
}

/** A worker with the repo `api` mapped to `projectIds` under Connection c1, focused on worktree api-1. */
export async function startWorker(options: StartOptions = {}) {
  const host = mockHost({
    results: {
      'editor.open': { opened: true },
      'workspace.open': { opened: true },
      'project.list': {
        projects: [
          { id: 'api', name: 'api', kind: 'git', hostId: 'local', path: '/repos/api' },
          { id: 'web', name: 'web', kind: 'git', hostId: 'local', path: '/repos/web' }
        ],
        truncated: false
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'api-1',
            kind: 'worktree',
            name: 'api-1',
            projectId: 'api',
            path: options.worktree?.path ?? '/w',
            branch: 'b',
            hostId: options.worktree?.hostId ?? 'local'
          },
          { id: 'api-2', kind: 'worktree', name: 'api-2', projectId: 'api', path: '/x', branch: 'c', hostId: 'local' },
          { id: 'web-1', kind: 'worktree', name: 'web-1', projectId: 'web', path: '/v', branch: 'b', hostId: 'local' },
          { id: 'web-2', kind: 'worktree', name: 'web-2', projectId: 'web', path: '/u', branch: 'b', hostId: 'local' }
        ],
        truncated: false
      },
      ...(options.results as Record<string, never>)
    },
    storage: {
      connections: [connection()],
      repos: { api: { mapping: { connectionId: 'c1', projectIds: options.projectIds ?? [NODE], origin: 'manual' } } },
      ...(options.storage as Record<string, never>)
    },
    secrets: { 'connection:c1:token': 'sntryu_test', ...options.secrets }
  })
  const worker = await mountWorker(main, { host })
  started.push(worker)
  await worker.emit('workspace.changed', {
    context: { workspaceId: 'api-1', branch: 'b', displayName: 'api-1', terminals: [] }
  })
  return { host, worker }
}

/** Lets the worker finish what a timer started: polls go over real HTTP to the fake Sentry. */
export async function until(done: () => boolean) {
  // Real time, not turns of the event loop: a loaded machine needs more turns for the same HTTP
  // round trips. `performance.now` isn't faked by mock timers.
  const deadline = performance.now() + 5_000
  while (!done() && performance.now() < deadline) await new Promise((resolve) => setImmediate(resolve))
  assert.ok(done(), 'the worker never got there')
}

/** Lets the requests in flight get their answers back: until Sentry hears nothing for a while. */
export async function settle() {
  let quiet = 0
  for (let seen = sentry.requests.length, i = 0; quiet < 30 && i < 5000; i++) {
    await new Promise((resolve) => setImmediate(resolve))
    quiet = sentry.requests.length === seen ? quiet + 1 : 0
    seen = sentry.requests.length
  }
}

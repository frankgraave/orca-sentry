// When Linked issues and Worktree metadata are deleted (spec §8.1, §2.4, §4.4, §5.3, §5.4), through
// the worker.
import { assert, beforeEach, test } from 'orca/testing'
import { NODE, NODE_M4, sentry, startWorker, useFakeSentry } from '../test/worker-harness'

useFakeSentry()
// The Linked poll would read the recorded detail as a merge into NODE-3; these issues are unknown.
beforeEach(() => sentry.set('GET /api/0/organizations/{org}/issues/{id}/', { detail: 'Not found' }, { status: 404 }))

const link = (issueId: string, fields: Record<string, unknown> = {}) => ({
  connectionId: 'c1',
  issueId,
  shortId: `NODE-${issueId}`,
  projectId: NODE,
  linkedAt: 1,
  acknowledgedAt: null,
  ...fields
})
const metadata = (fields: Record<string, unknown> = {}) => ({ repoId: 'api', path: '/w', branch: 'b', headSha: 'h', baseAtLink: 'b0', ...fields })
const worktreeKeys = (host: { data(): { storage: Record<string, unknown> } }) =>
  Object.keys(host.data().storage).filter((key) => key.startsWith('worktree:')).sort()

test("workspace.removed deletes the worktree's Linked issues and Worktree metadata (§8.1)", async () => {
  const { host, worker } = await startWorker({
    storage: {
      'worktree:api-1': { links: [link('1')], metadata: metadata() },
      'worktree:web-1': { links: [], metadata: metadata({ repoId: 'web' }) }
    }
  })
  // The event's own id can differ from the one workspace.list gives; records use the list's.
  await worker.emit('workspace.removed', { workspaceId: 'renderer-7', workspaceListId: 'api-1', kind: 'worktree', path: '/w' })
  assert.deepEqual(worktreeKeys(host), ['worktree:web-1'])
  assert.equal((await worker.request('inbox.get')).linked, null)
})

test('the reconcile at worker start deletes records of worktrees gone from workspace.list, also with zero links (§8.1)', async () => {
  const { host } = await startWorker({
    storage: {
      'worktree:api-1': { links: [link('1')], metadata: metadata() },
      'worktree:gone-1': { links: [link('2')], metadata: metadata() },
      'worktree:gone-2': { links: [], metadata: metadata() }
    }
  })
  assert.deepEqual(worktreeKeys(host), ['worktree:api-1'])
})

test('the reconcile deletes nothing when workspace.list returns no worktrees (§8.1 guard)', async () => {
  const stored = { 'worktree:gone-1': { links: [link('2')], metadata: metadata() } }
  const { host } = await startWorker({ storage: stored, results: { 'workspace.list': { workspaces: [], truncated: false } } })
  assert.deepEqual(worktreeKeys(host), ['worktree:gone-1'])
})

test('a Repo mapping edit deletes the Linked issues outside it, after a counted confirmation; Worktree metadata stays (§5.3)', async () => {
  const { host, worker } = await startWorker({
    projectIds: [NODE, NODE_M4],
    storage: {
      'worktree:api-1': { links: [link('1'), link('2', { projectId: NODE_M4 }), link('3', { projectId: NODE_M4 })], metadata: metadata() }
    }
  })
  const edit = { projectId: 'api', connectionId: 'c1', projectIds: [NODE] }
  // A scan lists the org's projects, so the confirmation can name them by slug.
  await worker.request('repos.scan')
  assert.deepEqual(await worker.request('repos.unlinking', edit), {
    count: 2,
    message: '2 Linked issues in project node-m4 will be unlinked'
  })
  assert.deepEqual(await worker.request('repos.map', edit), { ok: true })
  const record = host.data().storage['worktree:api-1'] as { links: { issueId: string }[]; metadata: unknown }
  assert.deepEqual(record.links.map((l) => l.issueId), ['1'])
  assert.deepEqual(record.metadata, metadata())
  assert.deepEqual(await worker.request('repos.unlinking', edit), { count: 0, message: null })
})

test("marking a repo Not using Sentry deletes its worktrees' Linked issues and Worktree metadata (§5.3)", async () => {
  const { host, worker } = await startWorker({
    storage: {
      'worktree:api-1': { links: [link('1')], metadata: metadata() },
      'worktree:web-1': { links: [], metadata: metadata({ repoId: 'web' }) }
    }
  })
  await worker.request('repos.scan')
  assert.deepEqual(await worker.request('repos.unlinking', { projectId: 'api' }), {
    count: 1,
    message: '1 Linked issue in project node will be unlinked'
  })
  await worker.request('repos.markNotUsingSentry', { projectId: 'api' })
  assert.deepEqual(worktreeKeys(host), ['worktree:web-1'])
})

test("removing a Connection counts and deletes its repos' Linked issues and Worktree metadata (§4.4)", async () => {
  const { host, worker } = await startWorker({
    storage: {
      'worktree:api-1': { links: [link('1'), link('2')], metadata: metadata() },
      'worktree:web-1': { links: [], metadata: metadata({ repoId: 'web' }) }
    }
  })
  assert.equal((await worker.request('connections.removal', { id: 'c1' })).linkedIssues, 2)
  await worker.request('connections.remove', { id: 'c1' })
  assert.deepEqual(worktreeKeys(host), ['worktree:web-1'])
})

test("a repo gone from project.list loses its worktrees' records at worker start (§5.4)", async () => {
  const { host } = await startWorker({
    storage: {
      'worktree:api-1': { links: [link('1')], metadata: metadata() },
      'worktree:web-1': { links: [], metadata: metadata({ repoId: 'web' }) }
    },
    results: {
      'project.list': { projects: [{ id: 'api', name: 'api', kind: 'git', hostId: 'local', path: '/repos/api' }], truncated: false }
    }
  })
  assert.deepEqual(worktreeKeys(host), ['worktree:api-1'])
})

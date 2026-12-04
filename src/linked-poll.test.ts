// The Linked poll (spec §6.2), the Linked tab and the Inbox without Linked issues (§7.3), through
// the worker against the fake Sentry.
import { mock } from 'node:test'
import { assert, test } from 'orca/testing'
import { issue, NODE, sentry, settle, startWorker, until, useFakeSentry } from '../test/worker-harness'

useFakeSentry()

const ISSUES = 'GET /api/0/organizations/{org}/issues/'
const LINKED = `${ISSUES}?project=-1` as const
const INBOX = `${ISSUES}?query=is:unresolved is:unassigned substatus:[new,regressed,escalating]` as const

const link = (issueId: string, fields: Record<string, unknown> = {}) => ({
  connectionId: 'c1',
  issueId,
  shortId: `NODE-${issueId}`,
  projectId: NODE,
  linkedAt: Date.parse('2026-12-01T00:00:00Z'),
  acknowledgedAt: null,
  ...fields
})
const metadata = (fields: Record<string, unknown> = {}) => ({ repoId: 'api', path: '/w', branch: 'b', headSha: 'h', baseAtLink: 'b0', ...fields })
const linkedRequests = () => sentry.requests.filter((r) => r.path.endsWith('/issues/') && r.query.project === '-1')

test("one Linked poll request per Connection names every Linked issue with group= and project=-1 (§6.2)", async () => {
  sentry.set(LINKED, [issue('1'), issue('2')])
  const { worker } = await startWorker({
    storage: {
      'worktree:api-1': { links: [link('1')], metadata: metadata() },
      'worktree:api-2': { links: [link('2'), link('1')], metadata: metadata({ path: '/x' }) }
    }
  })
  await until(() => linkedRequests().length === 1)
  await settle()
  assert.equal(linkedRequests().length, 1)
  assert.deepEqual(linkedRequests()[0]!.query, { group: ['1', '2'], project: '-1' })
  // The Linked tab lists the shown worktree's Linked issues; its count is the number of links.
  const view = await worker.request('inbox.get')
  assert.deepEqual(view.linked?.rows.map((r) => [r.id, r.title, r.notFound]), [['1', 'Error 1', false]])
  assert.equal(view.linked?.count, '1')
})

test('the Inbox leaves out Sentry issues Linked to any worktree (§7.3)', async () => {
  sentry.set(INBOX, [issue('1'), issue('2'), issue('3')], { status: 200, headers: { 'X-Hits': '3' } })
  sentry.set(LINKED, [issue('2')])
  const { worker } = await startWorker({ storage: { 'worktree:web-1': { links: [link('2')], metadata: metadata({ repoId: 'web' }) } } })
  await until(() => sentry.requests.some((r) => r.query.query?.includes('is:unassigned')))
  await settle()
  const view = await worker.request('inbox.get')
  assert.deepEqual(view.inbox?.rows.map((r) => r.id), ['1', '3'])
  assert.equal(view.inbox?.count, '2')
  // web-1 isn't the shown worktree: its link isn't on the Linked tab.
  assert.deepEqual(view.linked?.rows, [])
})

test('the Linked poll runs every 2 min; the refresh icon runs it at once (§6.2)', async () => {
  mock.timers.enable({ apis: ['setInterval'] })
  sentry.set(LINKED, [issue('1')])
  const { worker } = await startWorker({ storage: { 'worktree:api-1': { links: [link('1')], metadata: metadata() } } })
  await until(() => linkedRequests().length === 1)
  mock.timers.tick(60_000)
  await settle()
  assert.equal(linkedRequests().length, 1)
  mock.timers.tick(60_000)
  await until(() => linkedRequests().length === 2)
  await worker.request('inbox.refresh')
  assert.equal(linkedRequests().length, 3)
})

test('an id missing from the Linked poll gets one detail fetch; a 404 or 403 shows "Not found in Sentry" and the link stays (§6.2)', async () => {
  sentry.set(LINKED, [issue('1')])
  sentry.set('GET /api/0/organizations/{org}/issues/2/', { detail: 'Not found' }, { status: 404 })
  sentry.set('GET /api/0/organizations/{org}/issues/3/', { detail: 'No access' }, { status: 403 })
  const { host, worker } = await startWorker({
    storage: { 'worktree:api-1': { links: [link('1'), link('2'), link('3')], metadata: metadata() } }
  })
  // The refresh icon's poll waits for the one that started with the worker.
  const rows = (await worker.request('inbox.refresh')).linked?.rows ?? []
  assert.deepEqual(rows.map((r) => [r.id, r.notFound]), [['1', false], ['2', true], ['3', true]])
  assert.equal(rows[1]!.title, 'NODE-2')
  assert.equal((host.data().storage['worktree:api-1'] as { links: unknown[] }).links.length, 3)
  assert.equal(sentry.requests.filter((r) => r.path.endsWith('/issues/1/')).length, 0)
})

test('a 403 on the whole Linked poll falls back to one detail request per Linked issue; the Connection stays OK (§6.2)', async () => {
  sentry.set(LINKED, { detail: 'No access' }, { status: 403 })
  sentry.set('GET /api/0/organizations/{org}/issues/{id}/', issue('1'))
  sentry.set('GET /api/0/organizations/{org}/issues/2/', { detail: 'No access' }, { status: 403 })
  const { worker } = await startWorker({ storage: { 'worktree:api-1': { links: [link('1'), link('2')], metadata: metadata() } } })
  const view = await worker.request('inbox.refresh')
  assert.deepEqual(view.linked?.rows.map((r) => [r.id, r.notFound]), [['1', false], ['2', true]])
  assert.equal(view.connection?.status, 'OK')
})

test('a merged Sentry issue: the link is rewritten to the survivor, duplicates become one, and a Skip of the old id is dropped (§6.2)', async () => {
  sentry.set(LINKED, [issue('9')])
  // Sentry serves the old id 1 with the surviving issue 9.
  sentry.set('GET /api/0/organizations/{org}/issues/1/', issue('9'))
  const { host, worker } = await startWorker({
    storage: {
      'worktree:api-1': {
        links: [link('1', { linkedAt: 10, acknowledgedAt: 50 }), link('9', { linkedAt: 20, acknowledgedAt: 30 })],
        metadata: metadata()
      },
      'worktree:api-2': { links: [link('1', { linkedAt: 40 })], metadata: metadata({ path: '/x' }) },
      skips: { 'c1:1': { connectionId: 'c1', issueId: '1', projectId: NODE, skippedAt: Date.now(), substatus: 'new' } }
    }
  })
  await worker.request('inbox.refresh')
  const stored = host.data().storage
  assert.deepEqual((stored['worktree:api-1'] as { links: unknown[] }).links, [link('9', { linkedAt: 10, acknowledgedAt: 50 })])
  assert.deepEqual((stored['worktree:api-2'] as { links: unknown[] }).links, [link('9', { linkedAt: 40 })])
  assert.deepEqual(stored.skips, {})
})

test('with no shown worktree the Linked tab has nothing to list; on a remote host it says Resolve on merge is unavailable (§7.3)', async () => {
  sentry.set(LINKED, [issue('1')])
  let { worker } = await startWorker({ storage: { 'worktree:api-1': { links: [link('1')], metadata: metadata() } } })
  await worker.emit('workspace.removed', { workspaceId: 'api-1', kind: 'worktree', path: '/w' })
  assert.equal((await worker.request('inbox.get')).linked, null)
  await worker.deactivate()

  ;({ worker } = await startWorker({
    worktree: { hostId: 'ssh:box' },
    storage: { 'worktree:api-1': { links: [link('1')], metadata: metadata() } }
  }))
  assert.equal((await worker.request('inbox.get')).linked?.note, "Resolve on merge isn't available for remote-host worktrees in v1")
})

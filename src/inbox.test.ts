// The Inbox and Mine polls (spec §6.2, §6.3, §6.5, §6.6, §7.3) through the worker, against the fake
// Sentry, with fake timers for the 60 s polls, backoff and Skip's 24 h.
import { mock } from 'node:test'
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'
import { startFakeSentry, type FakeSentry } from '../test/fake-sentry/fake-sentry'
import * as main from './worker'

const NODE = '4512539982823504'
const NODE_M4 = '4512542308237392'
const ISSUES = 'GET /api/0/organizations/{org}/issues/' as const
const INBOX_QUERY = 'is:unresolved is:unassigned substatus:[new,regressed,escalating]'
const MINE_QUERY = 'is:unresolved assigned:me'

let sentry: FakeSentry

beforeEach(async () => {
  sentry = await startFakeSentry()
  process.env.ORCA_SENTRY_TEST_BASE_URL = sentry.url
})

afterEach(async () => {
  delete process.env.ORCA_SENTRY_TEST_BASE_URL
  mock.timers.reset()
  await sentry.close()
})

/** A Sentry issue as the list returns it, with the fields the Inbox reads. */
function issue(id: string, fields: Record<string, unknown> = {}) {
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

/** The Connection the repo `api` is mapped under. */
const C1 = () => ({
  id: 'c1',
  name: 'OrcaSen',
  apiBaseUrl: sentry.url,
  orgSlug: 'orcasen',
  orgId: '4512539974631424',
  userId: '5244445',
  status: 'OK'
})

/** A worker with the repo `api` mapped to `projectIds` under Connection c1, focused on worktree api-1. */
async function start(
  options: { projectIds?: string[]; storage?: Record<string, unknown>; secrets?: Record<string, string> } = {}
) {
  const host = mockHost({
    results: {
      'project.list': {
        projects: [
          { id: 'api', name: 'api', kind: 'git', hostId: 'local', path: '/repos/api' },
          { id: 'web', name: 'web', kind: 'git', hostId: 'local', path: '/repos/web' }
        ],
        truncated: false
      },
      'workspace.list': {
        workspaces: [
          { id: 'api-1', kind: 'worktree', name: 'api-1', projectId: 'api', path: '/w', branch: 'b', hostId: 'local' },
          { id: 'web-1', kind: 'worktree', name: 'web-1', projectId: 'web', path: '/v', branch: 'b', hostId: 'local' }
        ],
        truncated: false
      }
    },
    storage: {
      connections: [C1()],
      repos: { api: { mapping: { connectionId: 'c1', projectIds: options.projectIds ?? [NODE], origin: 'manual' } } },
      ...(options.storage as Record<string, never>)
    },
    secrets: { 'connection:c1:token': 'sntryu_test', ...options.secrets }
  })
  const worker = await mountWorker(main, { host })
  await worker.emit('workspace.changed', {
    context: { workspaceId: 'api-1', branch: 'b', displayName: 'api-1', terminals: [] }
  })
  return { host, worker }
}

const issueRequests = () => sentry.requests.filter((r) => r.path === '/api/0/organizations/orcasen/issues/')

test('focusing a mapped repo polls its Inbox and Mine at once, ordered by priority then last seen (§6.2, §6.6)', async () => {
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [
    issue('1', { priority: 'low', lastSeen: '2026-12-03T12:00:00Z' }),
    issue('2', { priority: 'high', lastSeen: '2026-12-03T09:00:00Z' }),
    issue('3', { priority: 'high', lastSeen: '2026-12-03T11:00:00Z', substatus: 'regressed' }),
    issue('4', { priority: 'medium' })
  ], { status: 200, headers: { 'X-Hits': '4' } })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [issue('9')], { status: 200, headers: { 'X-Hits': '1' } })
  const { worker } = await start({ projectIds: [NODE, NODE_M4] })

  const inbox = await worker.request('inbox.get')
  assert.deepEqual(inbox.inbox?.rows.map((row) => row.id), ['3', '2', '4', '1'])
  assert.equal(inbox.inbox?.count, '4')
  assert.deepEqual(inbox.inbox?.rows[0], {
    id: '3',
    shortId: 'NODE-3',
    title: 'Error 3',
    substatus: 'regressed',
    file: 'src/3.ts',
    events: 1,
    lastSeen: '2026-12-03T11:00:00Z'
  })
  assert.deepEqual(inbox.mine?.rows.map((row) => row.id), ['9'])

  const [inboxCall, mineCall] = issueRequests()
  assert.deepEqual(inboxCall?.query, {
    project: [NODE, NODE_M4],
    query: INBOX_QUERY,
    sort: 'date',
    limit: '100'
  })
  assert.deepEqual(mineCall?.query, { project: [NODE, NODE_M4], query: MINE_QUERY, sort: 'date', limit: '100' })
  await worker.deactivate()
})

/** Lets the worker finish what a timer started: polls go over real HTTP to the fake Sentry. */
async function until(done: () => boolean) {
  for (let i = 0; i < 5000 && !done(); i++) await new Promise((resolve) => setImmediate(resolve))
  assert.ok(done(), 'the worker never got there')
}

/** Lets the polls in flight get their answers back: until Sentry hears nothing for a while. */
async function settle() {
  let quiet = 0
  for (let seen = sentry.requests.length, i = 0; quiet < 30 && i < 5000; i++) {
    await new Promise((resolve) => setImmediate(resolve))
    quiet = sentry.requests.length === seen ? quiet + 1 : 0
    seen = sentry.requests.length
  }
}

const lastStatusBar = (host: ReturnType<typeof mockHost>) =>
  host.callsOf('statusBar.update').at(-1) as { text: string } | undefined

test('the status bar shows the Inbox count, "100+" past one page, polled again every 60 s (§6.2, §6.6, §6.7)', async () => {
  mock.timers.enable({ apis: ['setInterval'] })
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1'), issue('2')], { status: 200, headers: { 'X-Hits': '2' } })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200, headers: { 'X-Hits': '0' } })
  const { host, worker } = await start()
  assert.equal(lastStatusBar(host)?.text, '2')

  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1'), issue('2')], { status: 200, headers: { 'X-Hits': '240' } })
  mock.timers.tick(60_000)
  await until(() => lastStatusBar(host)?.text === '100+')
  assert.equal((await worker.request('inbox.get')).inbox?.count, '100+')
  assert.equal(issueRequests().length, 4)
  await worker.deactivate()
})

const storedStatus = (host: ReturnType<typeof mockHost>) =>
  ((host.data().storage.connections as { status: string }[])[0]!).status

test('a 5xx makes the Connection Unreachable and backs off 1, then 2 min; an answer makes it OK (§4.2, §6.5)', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-12-04T09:00:00Z') })
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, { detail: 'boom' }, { status: 502 })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200 })
  const { host, worker } = await start()
  assert.equal(storedStatus(host), 'Unreachable')
  assert.equal((await worker.request('inbox.get')).connection?.status, 'Unreachable')
  assert.ok(worker.posts.some(({ event }) => event === 'connections.changed'))
  assert.equal(issueRequests().length, 1)

  mock.timers.tick(60_000) // 1 min backoff over: polled, fails again
  await until(() => issueRequests().length === 2)
  await settle()
  mock.timers.tick(60_000) // within the 2 min backoff: nothing sent
  await settle()
  assert.equal(issueRequests().length, 2)

  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1')], { status: 200, headers: { 'X-Hits': '1' } })
  mock.timers.tick(60_000)
  await until(() => lastStatusBar(host)?.text === '1')
  assert.equal(storedStatus(host), 'OK')
  assert.equal((await worker.request('inbox.get')).inbox?.count, '1')
  await worker.deactivate()
})

const projectsOf = (request: { query: Record<string, string | string[]> }) => [request.query.project].flat()

test('a 403 re-runs the Inbox per project; a refusing project is skipped, shown in Repos and retried after 30 min (§6.5)', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-12-04T09:00:00Z') })
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1')], { status: 200, headers: { 'X-Hits': '1' } })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [issue('9')], { status: 200, headers: { 'X-Hits': '1' } })
  // Set last, so it wins: any request that includes node-m4 is refused; node alone answers.
  sentry.set(`${ISSUES}?project=${NODE_M4}`, { detail: 'You do not have permission' }, { status: 403 })
  const { host, worker } = await start({ projectIds: [NODE, NODE_M4] })

  assert.deepEqual(issueRequests().map(projectsOf), [[NODE, NODE_M4], [NODE], [NODE_M4], [NODE]])
  const view = await worker.request('inbox.get')
  assert.deepEqual(view.inbox?.rows.map((row) => row.id), ['1'])
  assert.deepEqual(view.mine?.rows.map((row) => row.id), ['9'])
  assert.equal(view.noAccess, false)
  assert.equal(view.connection?.status, 'OK')
  assert.equal(storedStatus(host), 'OK')

  sentry.set('GET /api/0/organizations/{org}/projects/', [
    { id: NODE, slug: 'node' },
    { id: NODE_M4, slug: 'node-m4' }
  ])
  await worker.request('repos.projects', { connectionId: 'c1' })
  const { repos } = await worker.request('repos.list')
  assert.deepEqual(repos[0]?.lines, ['No access to project node-m4: the Inbox skips it'])

  // Later polls leave the skipped project out, until its 30 min retry.
  let mark = issueRequests().length
  const since = () => issueRequests().slice(mark)
  mock.timers.tick(60_000)
  await until(() => since().length === 2)
  assert.deepEqual(since().map(projectsOf), [[NODE], [NODE]])
  await settle()

  sentry.set(`${ISSUES}?project=${NODE_M4}`, [issue('5', { project: { id: NODE_M4 } })], { status: 200 })
  mock.timers.tick(28 * 60_000) // 09:29: 28 more polls of Inbox and Mine
  await until(() => since().length === 2 + 28 * 2)
  await settle()
  assert.ok(!since().some((r) => projectsOf(r).includes(NODE_M4)), 'node-m4 retried before 30 min')

  mark = issueRequests().length
  mock.timers.tick(60_000) // 09:30
  await until(() => since().length >= 3)
  await settle()
  assert.deepEqual(since().slice(0, 3).map(projectsOf), [[NODE], [NODE_M4], [NODE, NODE_M4]])
  assert.deepEqual((await worker.request('repos.list')).repos[0]?.lines, [])
  await worker.deactivate()
})

test('with every project skipped, the Inbox says it has no access (§6.5)', async () => {
  sentry.set(`${ISSUES}`, { detail: 'You do not have permission' }, { status: 403 })
  const { worker } = await start({ projectIds: [NODE, NODE_M4] })
  const view = await worker.request('inbox.get')
  assert.equal(view.noAccess, true)
  assert.equal(view.connection?.status, 'OK')
  await worker.deactivate()
})

const inboxIds = async (worker: Awaited<ReturnType<typeof start>>['worker']) =>
  (await worker.request('inbox.get')).inbox?.rows.map((row) => row.id)

/** Sets what the next Inbox poll returns and runs it through the 60 s timer. */
async function nextPoll(issues: ReturnType<typeof issue>[]) {
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, issues, { status: 200 })
  const before = issueRequests().length
  mock.timers.tick(60_000)
  await until(() => issueRequests().length >= before + 2)
  await settle()
}

test('a Skip hides an Inbox issue until a different regressed/escalating, the issue leaving the Inbox, or 24 h (§7.3)', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-12-04T09:00:00Z') })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200 })
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1'), issue('2'), issue('3', { substatus: 'regressed' })], {
    status: 200
  })
  const { host, worker } = await start()

  for (const id of ['1', '2', '3']) assert.deepEqual(await worker.request('inbox.skip', { issueId: id }), { ok: true })
  let view = await worker.request('inbox.get')
  assert.deepEqual(view.inbox?.rows, [])
  assert.equal(view.inbox?.count, '0')
  assert.equal(view.skipped, 3)
  assert.equal(Object.keys(host.data().storage.skips as object).length, 3)

  // Trigger 2: 1 turns regressed. 3 stays regressed: still hidden. 2 leaves the Inbox (trigger 3).
  await nextPoll([issue('1', { substatus: 'regressed' }), issue('3', { substatus: 'regressed' })])
  assert.deepEqual(await inboxIds(worker), ['1'])
  // 2 comes back: its Skip ended when it left.
  await nextPoll([issue('1', { substatus: 'regressed' }), issue('2'), issue('3', { substatus: 'regressed' })])
  assert.deepEqual(await inboxIds(worker), ['1', '2'])
  assert.deepEqual(Object.keys(host.data().storage.skips as object), ['c1:3'])

  // Trigger 1: 24 h after it was made.
  mock.timers.tick(24 * 60 * 60_000 - 2 * 60_000)
  await settle()
  view = await worker.request('inbox.get')
  assert.deepEqual(view.inbox?.rows.map((row) => row.id).sort(), ['1', '2', '3'])
  assert.equal(view.skipped, 0)
  await worker.deactivate()
})

test('"bring back" ends the Skips hidden from the Inbox (§7.3)', async () => {
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200 })
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1'), issue('2')], { status: 200 })
  const { worker } = await start()
  await worker.request('inbox.skip', { issueId: '1' })
  assert.equal((await worker.request('inbox.get')).skipped, 1)

  assert.deepEqual(await worker.request('inbox.bringBack'), { ok: true })
  const view = await worker.request('inbox.get')
  assert.equal(view.skipped, 0)
  assert.deepEqual(view.inbox?.rows.map((row) => row.id), ['1', '2'])
  assert.ok(worker.posts.some(({ event }) => event === 'inbox.changed'))
  await worker.deactivate()
})

test('the All tab fetches unresolved issues in last-seen order, page by page with the Link cursor (§6.3, §6.6)', async () => {
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [], { status: 200 })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200 })
  const next = (cursor: string, results: boolean) =>
    `<${sentry.url}/api/0/organizations/orcasen/issues/?cursor=${cursor}>; rel="next"; results="${results}"; cursor="${cursor}"`
  sentry.set(`${ISSUES}?query=is:unresolved`, [issue('7', { priority: 'low' }), issue('8', { priority: 'high' })], {
    status: 200,
    headers: { 'X-Hits': '240', Link: next('0:100:0', true) }
  })
  sentry.set(`${ISSUES}?query=is:unresolved&cursor=0:100:0`, [issue('6')], {
    status: 200,
    headers: { 'X-Hits': '240', Link: next('0:200:0', false) }
  })
  const { worker } = await start({ projectIds: [NODE, NODE_M4] })

  const first = await worker.request('inbox.all', {})
  assert.ok(first.ok)
  // Sentry's last-seen order, not priority.
  assert.deepEqual(first.rows.map((row) => row.id), ['7', '8'])
  assert.equal(first.count, '100+')
  assert.equal(first.cursor, '0:100:0')
  assert.deepEqual(issueRequests().at(-1)?.query, {
    project: [NODE, NODE_M4],
    query: 'is:unresolved',
    sort: 'date',
    limit: '100'
  })

  const second = await worker.request('inbox.all', { cursor: '0:100:0' })
  assert.ok(second.ok)
  assert.deepEqual(second.rows.map((row) => row.id), ['6'])
  assert.equal(second.cursor, null)
  assert.equal(issueRequests().at(-1)?.query.cursor, '0:100:0')
  await worker.deactivate()
})

test('the refresh icon polls at once, through a backoff (§6.2, §6.5)', async () => {
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, { detail: 'boom' }, { status: 502 })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200 })
  const { worker } = await start()
  assert.equal((await worker.request('inbox.get')).connection?.status, 'Unreachable')

  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1')], { status: 200, headers: { 'X-Hits': '1' } })
  const view = await worker.request('inbox.refresh')
  assert.deepEqual(view.inbox?.rows.map((row) => row.id), ['1'])
  assert.equal(view.connection?.status, 'OK')
  assert.equal(typeof view.updatedAt, 'number')
  await worker.deactivate()
})

test('a 429 waits until X-Sentry-Rate-Limit-Reset; a 401 makes the Connection Rejected and stops its polls (§6.5, §12.5 item 1)', async () => {
  const now = Date.parse('2026-12-04T09:00:00Z')
  mock.timers.enable({ apis: ['setInterval', 'Date'], now })
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, { detail: 'slow down' }, {
    status: 429,
    headers: { 'X-Sentry-Rate-Limit-Reset': String((now + 150_000) / 1000) }
  })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200 })
  const { host, worker } = await start()
  assert.equal(issueRequests().length, 1)
  assert.equal(storedStatus(host), 'OK')

  mock.timers.tick(60_000)
  await settle()
  mock.timers.tick(60_000) // 09:02, still before the reset at 09:02:30
  await settle()
  assert.equal(issueRequests().length, 1)

  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, { detail: 'Invalid token' }, { status: 401 })
  mock.timers.tick(60_000) // 09:03
  await until(() => storedStatus(host) === 'Rejected')
  assert.equal(issueRequests().length, 2)
  await until(() => lastStatusBar(host)?.text === 'Sentry: token rejected · –')

  mock.timers.tick(60_000)
  await settle()
  assert.equal(issueRequests().length, 2)
  await worker.deactivate()
})

test('a Connection in backoff does not hold up the shown repo of another Connection (§12.5 item 1)', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-12-04T09:00:00Z') })
  sentry.set('GET /api/0/organizations/gone/', { detail: 'boom' }, { status: 503 })
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1')], { status: 200, headers: { 'X-Hits': '1' } })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200 })
  const other = { ...C1(), id: 'c2', name: 'Gone', orgSlug: 'gone' }
  const { host, worker } = await start({
    storage: { connections: [C1(), other] },
    secrets: { 'connection:c2:token': 'sntryu_2' }
  })

  mock.timers.tick(10 * 60_000)
  await until(() => (host.data().storage.connections as { status: string }[])[1]?.status === 'Unreachable')
  await settle()
  const before = issueRequests().length
  mock.timers.tick(60_000)
  await until(() => issueRequests().length === before + 2)
  assert.equal((await worker.request('inbox.get')).connection?.status, 'OK')
  await worker.deactivate()
})

test('switching the shown repo ends no Skip: only a poll covering its project does (§7.3 trigger 3, §12.5 item 7)', async () => {
  const WEB_PROJECT = '4512599999999999'
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1')], { status: 200 })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200 })
  const { host, worker } = await start({
    storage: {
      repos: {
        api: { mapping: { connectionId: 'c1', projectIds: [NODE], origin: 'manual' } },
        web: { mapping: { connectionId: 'c1', projectIds: [WEB_PROJECT], origin: 'manual' } }
      }
    }
  })
  await worker.request('inbox.skip', { issueId: '1' })

  // Another mapped repo gets focus; its poll covers only its own project and returns nothing.
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [], { status: 200 })
  await worker.emit('workspace.changed', { context: { workspaceId: 'web-1', branch: 'b', displayName: 'web-1', terminals: [] } })
  assert.equal((await worker.request('inbox.get')).shownRepo?.name, 'web')
  assert.deepEqual(Object.keys(host.data().storage.skips as object), ['c1:1'])

  // Back on api, issue 1 is still in its Inbox and still skipped.
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1')], { status: 200 })
  await worker.emit('workspace.changed', { context: { workspaceId: 'api-1', branch: 'b', displayName: 'api-1', terminals: [] } })
  const view = await worker.request('inbox.get')
  assert.deepEqual(view.inbox?.rows, [])
  assert.equal(view.skipped, 1)
  await worker.deactivate()
})

test('a shown repo marked Not using Sentry is no longer shown; the status bar goes back to – (§6.1, §6.7)', async () => {
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1')], { status: 200, headers: { 'X-Hits': '1' } })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200 })
  const { host, worker } = await start()
  assert.equal(lastStatusBar(host)?.text, '1')

  assert.deepEqual(await worker.request('repos.markNotUsingSentry', { projectId: 'api' }), { ok: true })
  assert.equal((await worker.request('inbox.get')).shownRepo, null)
  assert.equal(lastStatusBar(host)?.text, '–')
  await worker.deactivate()
})

test('a focused repo that gets a Repo mapping becomes the shown repo and is polled (§6.1)', async () => {
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1')], { status: 200, headers: { 'X-Hits': '1' } })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200 })
  const { worker } = await start({ storage: { repos: {} } })
  assert.equal((await worker.request('inbox.get')).shownRepo, null)

  await worker.request('repos.map', { projectId: 'api', connectionId: 'c1', projectIds: [NODE] })
  const view = await worker.request('inbox.get')
  assert.equal(view.shownRepo?.name, 'api')
  assert.deepEqual(view.inbox?.rows.map((row) => row.id), ['1'])
  await worker.deactivate()
})

test('a skipped project whose retry fails with a 5xx stays skipped; the rest of the round still counts (§6.5)', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-12-04T09:00:00Z') })
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1')], { status: 200, headers: { 'X-Hits': '1' } })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200 })
  sentry.set(`${ISSUES}?project=${NODE_M4}`, { detail: 'You do not have permission' }, { status: 403 })
  const { worker } = await start({ projectIds: [NODE, NODE_M4] })
  const firstUpdate = (await worker.request('inbox.get')).updatedAt

  sentry.set(`${ISSUES}?project=${NODE_M4}`, { detail: 'boom' }, { status: 502 })
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [issue('1'), issue('2')], { status: 200, headers: { 'X-Hits': '2' } })
  mock.timers.tick(60_000)
  await settle()
  const view = await worker.request('inbox.refresh')
  assert.deepEqual(view.inbox?.rows.map((row) => row.id).sort(), ['1', '2'])
  assert.notEqual(view.updatedAt, firstUpdate)
  assert.equal(view.noAccess, false)
  await worker.deactivate()
})

test('a 429 on the All tab says how long to wait, and never shortens the wait (§6.5)', async () => {
  const now = Date.parse('2026-12-04T09:00:00Z')
  mock.timers.enable({ apis: ['setInterval', 'Date'], now })
  sentry.set(`${ISSUES}?query=${INBOX_QUERY}`, [], { status: 200 })
  sentry.set(`${ISSUES}?query=${MINE_QUERY}`, [], { status: 200 })
  sentry.set(`${ISSUES}?query=is:unresolved`, { detail: 'slow down' }, {
    status: 429,
    headers: { 'X-Sentry-Rate-Limit-Reset': String((now + 90_000) / 1000) }
  })
  const { worker } = await start()
  assert.deepEqual(await worker.request('inbox.all', {}), { ok: false, message: 'Sentry asks to wait 90 s before loading more' })

  sentry.set(`${ISSUES}?query=is:unresolved`, { detail: 'slow down' }, {
    status: 429,
    headers: { 'X-Sentry-Rate-Limit-Reset': String((now + 30_000) / 1000) }
  })
  assert.deepEqual(await worker.request('inbox.all', {}), { ok: false, message: 'Sentry asks to wait 90 s before loading more' })
  await worker.deactivate()
})

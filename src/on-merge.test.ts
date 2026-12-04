// Resolve on merge (spec §9) through the worker: real git repos for the merge, the fake Sentry for
// the run, and what the banner, Settings → Repos and the status bar show (§12.5 items 3 and 4).
import { rmSync } from 'node:fs'
import { mock } from 'node:test'
import { assert, test } from 'orca/testing'
import { gitRepo, sh } from '../test/git-fixture'
import { connection, issue, NODE, sentry, startWorker, until, useFakeSentry } from '../test/worker-harness'
import type { OnMergeRun } from './on-merge-run'

useFakeSentry()

const ORG_ISSUE = '/api/0/organizations/orcasen/issues'
const link = (issueId: string) => ({ connectionId: 'c1', issueId, shortId: `NODE-${issueId}`, projectId: NODE, linkedAt: 1, acknowledgedAt: null })

/** A Sentry issue's detail as the status re-check reads it. */
function detail(id: string, status = 'unresolved', fields: Record<string, unknown> = {}) {
  sentry.set(`GET /api/0/organizations/{org}/issues/${id}/`, { ...issue(id), status, ...fields })
}

/** Sentry answers the run's calls: a release exists, PUTs and comments go through. */
function sentryAccepts({ releases = [{ version: '1.0.0' }] }: { releases?: unknown[] } = {}) {
  sentry.set('GET /api/0/organizations/{org}/releases/', releases)
  sentry.set('PUT /api/0/organizations/{org}/issues/{id}/', {})
  sentry.set('POST /api/0/organizations/{org}/issues/{id}/comments/', { id: '1' }, { status: 201 })
}

/** Worktree api-1 on branch `fix`, with commits of its own, linked to `ids`; `merge` merges it on
 *  the remote first. */
function worktreeWithWork({ merge = true }: { merge?: boolean } = {}) {
  const g = gitRepo()
  const path = g.worktree('fix')
  const head = g.commit(path, 'a.txt', 'fixed\n')
  if (merge) g.mergeOnRemote('fix', 'squash')
  return { g, path, head }
}

type Git = ReturnType<typeof worktreeWithWork>

/** The worker with the repo `api` at the test repo and worktree api-1 linked to `ids`. */
function start({ g, path, head }: Git, { ids = ['1', '2'], repo = {}, storage = {} }: { ids?: string[]; repo?: Record<string, unknown>; storage?: Record<string, unknown> } = {}) {
  return startWorker({
    worktree: { path },
    results: {
      'project.list': { projects: [{ id: 'api', name: 'api', kind: 'git', hostId: 'local', path: g.repo }], truncated: false },
      'workspace.list': {
        workspaces: [{ id: 'api-1', kind: 'worktree', name: 'api-1', projectId: 'api', path, branch: 'fix', hostId: 'local' }],
        truncated: false
      }
    },
    storage: {
      repos: { api: { mapping: { connectionId: 'c1', projectIds: [NODE], origin: 'manual' }, ...repo } },
      'worktree:api-1': { links: ids.map(link), metadata: { repoId: 'api', path, branch: 'fix', headSha: head, baseAtLink: g.base } },
      ...storage
    }
  })
}

type Host = Awaited<ReturnType<typeof startWorker>>['host']
const record = (host: Host, id = 'api-1') => host.data().storage[`worktree:${id}`] as { links: unknown[]; metadata?: unknown; run?: OnMergeRun; removed?: true } | undefined
const runOf = (host: Host) => record(host)?.run
const writes = (from = 0) => sentry.requests.slice(from).filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}${r.body && typeof r.body === 'object' && 'text' in r.body ? ` ${String((r.body as { text: string }).text)}` : ''}`)
const statusBar = (host: Host) => host.callsOf('statusBar.update').at(-1) as { text: string; icon: string; tone: string }
/** Waits, in real time, until an async check holds. */
async function eventually(check: () => Promise<boolean>) {
  const deadline = performance.now() + 5_000
  while (performance.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.fail('it never happened')
}
/** Real time for git and HTTP to finish what a check started. */
const pause = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms))
const issuesOf = (run: OnMergeRun | undefined) => run?.issues.map(({ shortId, outcome, comment }) => ({ shortId, outcome, comment }))

test('a merge resolves the still-unresolved Linked issues in the next release, comments, and says so (§9.3, §9.4, §12.5 item 3)', async () => {
  const git = worktreeWithWork()
  detail('1')
  detail('2', 'resolved')
  detail('3', 'ignored')
  sentryAccepts()
  const { host, worker } = await start(git, { ids: ['1', '2', '3'] })
  await until(() => runOf(host)?.state === 'done')

  const sha = git.head.slice(0, 7)
  assert.deepEqual(writes(), [
    `PUT ${ORG_ISSUE}/1/`,
    `POST ${ORG_ISSUE}/1/comments/ Resolved by Orca on merge of \`fix\` (\`${sha}\`)`
  ])
  assert.deepEqual(sentry.requests.find((r) => r.method === 'PUT')!.body, { status: 'resolved', statusDetails: { inNextRelease: true } })
  assert.deepEqual(issuesOf(runOf(host)), [
    { shortId: 'NODE-1', outcome: 'next-release', comment: 'posted' },
    { shortId: 'NODE-2', outcome: 'skipped', comment: null },
    { shortId: 'NODE-3', outcome: 'skipped', comment: null }
  ])
  const [banner] = (await worker.request('inbox.get')).banners
  assert.deepEqual(banner, {
    worktreeId: 'api-1',
    repoId: 'api',
    title: `api-1 in api merged at ${sha}`,
    state: 'done',
    lines: ['Resolved in next release: NODE-1', 'Skipped NODE-2: already resolved', 'Skipped NODE-3: archived'],
    undo: true,
    change: true,
    dismiss: true
  })
  assert.deepEqual({ ...statusBar(host), tooltip: undefined }, { id: 'sentry', text: '1 resolved on merge · 3', icon: 'branch', tone: 'success', tooltip: undefined })
})

test('a worktree is merge-checked once: later checks start no second run (§9.8)', async () => {
  mock.timers.enable({ apis: ['setInterval'] })
  const git = worktreeWithWork()
  detail('1')
  sentryAccepts()
  const { host } = await start(git, { ids: ['1'] })
  await until(() => runOf(host)?.state === 'done')
  const before = writes().length
  // New work lands on the branch and is merged again.
  git.g.commit(git.path, 'b.txt', 'more\n')
  git.g.mergeOnRemote('fix', 'merge')
  mock.timers.tick(10 * 60_000)
  await pause()
  assert.equal(writes().length, before)
})

test('a worktree not merged yet gets no run, and its last-seen head SHA is saved (§9.2)', async () => {
  mock.timers.enable({ apis: ['setInterval'] })
  const git = worktreeWithWork({ merge: false })
  const { host } = await start(git, { ids: ['1'] })
  await pause()
  const later = git.g.commit(git.path, 'b.txt', 'more\n')
  mock.timers.tick(10 * 60_000)
  await until(() => (record(host)?.metadata as { headSha: string }).headSha === later)
  assert.equal(runOf(host), undefined)
})

test('a project with no release gets a plain resolve, and so does a 400 "No release data" (§9.4)', async () => {
  for (const how of ['no release', '400'] as const) {
    const git = worktreeWithWork()
    detail('1')
    sentryAccepts(how === 'no release' ? { releases: [] } : {})
    if (how === '400') sentry.fail('PUT /api/0/organizations/{org}/issues/{id}/', { status: 400, body: { detail: 'No release data present in the system.' } })
    const { host, worker } = await start(git, { ids: ['1'] })
    await until(() => runOf(host)?.state === 'done')
    const puts = sentry.requests.filter((r) => r.method === 'PUT').map((r) => r.body)
    assert.deepEqual(puts.at(-1), { status: 'resolved' }, how)
    assert.match(writes().at(-1)!, /, no release yet, resolved directly$/, how)
    assert.deepEqual((await worker.request('inbox.get')).banners[0]!.lines, ['No release yet, resolved directly: NODE-1'], how)
    await worker.deactivate()
  }
})

test('the Resolve action resolves without a release check (§9.4)', async () => {
  const git = worktreeWithWork()
  detail('1')
  sentryAccepts()
  const { host } = await start(git, { ids: ['1'], repo: { onMerge: 'resolve' } })
  await until(() => runOf(host)?.state === 'done')
  assert.equal(sentry.requests.some((r) => r.path.endsWith('/releases/')), false)
  assert.deepEqual(sentry.requests.find((r) => r.method === 'PUT')!.body, { status: 'resolved' })
})

test('Off records the merge as done, with no Sentry write, banner or signal (§9.3, §12.5 item 3)', async () => {
  const git = worktreeWithWork()
  detail('1')
  sentryAccepts()
  const { host, worker } = await start(git, { ids: ['1'], repo: { onMerge: 'off' } })
  await until(() => runOf(host)?.state === 'done')
  assert.deepEqual(runOf(host)!.issues, [])
  assert.equal(runOf(host)!.sha, git.head)
  assert.deepEqual(writes(), [])
  assert.equal(sentry.requests.some((r) => r.path.endsWith('/releases/')), false)
  assert.deepEqual((await worker.request('inbox.get')).banners, [])
  assert.equal(statusBar(host).icon, 'bug')
})

test('a failed run stays pending; the retry handles only the Sentry issues without an outcome (§9.7, §12.5 item 3)', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-12-04T09:00:00Z') })
  const git = worktreeWithWork()
  detail('1')
  detail('2')
  sentryAccepts()
  sentry.fail(`PUT ${ORG_ISSUE}/2/` as never, { status: 503 })
  const { host, worker } = await start(git, { ids: ['1', '2'] })
  await until(() => runOf(host)?.issues[0]?.comment === 'posted' && sentry.requests.some((r) => r.method === 'PUT' && r.path.endsWith('/2/')))
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(runOf(host)!.state, 'pending')
  assert.deepEqual(issuesOf(runOf(host)), [
    { shortId: 'NODE-1', outcome: 'next-release', comment: 'posted' },
    { shortId: 'NODE-2', outcome: null, comment: null }
  ])
  assert.equal(statusBar(host).text, 'On merge pending · 3')
  assert.equal((await worker.request('inbox.get')).banners[0]!.state, 'pending')

  const sent = sentry.requests.length
  // The 1 min backoff ends; the next poll tick retries.
  mock.timers.tick(60_000)
  await until(() => runOf(host)?.state === 'done')
  // The Linked poll reads both Sentry issues; the run's own calls are only about NODE-2.
  const retried = sentry.requests.slice(sent).filter((r) => r.method !== 'GET' || r.path.endsWith('/releases/'))
  assert.deepEqual(retried.map((r) => `${r.method} ${r.path}`), [
    'GET /api/0/organizations/orcasen/releases/',
    `PUT ${ORG_ISSUE}/2/`,
    `POST ${ORG_ISSUE}/2/comments/`
  ])
  assert.deepEqual(issuesOf(runOf(host))![1], { shortId: 'NODE-2', outcome: 'next-release', comment: 'posted' })
})

test('400, 403 and 404 are final per Sentry issue; a failed comment leaves the Sentry issue resolved (§9.4)', async () => {
  const git = worktreeWithWork()
  for (const id of ['1', '2', '3', '4']) detail(id)
  sentryAccepts()
  sentry.set(`PUT ${ORG_ISSUE}/1/` as never, { detail: 'Bad status' }, { status: 400 })
  sentry.set(`PUT ${ORG_ISSUE}/2/` as never, { detail: 'Forbidden' }, { status: 403 })
  sentry.set(`GET ${ORG_ISSUE}/3/` as never, { detail: 'Not found' }, { status: 404 })
  sentry.set(`POST ${ORG_ISSUE}/4/comments/` as never, { detail: 'Forbidden' }, { status: 403 })
  const { host, worker } = await start(git, { ids: ['1', '2', '3', '4'] })
  await until(() => runOf(host)?.state === 'done')
  assert.deepEqual((await worker.request('inbox.get')).banners[0]!.lines, [
    'Resolved in next release: NODE-4',
    'Skipped NODE-1: Sentry refused: Bad status',
    'Skipped NODE-2: Sentry refused: no access to this project',
    'Skipped NODE-3: Not found in Sentry',
    'NODE-4: comment not added: Sentry refused: no access to this project'
  ])
})

test('a Sentry issue merged into another is resolved as the survivor, once (§9.3)', async () => {
  for (const ids of [['1'], ['7', '1']]) {
    const from = sentry.requests.length
    const git = worktreeWithWork({ merge: false })
    detail('1')
    detail('7')
    sentryAccepts()
    const { host, worker } = await start(git, { ids })
    await pause()
    // Sentry merges NODE-1 into NODE-7 before the merge is found; the Linked poll hasn't seen it.
    detail('1', 'unresolved', { id: '7', shortId: 'NODE-7' })
    git.g.mergeOnRemote('fix', 'squash')
    await worker.emit('workspace.removed', { workspaceId: 'api-1', workspaceListId: 'api-1', kind: 'worktree', path: git.path })
    await until(() => runOf(host)?.state === 'done')
    assert.deepEqual(writes(from).filter((w) => w.startsWith('PUT')), [`PUT ${ORG_ISSUE}/7/`], ids.join())
    const lines = (await worker.request('inbox.get')).banners[0]!.lines
    assert.deepEqual(
      lines,
      ids.length === 1
        ? ['Resolved in next release: NODE-1 → merged into NODE-7']
        : ['Resolved in next release: NODE-7', 'Skipped NODE-1: merged into NODE-7, already in this run'],
      ids.join()
    )
    await worker.deactivate()
  }
})

test('Undo sets the resolved Sentry issues back; "Undone in Orca" only where the merge comment was posted (§9.5, §12.5 item 4)', async () => {
  const git = worktreeWithWork()
  detail('1')
  detail('2')
  sentryAccepts()
  sentry.set(`POST ${ORG_ISSUE}/2/comments/` as never, { detail: 'Forbidden' }, { status: 403 })
  const { host, worker } = await start(git, { ids: ['1', '2'] })
  await until(() => runOf(host)?.state === 'done')
  const before = writes().length

  assert.deepEqual(await worker.request('onMerge.undo', { worktreeId: 'api-1' }), { ok: true })
  assert.deepEqual(writes().slice(before), [`PUT ${ORG_ISSUE}/1/`, `POST ${ORG_ISSUE}/1/comments/ Undone in Orca`, `PUT ${ORG_ISSUE}/2/`])
  assert.deepEqual(sentry.requests.filter((r) => r.method === 'PUT').slice(-1)[0]!.body, { status: 'unresolved' })
  const [banner] = (await worker.request('inbox.get')).banners
  assert.deepEqual([banner!.state, banner!.lines, banner!.undo, banner!.dismiss], ['undone', ['Undone: 2 Sentry issues set back to unresolved'], false, true])
  // Issues set back don't count in signal 3 (§6.7).
  assert.equal(statusBar(host).text, 'On merge: nothing resolved · 3')

  assert.deepEqual(await worker.request('onMerge.dismiss', { worktreeId: 'api-1' }), { ok: true })
  assert.deepEqual((await worker.request('inbox.get')).banners, [])
  // The dismissed run still blocks a second run while the worktree exists (§9.8).
  assert.equal(runOf(host)!.dismissed, true)
})

test('Undo on a pending run cancels it: Sentry issues without an outcome are not touched (§9.5)', async () => {
  const git = worktreeWithWork()
  detail('1')
  detail('2')
  sentryAccepts()
  // Sentry is down at NODE-2's resolve, so the run waits with NODE-2 owed.
  sentry.fail(`PUT ${ORG_ISSUE}/2/` as never, { status: 503 })
  const { host, worker } = await start(git, { ids: ['1', '2'] })
  await until(() => runOf(host)?.issues[0]?.comment === 'posted' && sentry.requests.some((r) => r.method === 'PUT' && r.path === `${ORG_ISSUE}/2/`))
  await new Promise((resolve) => setTimeout(resolve, 200))
  const before = writes().length

  assert.deepEqual(await worker.request('onMerge.undo', { worktreeId: 'api-1' }), { ok: true })
  assert.deepEqual(writes().slice(before), [`PUT ${ORG_ISSUE}/1/`, `POST ${ORG_ISSUE}/1/comments/ Undone in Orca`])
  assert.deepEqual(
    runOf(host)!.issues.map((i) => [i.shortId, i.outcome, i.undo ?? null]),
    [['NODE-1', 'next-release', 'set-back'], ['NODE-2', 'cancelled', null]]
  )
  assert.equal(runOf(host)!.state, 'done')
  assert.equal(runOf(host)!.undo, 'done')
})

test('workspace.removed checks the worktree at once from its branch; a done run outlives its links until dismissed (§8.1, §9.6, §9.8)', async () => {
  const git = worktreeWithWork({ merge: false })
  detail('1')
  sentryAccepts()
  const { host, worker } = await start(git, { ids: ['1'] })
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(runOf(host), undefined)
  git.g.mergeOnRemote('fix', 'merge')
  rmSync(git.path, { recursive: true, force: true })

  await worker.emit('workspace.removed', { workspaceId: 'api-1', workspaceListId: 'api-1', kind: 'worktree', path: git.path })
  await until(() => runOf(host)?.state === 'done')
  assert.deepEqual(record(host), { links: [], run: runOf(host), removed: true })
  assert.equal(runOf(host)!.issues[0]!.outcome, 'next-release')
  assert.equal(runOf(host)!.worktreeName, 'fix')

  await worker.request('onMerge.dismiss', { worktreeId: 'api-1' })
  assert.equal(record(host), undefined)
})

test('Connection removal deletes its unfinished runs and keeps its done ones with a Dismiss-only banner (§4.4)', async () => {
  const git = worktreeWithWork()
  detail('1')
  sentryAccepts()
  // A pending run of a gone worktree under Connection c2, which is Rejected, so the run waits.
  const waiting: OnMergeRun = {
    state: 'pending',
    sha: 'a'.repeat(40),
    branch: 'old',
    action: 'next-release',
    connectionId: 'c2',
    projectId: 'web',
    worktreeName: 'old',
    repoName: 'web',
    foundAt: 1,
    issues: [{ issueId: '9', shortId: 'WEB-9', projectId: NODE, outcome: null, comment: null }],
    undo: null,
    dismissed: false,
    seen: true
  }
  const { host, worker } = await start(git, {
    ids: ['1'],
    storage: {
      connections: [connection(), connection({ id: 'c2', name: 'Other', status: 'Rejected' })],
      'worktree:gone-1': { links: [], run: waiting, removed: true }
    }
  })
  await until(() => runOf(host)?.state === 'done')
  assert.deepEqual(await worker.request('connections.removal', { id: 'c2' }), { repoMappings: 0, linkedIssues: 0, unfinishedOnMergeRuns: 1 })
  assert.deepEqual(await worker.request('connections.removal', { id: 'c1' }), { repoMappings: 1, linkedIssues: 1, unfinishedOnMergeRuns: 0 })

  await worker.request('connections.remove', { id: 'c2' })
  assert.equal(record(host, 'gone-1'), undefined)
  await worker.request('connections.remove', { id: 'c1' })
  const [banner] = (await worker.request('inbox.get')).banners
  assert.deepEqual([banner!.lines.at(-1), banner!.undo, banner!.change, banner!.dismiss], ['Connection removed', false, false, true])
  // The done run still blocks a second run on its worktree (§4.4).
  assert.deepEqual(record(host), { links: [], run: { ...runOf(host)!, connectionRemoved: true } })
})

test('opening the panel marks every run seen, which clears signal 3 (§6.7)', async () => {
  const git = worktreeWithWork()
  detail('1')
  sentryAccepts()
  const { host, worker } = await start(git, { ids: ['1'] })
  await until(() => runOf(host)?.state === 'done')
  assert.equal(statusBar(host).text, '1 resolved on merge · 3')
  await worker.request('panel.visible', { visible: true })
  assert.equal(statusBar(host).text, '3')
  // The banner stays until dismissed.
  assert.equal((await worker.request('inbox.get')).banners.length, 1)
})

test('the On-merge action is set per repo; Settings → Repos shows it on mapped repos (§9.1)', async () => {
  const git = worktreeWithWork({ merge: false })
  const { host, worker } = await start(git, { ids: [] })
  const row = async () => (await worker.request('repos.list')).repos.find((r) => r.projectId === 'api')!
  assert.equal((await row()).onMerge, 'next-release')
  assert.deepEqual(await worker.request('repos.setOnMerge', { projectId: 'api', action: 'off' }), { ok: true })
  assert.equal((await row()).onMerge, 'off')
  assert.deepEqual((host.data().storage.repos as Record<string, unknown>).api, {
    mapping: { connectionId: 'c1', projectIds: [NODE], origin: 'manual' },
    onMerge: 'off'
  })
  await worker.request('repos.setOnMerge', { projectId: 'api', action: 'next-release' })
  assert.equal(((host.data().storage.repos as Record<string, { onMerge?: string }>).api)!.onMerge, undefined)
})

test('after 3 failed fetches in a row Settings → Repos says so, until a fetch succeeds (§9.2 step 2, §5.3)', async () => {
  mock.timers.enable({ apis: ['setInterval'] })
  const git = worktreeWithWork({ merge: false })
  const remote = git.g.remote
  sh(git.g.repo, 'remote', 'set-url', 'origin', `${remote}-gone`)
  const { worker } = await start(git, { ids: ['1'] })
  const lines = async () => (await worker.request('repos.list')).repos.find((r) => r.projectId === 'api')!.lines
  // The check at start, then two more.
  for (const check of [1, 2]) {
    await pause()
    assert.deepEqual(await lines(), [], `after ${check}`)
    mock.timers.tick(10 * 60_000)
  }
  await eventually(async () => (await lines()).length > 0)
  assert.match((await lines())[0]!, /^Can't fetch origin: .*remote\.git-gone.*\. Merges may be detected late$/)
  sh(git.g.repo, 'remote', 'set-url', 'origin', remote)
  // The third check finishes before the fourth starts.
  await pause()
  mock.timers.tick(10 * 60_000)
  await eventually(async () => (await lines()).length === 0)
})

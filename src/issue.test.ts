// The Issue screen's worker side (spec §6.3, §6.5, §7.4) against the fake Sentry: the view built
// from the recorded issue detail and recommended event, triage writes and their Undo.
import { mock } from 'node:test'
import { assert, test } from 'orca/testing'
import { issue as issueRow, sentry, startWorker, useFakeSentry } from '../test/worker-harness'

useFakeSentry()

/** The recorded regressed Sentry issue, NODE-3 (test/fixtures/sentry/issue.json). */
const NODE_3 = '165637815'
const DETAIL = 'GET /api/0/organizations/{org}/issues/{id}/' as const
const detailRequests = () =>
  sentry.requests.filter((r) => r.method === 'GET' && r.path.startsWith(`/api/0/organizations/orcasen/issues/${NODE_3}/`))

test('the Issue screen shows the Sentry issue from its detail and recommended event (§6.3, §7.4)', async () => {
  const { worker } = await startWorker()
  const result = await worker.request('issue.get', { issueId: NODE_3 })
  assert.ok(result.ok)
  const { issue } = result

  assert.deepEqual(
    {
      id: issue.id,
      shortId: issue.shortId,
      title: issue.title,
      status: issue.status,
      substatus: issue.substatus,
      priority: issue.priority,
      permalink: issue.permalink,
      location: issue.location,
      events: issue.events,
      users: issue.users,
      release: issue.release
    },
    {
      id: NODE_3,
      shortId: 'NODE-3',
      title: 'Error: Payment provider timeout',
      status: 'unresolved',
      substatus: 'regressed',
      priority: 'high',
      permalink: 'https://orcasen.sentry.io/issues/165637815/',
      location: { file: 'src/checkout/pay.ts', line: 88 },
      events: 4,
      users: 2,
      release: 'verify@0.1.1'
    }
  )
  // Crash first.
  assert.deepEqual(issue.frames, [
    { file: 'src/checkout/pay.ts', line: 88, function: 'charge', inApp: true },
    { file: 'src/server.ts', line: 120, function: 'handle', inApp: true },
    { file: 'node:internal/process/task_queues', line: 95, function: 'processTicksAndRejections', inApp: false }
  ])
  // Oldest first, ending with the error.
  assert.deepEqual(issue.steps, [
    { time: '2026-12-03T22:12:29.508000Z', type: 'http', what: 'GET /api/charge' },
    { time: '2026-12-03T22:12:34.508000Z', type: 'error', what: 'Error: Payment provider timeout' }
  ])
  assert.deepEqual(
    issue.info.map((group) => group.title),
    ['History', 'Where', 'Tags', 'Ownership']
  )
  assert.deepEqual(issue.info[2]?.items.find((item) => item.label === 'release'), { label: 'release', value: 'verify@0.1.1' })
  assert.deepEqual(issue.info[3]?.items, [{ label: 'Assigned to', value: 'Unassigned' }])
  // Newest first; only first seen, resolved, regressed, assigned and comments.
  assert.deepEqual(
    issue.activity.map(({ kind, text }) => [kind, text]),
    [
      ['resolved', 'Resolved in verify@0.1.1'],
      ['resolved', 'Resolved in the next release'],
      ['first seen', 'First seen']
    ]
  )
  assert.deepEqual(issue.source, { kind: 'worktree', worktree: { id: 'api-1', name: 'api-1' } })
  await worker.deactivate()
})

test('the detail and event are reused for 30 s (§6.3)', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-12-04T09:00:00Z') })
  const { worker } = await startWorker()
  await worker.request('issue.get', { issueId: NODE_3 })
  assert.equal(detailRequests().length, 2)

  mock.timers.tick(29_000)
  await worker.request('issue.get', { issueId: NODE_3 })
  assert.equal(detailRequests().length, 2)

  mock.timers.tick(1_000)
  await worker.request('issue.get', { issueId: NODE_3 })
  assert.equal(detailRequests().length, 4)
  await worker.deactivate()
})

test("a Sentry issue outside the shown repo's projects is refused (§7.4 target repo)", async () => {
  sentry.set(DETAIL, { id: '7', project: { id: '1', slug: 'other' } })
  const { worker } = await startWorker()
  assert.deepEqual(await worker.request('issue.get', { issueId: '7' }), {
    ok: false,
    message: "This Sentry issue isn't in api's Sentry projects"
  })
  await worker.deactivate()
})

const PUT = 'PUT /api/0/organizations/{org}/issues/{id}/' as const
const puts = () => sentry.requests.filter((r) => r.method === 'PUT').map((r) => r.body)

/** NODE-3's detail with these fields changed. */
async function scriptDetail(fields: Record<string, unknown>) {
  const { readFile } = await import('node:fs/promises')
  const recorded = JSON.parse(await readFile(new URL('../test/fixtures/sentry/issue.json', import.meta.url), 'utf8'))
  sentry.set(DETAIL, { ...recorded.body, ...fields })
}

test('Undo of Resolve and Archive writes back the prior status, substatus and statusDetails (§7.4, §12.5 item 4)', async () => {
  sentry.set(PUT, {})
  const priors = [
    { fields: { status: 'unresolved', substatus: 'regressed', statusDetails: {} }, undo: { status: 'unresolved' } },
    {
      fields: { status: 'ignored', substatus: 'archived_until_condition_met', statusDetails: { ignoreCount: 10 } },
      undo: { status: 'ignored', substatus: 'archived_until_condition_met', statusDetails: { ignoreCount: 10 } }
    },
    {
      fields: { status: 'resolved', substatus: null, statusDetails: { inRelease: 'verify@0.1.1', actor: { id: '1' } } },
      undo: { status: 'resolved', statusDetails: { inRelease: 'verify@0.1.1' } }
    },
    {
      // Archived for an hour: Sentry reads `ignoreUntil` but writes `ignoreDuration` in minutes.
      fields: {
        status: 'ignored',
        substatus: 'archived_until_condition_met',
        statusDetails: { ignoreUntil: new Date(Date.now() + 60 * 60_000).toISOString(), actor: { id: '1' } }
      },
      undo: { status: 'ignored', substatus: 'archived_until_condition_met', statusDetails: { ignoreDuration: 60 } }
    }
  ]
  for (const [i, { fields, undo }] of priors.entries()) {
    await scriptDetail(fields)
    const { worker } = await startWorker()
    const action = i % 2 === 0 ? 'resolve' : 'archive'
    const acted = await worker.request('issue.act', { issueId: NODE_3, action })
    assert.ok(acted.ok)
    assert.equal(acted.feedback.message, `${action === 'resolve' ? 'Resolved' : 'Archived'} NODE-3`)
    assert.deepEqual(await worker.request('issue.undo', { feedbackId: acted.feedback.id }), { ok: true })
    assert.deepEqual(puts().slice(-2), [
      action === 'resolve' ? { status: 'resolved' } : { status: 'ignored', substatus: 'archived_until_escalating' },
      undo
    ])
    await worker.deactivate()
  }
})

test("Take assigns the Connection's user; Undo restores the previous assignee or unassigned (§7.4)", async () => {
  sentry.set(PUT, {})
  for (const [assignedTo, restored] of [
    [{ type: 'team', id: '7', name: 'Payments' }, 'team:7'],
    [null, '']
  ] as const) {
    await scriptDetail({ assignedTo })
    const { worker } = await startWorker()
    const acted = await worker.request('issue.act', { issueId: NODE_3, action: 'take' })
    assert.ok(acted.ok)
    assert.equal(acted.feedback.message, 'Assigned NODE-3 to you')
    await worker.request('issue.undo', { feedbackId: acted.feedback.id })
    assert.deepEqual(puts().slice(-2), [{ assignedTo: 'user:5244445' }, { assignedTo: restored }])
    await worker.deactivate()
  }
})

test('Take moves the Sentry issue from the Inbox to Mine at once; Undo moves it back (§6.3, §7.4)', async () => {
  sentry.set(PUT, {})
  const ISSUES = 'GET /api/0/organizations/{org}/issues/'
  sentry.set(`${ISSUES}?query=is:unresolved is:unassigned substatus:[new,regressed,escalating]`, [{ ...issueRow(NODE_3) }], { status: 200 })
  sentry.set(`${ISSUES}?query=is:unresolved assigned:me`, [], { status: 200 })
  const { worker } = await startWorker()
  const lists = async () => {
    const view = await worker.request('inbox.get')
    return { inbox: view.inbox?.rows.map((row) => row.id), mine: view.mine?.rows.map((row) => row.id) }
  }
  assert.deepEqual(await lists(), { inbox: [NODE_3], mine: [] })

  const acted = await worker.request('issue.act', { issueId: NODE_3, action: 'take' })
  assert.ok(acted.ok)
  assert.deepEqual(await lists(), { inbox: [], mine: [NODE_3] })
  await worker.request('issue.undo', { feedbackId: acted.feedback.id })
  assert.deepEqual(await lists(), { inbox: [NODE_3], mine: [] })
  await worker.deactivate()
})

test('Resolve takes the Sentry issue out of the Inbox at once (§6.3, §7.4)', async () => {
  sentry.set(PUT, {})
  sentry.set('GET /api/0/organizations/{org}/issues/', [{ ...issueRow(NODE_3) }], { status: 200 })
  const { worker } = await startWorker()
  assert.deepEqual((await worker.request('inbox.get')).inbox?.rows.map((row) => row.id), [NODE_3])

  await worker.request('issue.act', { issueId: NODE_3, action: 'resolve' })
  assert.deepEqual((await worker.request('inbox.get')).inbox?.rows, [])
  assert.ok(worker.posts.some(({ event }) => event === 'inbox.changed'))
  await worker.deactivate()
})

test('Skip hides the Sentry issue from the Inbox; Undo brings it back (§7.3, §7.4)', async () => {
  sentry.set('GET /api/0/organizations/{org}/issues/', [{ ...issueRow(NODE_3) }], { status: 200 })
  const { worker } = await startWorker()
  const acted = await worker.request('issue.act', { issueId: NODE_3, action: 'skip' })
  assert.ok(acted.ok)
  assert.equal(acted.feedback.message, 'Skipped NODE-3')
  assert.equal((await worker.request('inbox.get')).skipped, 1)

  assert.deepEqual(await worker.request('issue.undo', { feedbackId: acted.feedback.id }), { ok: true })
  const view = await worker.request('inbox.get')
  assert.equal(view.skipped, 0)
  assert.deepEqual(view.inbox?.rows.map((row) => row.id), [NODE_3])
  assert.equal(puts().length, 0)
  await worker.deactivate()
})

test('a comment is posted; its Undo deletes it (§7.4 Activity, §14 item 6)', async () => {
  // Sentry's 201 answer is the new note activity.
  sentry.set('POST /api/0/organizations/{org}/issues/{id}/comments/', { id: '9001', type: 'note', data: { text: 'Looking' } }, { status: 201 })
  sentry.set('DELETE /api/0/organizations/{org}/issues/{id}/comments/{id}/', undefined, { status: 204 })
  const { worker } = await startWorker()
  const posted = await worker.request('issue.comment', { issueId: NODE_3, text: 'Looking' })
  assert.ok(posted.ok)
  assert.equal(posted.feedback.message, 'Comment posted')
  const post = sentry.requests.find((r) => r.method === 'POST')
  assert.equal(post?.path, `/api/0/organizations/orcasen/issues/${NODE_3}/comments/`)
  assert.deepEqual(post?.body, { text: 'Looking' })

  assert.deepEqual(await worker.request('issue.undo', { feedbackId: posted.feedback.id }), { ok: true })
  assert.equal(sentry.requests.at(-1)?.method, 'DELETE')
  assert.equal(sentry.requests.at(-1)?.path, `/api/0/organizations/orcasen/issues/${NODE_3}/comments/9001/`)
  await worker.deactivate()
})

test('a failed Undo says why and can be retried (§7.4 item 6)', async () => {
  sentry.set(PUT, {})
  const { worker } = await startWorker()
  const acted = await worker.request('issue.act', { issueId: NODE_3, action: 'resolve' })
  assert.ok(acted.ok)
  sentry.fail(PUT, { status: 502, body: { detail: 'boom' } })
  assert.deepEqual(await worker.request('issue.undo', { feedbackId: acted.feedback.id }), {
    ok: false,
    message: "Couldn't undo: Sentry answered 502"
  })
  assert.deepEqual(await worker.request('issue.undo', { feedbackId: acted.feedback.id }), { ok: true })
  assert.deepEqual(puts(), [{ status: 'resolved' }, { status: 'unresolved' }, { status: 'unresolved' }])
  await worker.deactivate()
})

test('a 403 on a write is refused with no Undo; the Connection stays OK (§6.5)', async () => {
  sentry.set(PUT, { detail: 'You do not have permission' }, { status: 403 })
  const { host, worker } = await startWorker()
  assert.deepEqual(await worker.request('issue.act', { issueId: NODE_3, action: 'archive' }), {
    ok: false,
    message: 'Sentry refused this: no access to this project'
  })
  assert.equal((host.data().storage.connections as { status: string }[])[0]?.status, 'OK')
  await worker.deactivate()
})

/** A worktree on disk with src/checkout/pay.ts holding lines "line 1" … "line 100". */
async function worktreeOnDisk() {
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = await mkdtemp(join(tmpdir(), 'worktree-'))
  await mkdir(join(root, 'src/checkout'), { recursive: true })
  await writeFile(join(root, 'src/checkout/pay.ts'), Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n'))
  return root
}

test("the Trace source view reads around the frame's line from the shown worktree; the file button opens it (§7.4)", async () => {
  const root = await worktreeOnDisk()
  const { host, worker } = await startWorker({ worktree: { path: root } })

  const source = await worker.request('issue.source', { issueId: NODE_3, file: 'src/checkout/pay.ts', line: 88 })
  assert.ok(source.ok)
  assert.deepEqual(source.lines.map((l) => l.number), [83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93])
  assert.equal(source.lines[5]?.text, 'line 88')

  assert.deepEqual(await worker.request('issue.openFile', { issueId: NODE_3, file: 'src/checkout/pay.ts' }), { ok: true })
  assert.deepEqual(host.callsOf('editor.open'), [{ workspaceId: 'api-1', path: 'src/checkout/pay.ts' }])
  assert.deepEqual(worker.refusals, [])

  // Nothing outside the worktree, and a file that isn't there says so.
  assert.deepEqual(await worker.request('issue.source', { issueId: NODE_3, file: '../../etc/passwd', line: 1 }), {
    ok: false,
    message: "../../etc/passwd isn't in this worktree"
  })
  // A symlink that leads out of the worktree is outside it too.
  const { mkdtemp, symlink, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const outside = join(await mkdtemp(join(tmpdir(), 'outside-')), 'secret.txt')
  await writeFile(outside, 'secret')
  await symlink(outside, join(root, 'src/leak.ts'))
  assert.deepEqual(await worker.request('issue.source', { issueId: NODE_3, file: 'src/leak.ts', line: 1 }), {
    ok: false,
    message: "src/leak.ts isn't in this worktree"
  })
  assert.deepEqual(await worker.request('issue.openFile', { issueId: NODE_3, file: 'src/gone.ts' }), {
    ok: false,
    message: "src/gone.ts isn't in this worktree"
  })
  await worker.deactivate()
})

test('a shown worktree on a remote host has no source (§7.4)', async () => {
  const { worker } = await startWorker({ worktree: { hostId: 'ssh-box' } })
  const result = await worker.request('issue.get', { issueId: NODE_3 })
  assert.ok(result.ok)
  assert.deepEqual(result.issue.source, { kind: 'remote host', worktree: { id: 'api-1', name: 'api-1' } })
  assert.equal((await worker.request('issue.source', { issueId: NODE_3, file: 'src/checkout/pay.ts', line: 88 })).ok, false)
  await worker.deactivate()
})

test('a Regression names the release it came back in and the one it was resolved in (§7.4 item 5)', async () => {
  await scriptDetail({
    activity: [
      { id: '2', type: 'set_regression', data: { version: 'verify@0.1.2', resolved_in_version: 'verify@0.1.1' }, user: null, dateCreated: '2026-12-03T23:00:00Z' },
      { id: '1', type: 'set_regression', data: { version: 'verify@0.1.0' }, user: null, dateCreated: '2026-12-02T23:00:00Z' }
    ]
  })
  const { worker } = await startWorker()
  const result = await worker.request('issue.get', { issueId: NODE_3 })
  assert.ok(result.ok)
  assert.deepEqual(result.issue.regression, { cameBackIn: 'verify@0.1.2', resolvedIn: 'verify@0.1.1' })
  assert.deepEqual(result.issue.activity.map((a) => a.text), ['Regressed in verify@0.1.2', 'Regressed in verify@0.1.0'])
  await worker.deactivate()
})

test('with no shown worktree, the source view asks to open one in the repo (§7.4)', async () => {
  const { worker } = await startWorker()
  await worker.emit('workspace.removed', { workspaceId: 'api-1', kind: 'worktree', path: '/w' })
  const result = await worker.request('issue.get', { issueId: NODE_3 })
  assert.ok(result.ok)
  assert.deepEqual(result.issue.source, { kind: 'no worktree', repo: 'api' })
  await worker.deactivate()
})

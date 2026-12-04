// The agent tools through the worker's socket (spec §10.1–§10.6, §12.4): a stand-in proxy talks to
// the real worker over its 0600 socket, and the worker to the fake Sentry.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { MISMATCH, PLUGIN_VERSION, PROTOCOL } from './agent-protocol'
import { rendezvousDir } from './agent-socket'
import { agentPeer } from '../test/agent-peer'
import { connection, NODE, sentry, startWorker, useFakeSentry } from '../test/worker-harness'

useFakeSentry()

/** The recorded regressed Sentry issue NODE-3 (test/fixtures/sentry/issue.json). */
const NODE_3 = '165637815'
const lastPost = () => sentry.requests.filter((r) => r.method === 'POST').at(-1)

test('the worker listens on a 0600 socket in a 0700 rendezvous directory, says so beside it, and removes both when it stops (§10.1)', async () => {
  const { worker } = await startWorker()
  const dir = rendezvousDir()
  assert.equal(dir, join(process.env.HOME!, '.sentry-for-orca', 'run'))
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  assert.equal(statSync(join(dir, `w-${process.pid}.sock`)).mode & 0o777, 0o600)
  const info = JSON.parse(readFileSync(join(dir, `w-${process.pid}.json`), 'utf8'))
  assert.deepEqual([info.pid, info.protocol, typeof info.startedAt], [process.pid, PROTOCOL, 'number'])

  const peer = await agentPeer({ protocol: null })
  assert.deepEqual(await peer.ask({ op: 'hello', protocol: PROTOCOL }), { id: 1, op: 'hello', protocol: PROTOCOL, plugin: PLUGIN_VERSION, pid: process.pid })
  peer.close()
  await worker.deactivate()
  assert.equal(existsSync(join(dir, `w-${process.pid}.sock`)), false)
  assert.equal(existsSync(join(dir, `w-${process.pid}.json`)), false)
})

test('a proxy of another protocol gets the restart message for every tool (§10.6, §12.5 item 9)', async () => {
  await startWorker()
  const peer = await agentPeer({ protocol: PROTOCOL + 1 })
  assert.deepEqual(await peer.call('sentry_status'), { id: 2, op: 'call', text: MISMATCH, isError: true })
  peer.close()
})

test('the worker knows a cwd inside one of its worktrees, the longest path winning (§10.1)', async () => {
  await startWorker({ results: { 'workspace.list': { workspaces: [
    { id: 'api-1', kind: 'worktree', name: 'api-1', projectId: 'api', path: '/w', branch: 'b', hostId: 'local' },
    { id: 'api-n', kind: 'worktree', name: 'api-n', projectId: 'api', path: '/w/nested', branch: 'n', hostId: 'local' }
  ], truncated: false } } })
  const peer = await agentPeer()
  assert.deepEqual(await peer.ask({ op: 'knows', cwd: '/w/src/deep' }), { id: 2, op: 'knows', knows: true })
  assert.deepEqual(await peer.ask({ op: 'knows', cwd: '/wx' }), { id: 3, op: 'knows', knows: false })
  const status = await peer.call('sentry_status', {}, { cwd: '/w/nested/x' })
  assert.match(status.text, /Worktree api-n in repo api/)
  peer.close()
})

test('sentry_status names the instance and how it was picked, the worktree and its Repo mapping, each Connection, and the versions; never a token (§10.3)', async () => {
  await startWorker()
  const peer = await agentPeer()
  const { text, isError } = await peer.call('sentry_status', {}, { picked: 'the most recently started' })
  assert.equal(isError, false)
  assert.match(text, new RegExp(`pid ${process.pid}.*picked because it is the most recently started`))
  assert.match(text, /Worktree api-1 in repo api: mapped to orcasen/)
  assert.match(text, /- OrcaSen: org `orcasen`, OK/)
  assert.match(text, new RegExp(`Plugin ${PLUGIN_VERSION}, protocol ${PROTOCOL}`))
  assert.ok(!text.includes('sntryu_'))
  const outside = await peer.call('sentry_status', {}, { cwd: '/home/me' })
  assert.match(outside.text, /No worktree/)
  peer.close()
})

test('get_issue by short id: the summary, the exception, in-app frames first with system frames counted, breadcrumbs and tags (§10.3, §10.4)', async () => {
  await startWorker()
  const peer = await agentPeer()
  const { text, isError } = await peer.call('get_issue', { issue: 'NODE-3' })
  assert.equal(isError, false)
  assert.ok(text.startsWith('- **NODE-3** (165637815) Error: Payment provider timeout: `charge(src/checkout/pay.ts)`\n  unresolved · regressed · high · 4 events · 2 users'))
  assert.ok(text.includes('https://orcasen.sentry.io/issues/165637815/'))
  assert.ok(text.includes('## Exception\n\nError: Payment provider timeout'))
  assert.ok(text.includes('## Stack trace\n\n- `src/checkout/pay.ts:88` in charge\n- `src/server.ts:120` in handle'))
  assert.ok(text.includes('1 system frames hidden; pass `full_stacktrace: true` for all frames.'))
  assert.ok(text.includes('## Breadcrumbs'))
  assert.ok(text.includes('## Tags\n\n- environment: verify'))

  const full = await peer.call('get_issue', { issue: 'NODE-3', full_stacktrace: true })
  assert.ok(full.text.includes('- `node:internal/process/task_queues:95` in processTicksAndRejections (system)'))
  peer.close()
})

test('a frame takes its repo path from Sentry\'s stacktrace-link code mapping (§10.3)', async () => {
  await startWorker()
  sentry.set('GET /api/0/projects/{org}/{proj}/stacktrace-link/?file=src/checkout/pay.ts', { config: { stackRoot: 'src/', sourceRoot: 'services/api/src/' } })
  const peer = await agentPeer()
  const { text } = await peer.call('get_issue', { issue: NODE_3 })
  assert.ok(text.includes('- `services/api/src/checkout/pay.ts:88` in charge'))
  peer.close()
})

test('a Sentry issue URL picks its Connection by org subdomain or /organizations/<slug>/ path, and its /events/<id>/ is the event (§10.2)', async () => {
  await startWorker()
  sentry.set('GET /api/0/organizations/orcasen/issues/165637815/events/abc123/', { eventID: 'abc123', dateCreated: '2026-12-03T22:00:00Z', entries: [], tags: [] })
  const peer = await agentPeer()
  const subdomain = await peer.call('get_issue', { issue: 'https://orcasen.sentry.io/issues/165637815/events/abc123/?project=1' })
  assert.match(subdomain.text, /Event abc123 \(abc123\)/)
  const path = await peer.call('get_issue', { issue: 'https://de.sentry.io/organizations/orcasen/issues/165637815/', org: 'sentry.io/orcasen' })
  assert.equal(path.isError, false)
  assert.deepEqual(await peer.call('get_issue', { issue: 'https://acme.example.com/issues/1/' }).then((a) => [a.text, a.isError]), ['Sentry for Orca supports sentry.io only', true])
  const contradicts = await peer.call('get_issue', { issue: 'https://orcasen.sentry.io/issues/1/', org: 'acme' })
  assert.match(contradicts.text, /contradicts the URL's org orcasen/)
  const unknown = await peer.call('get_issue', { issue: 'https://acme.sentry.io/issues/1/' })
  assert.equal(unknown.text, 'No Connection for org `acme`; add it in Orca → Sentry → Settings → Connections')
  peer.close()
})

test('with several Connections and no Repo mapping, a bare id needs `org`; the same org twice is an error naming both (§10.2)', async () => {
  const second = connection({ id: 'c2', name: 'Other', orgSlug: 'other' })
  await startWorker({ storage: { connections: [connection(), second] }, secrets: { 'connection:c2:token': 'sntryu_two' } })
  const peer = await agentPeer()
  const bare = await peer.call('get_issue', { issue: 'NODE-3' }, { cwd: '/home/me' })
  assert.equal(bare.isError, true)
  assert.match(bare.text, /several Connections: OrcaSen \(`orcasen`\), Other \(`other`\)\. Pass `org`, or a full Sentry issue URL/)
  assert.equal((await peer.call('get_issue', { issue: 'NODE-3', org: 'https://other' }, { cwd: '/home/me' })).isError, false)
  peer.close()
})

test('Sentry\'s failures come back as plain isError text: not found, no access, rate-limited, rejected (§10.5)', async () => {
  await startWorker()
  const peer = await agentPeer()
  sentry.fail('GET /api/0/organizations/{org}/issues/{id}/', { status: 404 })
  assert.deepEqual(await peer.call('get_issue', { issue: 'NODE-77' }).then((a) => [a.text, a.isError]), ['Sentry issue NODE-77 not found in orcasen', true])
  sentry.fail('GET /api/0/organizations/{org}/issues/{id}/', { status: 403 })
  assert.equal((await peer.call('get_issue', { issue: 'NODE-78' })).text, 'Sentry refused this: no access to this project')
  const reset = Math.floor(Date.now() / 1000) + 30
  sentry.fail('GET /api/0/organizations/{org}/issues/{id}/', { status: 429, headers: { 'X-Sentry-Rate-Limit-Reset': String(reset) } })
  assert.match((await peer.call('get_issue', { issue: 'NODE-79' })).text, /^Sentry is rate-limiting OrcaSen; try again in (29|30|31) s$/)
  assert.match((await peer.call('get_issue', { issue: 'bad issue!' })).text, /isn't a Sentry issue/)
  peer.close()
})

test('a Rejected Connection is named in the error (§10.5)', async () => {
  await startWorker({ storage: { connections: [connection({ status: 'Rejected' })] } })
  const peer = await agentPeer()
  const { text, isError } = await peer.call('get_issue', { issue: 'NODE-3' })
  assert.deepEqual([text, isError], ['Sentry rejected the token of Connection OrcaSen; replace it in Orca → Sentry → Settings → Connections', true])
  peer.close()
})

test('search_issues: the worktree\'s Repo mapping, Sentry\'s sort, up to 25 summaries under a header (§10.3)', async () => {
  await startWorker()
  const peer = await agentPeer()
  const { text, isError } = await peer.call('search_issues', { query: 'is:unresolved level:error', sort: 'events' })
  assert.equal(isError, false)
  const sent = sentry.requests.filter((r) => r.path === '/api/0/organizations/orcasen/issues/').at(-1)!
  assert.deepEqual([sent.query.project, sent.query.query, sent.query.sort, sent.query.limit], [NODE, 'is:unresolved level:error', 'freq', '25'])
  assert.match(text, /^3 of 3 in orcasen \/ .+ · sort events\n\n- \*\*NODE-M4-1\*\*/)

  const all = await peer.call('search_issues', { org: 'orcasen' })
  assert.match(all.text, /in orcasen \/ all projects · sort last_seen/)
  assert.equal(sentry.requests.at(-1)!.query.project, '-1')
  assert.deepEqual(await peer.call('search_issues', { sort: 'newest' }).then((a) => [a.text, a.isError]), ['`sort` must be one of last_seen, first_seen, events, users', true])
  peer.close()
})

test('search_issues without `org` on a repo marked Not using Sentry gives that repo\'s error (§10.3, §10.5)', async () => {
  await startWorker({ storage: { repos: { api: { notUsingSentry: true } } } })
  const peer = await agentPeer()
  const { text, isError } = await peer.call('search_issues')
  assert.deepEqual([text, isError], ['api is marked Not using Sentry in Orca; pass `org` to search an org', true])
  peer.close()
})

test('list_events: newest first, one page, and how to get more (§10.3)', async () => {
  await startWorker()
  sentry.set('GET /api/0/organizations/{org}/issues/{id}/events/', [
    { id: 'e2', eventID: 'e2', dateCreated: '2026-12-03T22:12:00Z', tags: [{ key: 'release', value: 'verify@0.1.1' }, { key: 'environment', value: 'verify' }] },
    { id: 'e1', eventID: 'e1', dateCreated: '2026-12-03T21:00:00Z', tags: [] }
  ])
  const peer = await agentPeer()
  const { text } = await peer.call('list_events', { issue: 'NODE-3', limit: 2 })
  assert.equal(sentry.requests.at(-1)!.query.per_page, '2')
  assert.ok(text.includes('newest first:\nhttps://orcasen.sentry.io/issues/165637815/\n\n- e2 · 2026-12-03T22:12:00Z · release verify@0.1.1 · verify\n- e1 · 2026-12-03T21:00:00Z'))
  assert.ok(text.endsWith('2 of 4 events; pass `limit` up to 100, or use `get_issue` with `event`.'))
  assert.equal((await peer.call('list_events', { issue: 'NODE-3', limit: 101 })).text, '`limit` must be a whole number from 1 to 100')
  peer.close()
})

test('link_issue links to this worktree under §8.1; again it is a no-op success; linked_issues lists it with when it was linked (§10.3, §10.4)', async () => {
  const { host } = await startWorker()
  sentry.set('GET /api/0/organizations/{org}/issues/?group=165637815', [JSON.parse(readFileSync(new URL('../test/fixtures/sentry/issue.json', import.meta.url), 'utf8')).body])
  const peer = await agentPeer()
  assert.deepEqual(await peer.call('link_issue', { issue: 'NODE-3' }).then((a) => [a.text, a.isError]), [
    'Linked NODE-3 (165637815) to api-1\nhttps://orcasen.sentry.io/issues/165637815/',
    false
  ])
  const record = host.data().storage['worktree:api-1'] as { links: { issueId: string; shortId: string }[] }
  assert.deepEqual(record.links.map((l) => [l.issueId, l.shortId]), [[NODE_3, 'NODE-3']])
  assert.equal((await peer.call('link_issue', { issue: NODE_3 })).text, 'NODE-3 was already linked to this worktree')

  const { text } = await peer.call('linked_issues')
  assert.ok(text.startsWith('1 Linked issue in api-1:\n\n- **NODE-3** (165637815) Error: Payment provider timeout'))
  assert.match(text, /\n {2}linked 0m ago$/)
  peer.close()
})

test('linked_issues shows a Sentry issue it can\'t fetch with its stored short id and why (§10.4)', async () => {
  const link = { connectionId: 'c1', issueId: '9', shortId: 'NODE-9', projectId: NODE, linkedAt: Date.now() - 3 * 86_400_000, acknowledgedAt: null }
  // Not the fixture detail, which would answer as NODE-3 and merge the link into it (§6.2).
  sentry.set('GET /api/0/organizations/{org}/issues/9/', { detail: 'not found' }, { status: 404 })
  sentry.set('GET /api/0/organizations/{org}/issues/?group=9', [], { status: 502 })
  await startWorker({ storage: { 'worktree:api-1': { links: [link] } } })
  const peer = await agentPeer()
  const { text, isError } = await peer.call('linked_issues')
  assert.equal(isError, false)
  assert.match(text, /- \*\*NODE-9\*\* \(9\) in project .+: details unavailable: Sentry answered 502\n {2}linked 3d ago/)
  peer.close()
})

test('link_issue refuses a Sentry issue outside the repo\'s own Repo mapping; worktree-only tools refuse outside a worktree (§8.1, §10.5)', async () => {
  await startWorker({ projectIds: ['4512542308237392'] })
  const peer = await agentPeer()
  const outside = await peer.call('link_issue', { issue: 'NODE-3' })
  assert.deepEqual([outside.text, outside.isError], ["NODE-3 isn't in api's Sentry projects; only Sentry issues from its own Repo mapping can be linked", true])
  for (const tool of ['linked_issues', 'link_issue', 'unlink_issue']) {
    const { text, isError } = await peer.call(tool, { issue: 'NODE-3' }, { cwd: '/home/me' })
    assert.equal(isError, true)
    assert.match(text, new RegExp(`^${tool} needs an Orca worktree`))
  }
  peer.close()
})

test('unlink_issue removes the link without a Sentry call; not linked is a no-op success (§10.3)', async () => {
  const link = { connectionId: 'c1', issueId: NODE_3, shortId: 'NODE-3', projectId: NODE, linkedAt: 1, acknowledgedAt: null }
  const { host } = await startWorker({ storage: { 'worktree:api-1': { links: [link], metadata: { repoId: 'api', path: '/w', branch: 'b' } } } })
  const peer = await agentPeer()
  const before = sentry.requests.length
  assert.equal((await peer.call('unlink_issue', { issue: 'node-3' })).text, 'Unlinked NODE-3 (165637815) from api-1\nhttps://orcasen.sentry.io/issues/165637815/')
  assert.equal(sentry.requests.slice(before).filter((r) => r.path.includes(NODE_3)).length, 0)
  // The Worktree metadata stays (§8.1).
  assert.deepEqual(host.data().storage['worktree:api-1'], { links: [], metadata: { repoId: 'api', path: '/w', branch: 'b' } })
  assert.deepEqual(await peer.call('unlink_issue', { issue: 'NODE-3' }).then((a) => [a.text, a.isError]), ['NODE-3 was not linked to this worktree; nothing changed', false])
  // An unknown org is an error, not a no-op (§10.5).
  assert.deepEqual(await peer.call('unlink_issue', { issue: 'NODE-3', org: 'acme' }).then((a) => [a.text, a.isError]), [
    'No Connection for org `acme`; add it in Orca → Sentry → Settings → Connections',
    true
  ])
  peer.close()
})

test('add_comment always ends with the marker, exactly once (§10.3)', async () => {
  await startWorker()
  sentry.set('POST /api/0/organizations/{org}/issues/{id}/comments/', { id: '77' }, { status: 201 })
  const peer = await agentPeer()
  const posted = await peer.call('add_comment', { issue: 'NODE-3', text: 'Root cause: the provider timeout is 5 s' })
  assert.equal(posted.text, 'Posted a comment on NODE-3 (165637815)\nhttps://orcasen.sentry.io/issues/165637815/')
  assert.equal(lastPost()!.path, '/api/0/organizations/orcasen/issues/165637815/comments/')
  assert.deepEqual(lastPost()!.body, { text: 'Root cause: the provider timeout is 5 s\n\n_— via Orca agent_' })
  await peer.call('add_comment', { issue: 'NODE-3', text: 'Retry\n\n_— via Orca agent_' })
  assert.deepEqual(lastPost()!.body, { text: 'Retry\n\n_— via Orca agent_' })
  assert.equal((await peer.call('add_comment', { issue: 'NODE-3', text: ' ' })).isError, true)
  peer.close()
})

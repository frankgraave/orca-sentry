// Repo mapping through the worker (spec §5, §12.5 item 5): Orca repos from project.list, their
// remotes from real .git/config files in a temp dir, Sentry from the fake.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { JsonValue } from 'orca'
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'
import { startFakeSentry, type FakeSentry } from '../test/fake-sentry/fake-sentry'
import * as main from './worker'

const TOKEN = 'sntryu_test_token_1'
const NODE = '4512539982823504'
const ORCA_SENTRY_REMOTE = 'git@github.com:frankgraave/orca-sentry.git'

let sentry: FakeSentry
let dir: string

beforeEach(async () => {
  sentry = await startFakeSentry()
  process.env.ORCA_SENTRY_TEST_BASE_URL = sentry.url
  // The recorded project-repo answer is node's; the org's other projects have no repo.
  sentry.set('GET /api/0/projects/{org}/node-m4/repo/', [])
  sentry.set('GET /api/0/projects/{org}/php-laravel/repo/', [])
  dir = await mkdtemp(join(tmpdir(), 'orca-repos-'))
})

afterEach(async () => {
  delete process.env.ORCA_SENTRY_TEST_BASE_URL
  await sentry.close()
  await rm(dir, { recursive: true, force: true })
})

/** A local git repo whose .git/config names these remotes, in this order. */
async function gitRepo(name: string, remotes: Record<string, string>): Promise<string> {
  const path = join(dir, name)
  await mkdir(join(path, '.git'), { recursive: true })
  const sections = Object.entries(remotes).map(
    ([remote, url]) => `[remote "${remote}"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/${remote}/*\n`
  )
  await writeFile(join(path, '.git', 'config'), `[core]\n\tbare = false\n${sections.join('')}`)
  return path
}

type Project = { id: string; name: string; kind: 'git' | 'folder'; hostId: string; path: string }

/** A stored Connection to OrcaSen on the fake, with its token. */
function connection(id: string, name = 'OrcaSen') {
  return {
    id,
    name,
    apiBaseUrl: sentry.url,
    orgSlug: 'orcasen',
    orgId: '4512539974631424',
    userId: '5244445',
    status: 'OK'
  }
}

async function start(options: {
  projects: Project[]
  connections?: ReturnType<typeof connection>[]
  repos?: Record<string, JsonValue>
  storage?: Record<string, JsonValue>
}) {
  const connections = options.connections ?? [connection('c1')]
  const host = mockHost({
    results: { 'project.list': { projects: options.projects, truncated: false } },
    storage: { connections, ...(options.repos ? { repos: options.repos } : {}), ...options.storage },
    secrets: Object.fromEntries(connections.map((c) => [`connection:${c.id}:token`, TOKEN]))
  })
  const worker = await mountWorker(main, { host })
  return { host, worker }
}

/** The repo's row in Settings → Repos, once the worker has scanned. */
async function row(worker: Awaited<ReturnType<typeof start>>['worker'], projectId: string) {
  await worker.request('repos.scan')
  const { repos } = await worker.request('repos.list')
  return repos.find((repo) => repo.projectId === projectId)
}

test('a repo one Connection matches is saved as Mapped (auto), with origin as its mapped remote', async () => {
  const path = await gitRepo('orca-sentry', {
    upstream: 'https://github.com/someone/else.git',
    origin: ORCA_SENTRY_REMOTE
  })
  const { host, worker } = await start({
    projects: [{ id: 'p1', name: 'orca-sentry', kind: 'git', hostId: 'local', path }]
  })

  const repo = await row(worker, 'p1')
  assert.equal(repo?.status, 'Mapped (auto)')
  assert.deepEqual(repo?.connection, { id: 'c1', name: 'OrcaSen' })
  assert.deepEqual(repo?.projects, [{ id: NODE, slug: 'node' }])
  assert.deepEqual((host.data().storage.repos as Record<string, unknown>).p1, {
    mapping: { connectionId: 'c1', projectIds: [NODE], origin: 'auto' },
    mappedRemote: 'origin'
  })
  await worker.deactivate()
})

/** A second org on the fake, `other`, whose repo `acme/api` belongs to its project `api` (id 900). */
function scriptOtherOrg() {
  sentry.set('GET /api/0/organizations/other/repos/', [
    { id: '77', name: 'acme/api', url: 'https://github.com/acme/api' }
  ])
  sentry.set('GET /api/0/organizations/other/code-mappings/', [{ projectId: '900', repoId: '77' }])
  sentry.set('GET /api/0/organizations/other/projects/', [{ id: '900', slug: 'api' }])
  sentry.set('GET /api/0/projects/other/api/repo/', [])
}

function otherConnection(id: string) {
  return { ...connection(id, 'Other'), orgSlug: 'other', orgId: '42' }
}

test('a repo two Connections match is only Suggested; confirming saves that candidate with its remote', async () => {
  scriptOtherOrg()
  const path = await gitRepo('both', { origin: ORCA_SENTRY_REMOTE, upstream: 'git@github.com:acme/api.git' })
  const { host, worker } = await start({
    projects: [{ id: 'p1', name: 'both', kind: 'git', hostId: 'local', path }],
    connections: [connection('c1'), otherConnection('c2')]
  })

  const suggested = await row(worker, 'p1')
  assert.equal(suggested?.status, 'Suggested')
  assert.deepEqual(suggested?.candidates, [
    { connection: { id: 'c1', name: 'OrcaSen' }, projects: [{ id: NODE, slug: 'node' }] },
    { connection: { id: 'c2', name: 'Other' }, projects: [{ id: '900', slug: 'api' }] }
  ])
  assert.equal((host.data().storage.repos as Record<string, { mapping?: unknown }>).p1?.mapping, undefined)

  assert.deepEqual(await worker.request('repos.confirm', { projectId: 'p1', connectionId: 'c2' }), { ok: true })
  const confirmed = await row(worker, 'p1')
  assert.equal(confirmed?.status, 'Mapped (auto)')
  assert.deepEqual(confirmed?.projects, [{ id: '900', slug: 'api' }])
  assert.deepEqual((host.data().storage.repos as Record<string, unknown>).p1, {
    mapping: { connectionId: 'c2', projectIds: ['900'], origin: 'auto' },
    mappedRemote: 'upstream'
  })
  await worker.deactivate()
})

const stored = (host: Awaited<ReturnType<typeof start>>['host']) =>
  host.data().storage.repos as Record<string, Record<string, unknown>>

test('a user edit is Mapped (manual) and keeps the mapped remote; Detect again with one match overwrites it (§5.3)', async () => {
  const path = await gitRepo('orca-sentry', { mine: ORCA_SENTRY_REMOTE })
  const { host, worker } = await start({
    projects: [{ id: 'p1', name: 'orca-sentry', kind: 'git', hostId: 'local', path }],
    repos: {
      p1: { mapping: { connectionId: 'c1', projectIds: [NODE], origin: 'auto' }, mappedRemote: 'origin' }
    }
  })

  assert.deepEqual(
    await worker.request('repos.map', { projectId: 'p1', connectionId: 'c1', projectIds: [NODE, '4512542308237392'] }),
    { ok: true }
  )
  assert.deepEqual(stored(host).p1, {
    mapping: { connectionId: 'c1', projectIds: [NODE, '4512542308237392'], origin: 'manual' },
    mappedRemote: 'origin'
  })
  assert.equal((await row(worker, 'p1'))?.status, 'Mapped (manual)')

  assert.deepEqual(await worker.request('repos.detectAgain', { projectId: 'p1' }), { ok: true })
  assert.deepEqual(stored(host).p1, {
    mapping: { connectionId: 'c1', projectIds: [NODE], origin: 'auto' },
    mappedRemote: 'mine'
  })
  await worker.deactivate()
})

test('Detect again with one match that would unlink Linked issues waits for the confirmation (§5.1, §5.3)', async () => {
  const path = await gitRepo('orca-sentry', { origin: ORCA_SENTRY_REMOTE })
  const M4 = '4512542308237392'
  const old = { mapping: { connectionId: 'c1', projectIds: [NODE, M4], origin: 'manual' }, mappedRemote: 'origin' }
  const link = { connectionId: 'c1', issueId: '7', shortId: 'NODE-M4-7', projectId: M4, linkedAt: 1, acknowledgedAt: null }
  const { host, worker } = await start({
    projects: [{ id: 'p1', name: 'orca-sentry', kind: 'git', hostId: 'local', path }],
    repos: { p1: old },
    storage: { 'worktree:w1': { links: [link], metadata: { repoId: 'p1', path, branch: 'b', baseAtLink: null } } }
  })

  assert.deepEqual(await worker.request('repos.detectAgain', { projectId: 'p1' }), { ok: true })
  assert.deepEqual(stored(host).p1, old)
  const detected = (await row(worker, 'p1'))?.detected
  assert.equal(detected?.kind, 'confirm')
  assert.equal(detected?.kind === 'confirm' && detected.message, '1 Linked issue in project node-m4 will be unlinked')

  // Cancel keeps the old mapping; confirming saves the match and unlinks.
  await worker.request('repos.dismissDetected', { projectId: 'p1' })
  assert.equal((await row(worker, 'p1'))?.detected, undefined)
  await worker.request('repos.detectAgain', { projectId: 'p1' })
  assert.deepEqual(await worker.request('repos.pick', { projectId: 'p1', connectionId: 'c1' }), { ok: true })
  assert.deepEqual(stored(host).p1, { mapping: { connectionId: 'c1', projectIds: [NODE], origin: 'auto' }, mappedRemote: 'origin' })
  assert.deepEqual((host.data().storage['worktree:w1'] as { links: unknown[] }).links, [])
  await worker.deactivate()
})

test('Detect again keeps a mapping when several Connections or none match, and shows why (§5.1)', async () => {
  scriptOtherOrg()
  const path = await gitRepo('both', { origin: ORCA_SENTRY_REMOTE, upstream: 'git@github.com:acme/api.git' })
  const mapping = { mapping: { connectionId: 'c1', projectIds: [NODE], origin: 'manual' }, mappedRemote: 'origin' }
  const { host, worker } = await start({
    projects: [{ id: 'p1', name: 'both', kind: 'git', hostId: 'local', path }],
    connections: [connection('c1'), otherConnection('c2')],
    repos: { p1: mapping }
  })

  await worker.request('repos.detectAgain', { projectId: 'p1' })
  assert.deepEqual(stored(host).p1, mapping)
  const several = await row(worker, 'p1')
  assert.equal(several?.status, 'Mapped (manual)')
  assert.equal(several?.detected?.kind, 'several')

  await worker.request('repos.pick', { projectId: 'p1', connectionId: 'c2' })
  assert.deepEqual(stored(host).p1, {
    mapping: { connectionId: 'c2', projectIds: ['900'], origin: 'auto' },
    mappedRemote: 'upstream'
  })

  await writeFile(join(path, '.git', 'config'), '[core]\n\tbare = false\n')
  await worker.request('repos.detectAgain', { projectId: 'p1' })
  const none = await row(worker, 'p1')
  assert.equal(none?.status, 'Mapped (auto)')
  assert.deepEqual(none?.detected, { kind: 'none' })
  await worker.deactivate()
})

test('a repo marked Not using Sentry loses its mapping and is never scanned; unmarking scans it again (§5.3)', async () => {
  const path = await gitRepo('orca-sentry', { origin: ORCA_SENTRY_REMOTE })
  const { host, worker } = await start({
    projects: [{ id: 'p1', name: 'orca-sentry', kind: 'git', hostId: 'local', path }]
  })
  assert.equal((await row(worker, 'p1'))?.status, 'Mapped (auto)')

  await worker.request('repos.markNotUsingSentry', { projectId: 'p1' })
  assert.deepEqual(stored(host).p1, { notUsingSentry: true })
  assert.equal((await row(worker, 'p1'))?.status, 'Not using Sentry')

  await worker.request('repos.unmarkNotUsingSentry', { projectId: 'p1' })
  assert.equal((await row(worker, 'p1'))?.status, 'Mapped (auto)')
  await worker.deactivate()
})

test('repos on SSH or runtime hosts are never scanned, and say why (§5.1, §5.3)', async () => {
  const path = await gitRepo('orca-sentry', { origin: ORCA_SENTRY_REMOTE })
  const { worker } = await start({
    projects: [{ id: 'p1', name: 'orca-sentry', kind: 'git', hostId: 'ssh:box', path }]
  })

  const unmapped = await row(worker, 'p1')
  assert.equal(unmapped?.status, 'Not mapped')
  assert.deepEqual(unmapped?.lines, ["Pick a Sentry project (remote host, can't read git)"])

  await worker.request('repos.map', { projectId: 'p1', connectionId: 'c1', projectIds: [NODE] })
  assert.deepEqual((await row(worker, 'p1'))?.lines, [
    "Agent tools and Fix in worktree aren't available for remote hosts in v1"
  ])
  await worker.deactivate()
})

test('removing a Connection counts and deletes its Repo mappings (§4.4)', async () => {
  const path = await gitRepo('orca-sentry', { origin: ORCA_SENTRY_REMOTE })
  const { host, worker } = await start({
    projects: [{ id: 'p1', name: 'orca-sentry', kind: 'git', hostId: 'local', path }]
  })
  assert.equal((await row(worker, 'p1'))?.status, 'Mapped (auto)')

  assert.equal((await worker.request('connections.removal', { id: 'c1' })).repoMappings, 1)
  await worker.request('connections.remove', { id: 'c1' })
  assert.deepEqual(stored(host), {})
  const { repos } = await worker.request('repos.list')
  assert.equal(repos[0]?.status, 'Not mapped')
  await worker.deactivate()
})

test('a repo gone from project.list loses its records at worker start, unless the list is empty (§5.4)', async () => {
  const kept = { mapping: { connectionId: 'c1', projectIds: [NODE], origin: 'manual' } }
  const path = await gitRepo('other', {})
  const present = await start({
    projects: [{ id: 'p2', name: 'other', kind: 'git', hostId: 'local', path }],
    repos: { gone: kept, p2: kept }
  })
  assert.deepEqual(Object.keys(stored(present.host)), ['p2'])
  await present.worker.deactivate()

  const empty = await start({ projects: [], repos: { gone: kept } })
  assert.deepEqual(Object.keys(stored(empty.host)), ['gone'])
  await empty.worker.deactivate()
})

test("while a Connection can't be read, a single match waits instead of being saved", async () => {
  scriptOtherOrg()
  sentry.fail('GET /api/0/organizations/other/repos/', { status: 503 })
  const path = await gitRepo('orca-sentry', { origin: ORCA_SENTRY_REMOTE })
  const { worker } = await start({
    projects: [{ id: 'p1', name: 'orca-sentry', kind: 'git', hostId: 'local', path }],
    connections: [connection('c1'), otherConnection('c2')]
  })

  // The start-up scan met the 503; the next scan reads both and saves the match.
  const { repos } = await worker.request('repos.list')
  assert.equal(repos[0]?.status, 'Not mapped')
  assert.equal((await row(worker, 'p1'))?.status, 'Mapped (auto)')
  await worker.deactivate()
})

test('a change made while a scan waits on Sentry wins over the scan', async () => {
  const path = await gitRepo('orca-sentry', { origin: ORCA_SENTRY_REMOTE })
  const { host, worker } = await start({
    projects: [{ id: 'p1', name: 'orca-sentry', kind: 'git', hostId: 'local', path }],
    repos: { p1: {} }
  })
  const scanning = worker.request('repos.scan')
  await worker.request('repos.markNotUsingSentry', { projectId: 'p1' })
  await scanning
  assert.deepEqual(stored(host).p1, { notUsingSentry: true })
  await worker.deactivate()
})

test('removing a Connection from a two-way suggestion leaves the repo to the next scan (§5.1)', async () => {
  scriptOtherOrg()
  const path = await gitRepo('both', { origin: ORCA_SENTRY_REMOTE, upstream: 'git@github.com:acme/api.git' })
  const { worker } = await start({
    projects: [{ id: 'p1', name: 'both', kind: 'git', hostId: 'local', path }],
    connections: [connection('c1'), otherConnection('c2')]
  })
  assert.equal((await row(worker, 'p1'))?.status, 'Suggested')

  await worker.request('connections.remove', { id: 'c2' })
  const after = await row(worker, 'p1')
  assert.equal(after?.status, 'Mapped (auto)')
  assert.deepEqual(after?.connection, { id: 'c1', name: 'OrcaSen' })
  await worker.deactivate()
})

test('Detect again refuses a repo marked Not using Sentry', async () => {
  const path = await gitRepo('orca-sentry', { origin: ORCA_SENTRY_REMOTE })
  const { host, worker } = await start({
    projects: [{ id: 'p1', name: 'orca-sentry', kind: 'git', hostId: 'local', path }],
    repos: { p1: { notUsingSentry: true } }
  })
  assert.deepEqual(await worker.request('repos.detectAgain', { projectId: 'p1' }), {
    ok: false,
    message: 'This repo is marked Not using Sentry'
  })
  assert.deepEqual(stored(host).p1, { notUsingSentry: true })
  await worker.deactivate()
})

test('remote forms match the fake Sentry repos they should (§5.1 matching, §12.5 item 5)', async () => {
  // One project per Sentry repo, so the mapped project names the repo that matched.
  const repos = [
    { id: '1', name: 'acme/scp', url: 'https://github.com/acme/scp' },
    { id: '2', name: 'acme/port', url: 'https://github.com/acme/port' },
    { id: '3', name: 'acme/user', url: 'https://github.com/acme/user' },
    { id: '4', name: 'acme/slash', url: 'https://github.com/acme/slash' },
    { id: '5', name: 'acme/case', url: 'https://github.com/acme/case' },
    { id: '6', name: 'platform/api', url: 'https://gitlab.acme.dev/platform/api' },
    { id: '7', name: 'acme/nourl' }
  ]
  sentry.set('GET /api/0/organizations/orcasen/repos/', repos)
  sentry.set('GET /api/0/organizations/orcasen/code-mappings/', repos.map((r) => ({ projectId: `9${r.id}`, repoId: r.id })))
  sentry.set('GET /api/0/organizations/orcasen/projects/', repos.map((r) => ({ id: `9${r.id}`, slug: `proj-${r.id}` })))
  sentry.set('GET /api/0/projects/{org}/{proj}/repo/', [])
  const remotes: [string, string][] = [
    ['scp', 'git@github.com:acme/scp.git'],
    ['port', 'ssh://git@github.com:22/acme/port.git'],
    ['user', 'https://frank@github.com/acme/user'],
    ['slash', 'https://github.com/acme/slash.git/'],
    ['case', 'git@GitHub.com:ACME/Case.git'],
    ['gitlab', 'ssh://git@gitlab.acme.dev:2222/platform/api.git'],
    ['nourl', 'git@github.com:acme/nourl.git'],
    ['miss', 'git@github.com:acme/elsewhere.git']
  ]
  const projects: Project[] = []
  for (const [name, url] of remotes) {
    projects.push({ id: name, name, kind: 'git', hostId: 'local', path: await gitRepo(name, { origin: url }) })
  }
  const { worker } = await start({ projects })

  await worker.request('repos.scan')
  const { repos: rows } = await worker.request('repos.list')
  const mapped = Object.fromEntries(rows.map((r) => [r.projectId, r.projects?.map((p) => p.slug) ?? r.status]))
  assert.deepEqual(mapped, {
    scp: ['proj-1'],
    port: ['proj-2'],
    user: ['proj-3'],
    slash: ['proj-4'],
    case: ['proj-5'],
    gitlab: ['proj-6'],
    nourl: ['proj-7'],
    miss: 'Not mapped'
  })
  await worker.deactivate()
})

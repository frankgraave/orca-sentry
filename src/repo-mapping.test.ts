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
}) {
  const connections = options.connections ?? [connection('c1')]
  const host = mockHost({
    results: { 'project.list': { projects: options.projects, truncated: false } },
    storage: { connections, ...(options.repos ? { repos: options.repos } : {}) },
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

// Focus (spec §6.1): which repo the Inbox shows, from workspace.changed and workspace.list.
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'
import { startFakeSentry, type FakeSentry } from '../test/fake-sentry/fake-sentry'
import * as main from './worker'

let sentry: FakeSentry

beforeEach(async () => {
  sentry = await startFakeSentry()
  process.env.ORCA_SENTRY_TEST_BASE_URL = sentry.url
})

afterEach(async () => {
  delete process.env.ORCA_SENTRY_TEST_BASE_URL
  await sentry.close()
})

const workspace = (id: string, projectId: string, kind: 'worktree' | 'folder' = 'worktree') => ({
  id,
  kind,
  name: id,
  projectId,
  path: `/repos/${id}`,
  branch: 'main',
  hostId: 'local'
})

/** A worker with two mapped repos (api, web), one unmapped (docs), and a worktree or two in each. */
async function start() {
  const mapped = (projectIds: string[]) => ({ mapping: { connectionId: 'c1', projectIds, origin: 'manual' } })
  const host = mockHost({
    results: {
      'project.list': {
        projects: ['api', 'web', 'docs'].map((name) => ({
          id: name,
          name,
          kind: 'git',
          hostId: 'local',
          path: `/repos/${name}`
        })),
        truncated: false
      },
      'workspace.list': {
        workspaces: [
          workspace('api-1', 'api'),
          workspace('api-2', 'api'),
          workspace('web-1', 'web', 'folder'),
          workspace('docs-1', 'docs')
        ],
        truncated: false
      }
    },
    storage: {
      connections: [
        {
          id: 'c1',
          name: 'OrcaSen',
          apiBaseUrl: sentry.url,
          orgSlug: 'orcasen',
          orgId: '4512539974631424',
          userId: '5244445',
          status: 'OK'
        }
      ],
      repos: { api: mapped(['4512539982823504']), web: mapped(['4512539982823504']), docs: {} }
    },
    secrets: { 'connection:c1:token': 'sntryu_test' }
  })
  const worker = await mountWorker(main, { host })
  const focus = (workspaceId: string | null) =>
    worker.emit('workspace.changed', {
      context: workspaceId === null ? null : { workspaceId, branch: 'main', displayName: workspaceId, terminals: [] }
    })
  const shown = async () => {
    const inbox = await worker.request('inbox.get')
    return { repo: inbox.shownRepo?.projectId ?? null, worktree: inbox.shownWorktree?.id ?? null }
  }
  return { worker, focus, shown }
}

test('the shown repo follows focus to mapped repos and stays put otherwise (§6.1)', async () => {
  const { worker, focus, shown } = await start()
  assert.deepEqual(await shown(), { repo: null, worktree: null })

  await focus('docs-1')
  assert.deepEqual(await shown(), { repo: null, worktree: null }, 'docs has no Repo mapping')

  await focus('api-1')
  assert.deepEqual(await shown(), { repo: 'api', worktree: 'api-1' })
  assert.deepEqual((await worker.request('inbox.get')).shownRepo, { projectId: 'api', name: 'api' })

  await focus(null)
  await focus('docs-1')
  assert.deepEqual(await shown(), { repo: 'api', worktree: 'api-1' }, 'kept through null and an unmapped repo')

  await focus('api-2')
  assert.deepEqual(await shown(), { repo: 'api', worktree: 'api-2' })

  await focus('web-1')
  assert.deepEqual(await shown(), { repo: 'web', worktree: 'web-1' }, 'a folder workspace counts too')
  await worker.deactivate()
})

test('removing the shown worktree keeps the shown repo, with no shown worktree (§6.1)', async () => {
  const { worker, focus, shown } = await start()
  await focus('api-1')

  await worker.emit('workspace.removed', { workspaceId: 'api-2', kind: 'worktree', path: '/repos/api-2' })
  assert.deepEqual(await shown(), { repo: 'api', worktree: 'api-1' })
  await worker.emit('workspace.removed', { workspaceId: 'api-1', kind: 'worktree', path: '/repos/api-1' })
  assert.deepEqual(await shown(), { repo: 'api', worktree: null })
  await worker.deactivate()
})

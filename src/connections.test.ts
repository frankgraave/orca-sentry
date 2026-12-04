// Settings → Connections through the worker (spec §4, §3.3), against the fake Sentry (§12.1).
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'
import { startFakeSentry, type FakeSentry } from '../test/fake-sentry/fake-sentry'
import * as main from './worker'

const TOKEN = 'sntryu_test_token_1'

let sentry: FakeSentry

beforeEach(async () => {
  sentry = await startFakeSentry()
  process.env.ORCA_SENTRY_TEST_BASE_URL = sentry.url
})

afterEach(async () => {
  delete process.env.ORCA_SENTRY_TEST_BASE_URL
  await sentry.close()
})

test('adding a Connection lists its orgs, then saves it with its token in secrets', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })

  assert.deepEqual(await worker.request('connections.orgs', { token: TOKEN }), {
    ok: true,
    orgs: [{ slug: 'orcasen', name: 'OrcaSen' }]
  })
  const added = await worker.request('connections.add', { token: TOKEN, org: 'orcasen', name: 'OrcaSen' })
  assert.equal(added.ok, true)

  const { connections } = await worker.request('connections.list')
  assert.equal(connections.length, 1)
  const [connection] = connections
  assert.deepEqual({ ...connection, id: undefined }, {
    id: undefined,
    name: 'OrcaSen',
    org: 'orcasen',
    status: 'OK'
  })
  assert.deepEqual(host.data().secrets, { [`connection:${connection!.id}:token`]: TOKEN })
  assert.deepEqual(host.data().storage.connections, [
    {
      id: connection!.id,
      name: 'OrcaSen',
      apiBaseUrl: sentry.url,
      orgSlug: 'orcasen',
      orgId: '4512539974631424',
      userId: '5244445',
      status: 'OK'
    }
  ])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('adding refuses with the exact message, and saves nothing', async () => {
  const cases: { why: string; script: () => void; message: string }[] = [
    {
      why: 'org list rejected',
      script: () => sentry.fail('GET /api/0/organizations/', { status: 401 }),
      message: 'Sentry rejected this token'
    },
    {
      why: 'scopes call rejected',
      script: () => sentry.fail('GET /api/0/', { status: 401 }),
      message: 'Sentry rejected this token'
    },
    {
      why: 'scopes call fails',
      script: () => sentry.fail('GET /api/0/', { status: 503 }),
      message: "Couldn't check the token with Sentry: Sentry answered 503"
    },
    {
      why: 'missing scopes',
      script: () =>
        sentry.set('GET /api/0/', { auth: { scopes: ['org:read', 'event:read'] }, user: { id: '1' } }),
      message:
        'This token is missing project:read, event:write. It needs org:read, project:read, event:read and event:write.'
    },
    {
      why: '403 on the org',
      script: () => sentry.fail('GET /api/0/organizations/{org}/', { status: 403 }),
      message: 'Sentry rejected this token'
    },
    {
      why: '404 on the org',
      script: () => sentry.fail('GET /api/0/organizations/{org}/', { status: 404 }),
      message: "This token can't reach OrcaSen"
    }
  ]
  for (const { why, script, message } of cases) {
    const host = mockHost()
    const worker = await mountWorker(main, { host })
    script()
    const result = await worker.request('connections.add', { token: TOKEN, org: 'orcasen', name: 'OrcaSen' })
    assert.deepEqual(result, { ok: false, message }, why)
    assert.deepEqual(host.data().secrets, {}, why)
    assert.deepEqual((await worker.request('connections.list')).connections, [], why)
    await worker.deactivate()
    await sentry.close()
    sentry = await startFakeSentry()
    process.env.ORCA_SENTRY_TEST_BASE_URL = sentry.url
  }
})

test('listing orgs refuses with the exact message', async () => {
  const worker = await mountWorker(main, { host: mockHost() })

  sentry.fail('GET /api/0/organizations/', { status: 401 })
  assert.deepEqual(await worker.request('connections.orgs', { token: TOKEN }), {
    ok: false,
    message: 'Sentry rejected this token'
  })
  sentry.fail('GET /api/0/organizations/', { status: 502 })
  assert.deepEqual(await worker.request('connections.orgs', { token: TOKEN }), {
    ok: false,
    message: "Couldn't list the token's organizations: Sentry answered 502"
  })
  sentry.set('GET /api/0/organizations/', [])
  assert.deepEqual(await worker.request('connections.orgs', { token: TOKEN }), {
    ok: false,
    message: "This token can't reach any organization"
  })
  await worker.deactivate()
})

test('without a system keyring, adding refuses and saves nothing (§3.3)', async () => {
  const host = mockHost({ results: { 'secrets.protection': { status: 'unavailable' } } })
  const worker = await mountWorker(main, { host })

  assert.deepEqual(await worker.request('connections.add', { token: TOKEN, org: 'orcasen', name: 'OrcaSen' }), {
    ok: false,
    message: 'Saving a token needs a system keyring, and this computer has none. Nothing was saved.'
  })
  assert.deepEqual(host.data().secrets, {})
  assert.deepEqual((await worker.request('connections.list')).connections, [])
  await worker.deactivate()
})

const NEW_TOKEN = 'sntryu_test_token_2'

/** A worker with one stored Connection to OrcaSen, `c1`, with TOKEN in secrets. */
async function withConnection(status: 'OK' | 'Rejected' | 'Unreachable' = 'OK') {
  const host = mockHost({
    storage: {
      connections: [
        {
          id: 'c1',
          name: 'OrcaSen',
          apiBaseUrl: sentry.url,
          orgSlug: 'orcasen',
          orgId: '4512539974631424',
          userId: '5244445',
          status
        }
      ]
    },
    secrets: { 'connection:c1:token': TOKEN }
  })
  const worker = await mountWorker(main, { host })
  return { host, worker, id: 'c1' }
}

test('replacing a token checks it and stores it under the same key, with the new user id (§4.3)', async () => {
  const { host, worker, id } = await withConnection()
  sentry.set('GET /api/0/', {
    auth: { scopes: ['org:read', 'project:read', 'event:read', 'event:write'] },
    user: { id: '777' }
  })

  assert.deepEqual(await worker.request('connections.replaceToken', { id, token: NEW_TOKEN }), { ok: true })
  assert.deepEqual(host.data().secrets, { [`connection:${id}:token`]: NEW_TOKEN })
  const [stored] = host.data().storage.connections as { userId: string; status: string }[]
  assert.equal(stored!.userId, '777')
  assert.equal(stored!.status, 'OK')
  assert.equal(sentry.requests.at(-1)!.authorization, `Bearer ${NEW_TOKEN}`)
  await worker.deactivate()
})

test('a failed Replace token check keeps the old token and user id (§4.3)', async () => {
  const cases: { why: string; script: () => void; message: string }[] = [
    {
      why: 'rejected on the org',
      script: () => sentry.fail('GET /api/0/organizations/{org}/', { status: 401 }),
      message: 'Sentry rejected this token'
    },
    {
      why: 'missing scopes',
      script: () =>
        sentry.set('GET /api/0/', { auth: { scopes: ['org:read', 'project:read', 'event:read'] }, user: { id: '9' } }),
      message: 'This token is missing event:write. It needs org:read, project:read, event:read and event:write.'
    },
    {
      why: 'another org',
      script: () =>
        sentry.set('GET /api/0/organizations/{org}/', {
          id: '1',
          slug: 'orcasen',
          name: 'OrcaSen',
          links: { regionUrl: sentry.url }
        }),
      message: "This token can't reach OrcaSen"
    }
  ]
  for (const { why, script, message } of cases) {
    const { host, worker, id } = await withConnection()
    script()
    assert.deepEqual(await worker.request('connections.replaceToken', { id, token: NEW_TOKEN }), { ok: false, message }, why)
    assert.deepEqual(host.data().secrets, { [`connection:${id}:token`]: TOKEN }, why)
    const [stored] = host.data().storage.connections as { userId: string }[]
    assert.equal(stored!.userId, '5244445', why)
    await worker.deactivate()
    await sentry.close()
    sentry = await startFakeSentry()
    process.env.ORCA_SENTRY_TEST_BASE_URL = sentry.url
  }
})

test('renaming changes only the name', async () => {
  const { host, worker, id } = await withConnection()

  assert.deepEqual(await worker.request('connections.rename', { id, name: '  Production  ' }), { ok: true })
  assert.deepEqual((await worker.request('connections.list')).connections, [
    { id, name: 'Production', org: 'orcasen', status: 'OK' }
  ])
  assert.deepEqual(await worker.request('connections.rename', { id, name: '   ' }), {
    ok: false,
    message: 'A Connection needs a name'
  })
  assert.equal((host.data().storage.connections as { name: string }[])[0]!.name, 'Production')
  await worker.deactivate()
})

test('removing counts what goes, then deletes the Connection and its token (§4.4)', async () => {
  const { host, worker, id } = await withConnection()

  assert.deepEqual(await worker.request('connections.removal', { id }), {
    repoMappings: 0,
    linkedIssues: 0,
    unfinishedOnMergeRuns: 0
  })
  assert.deepEqual(await worker.request('connections.remove', { id }), { ok: true })
  assert.deepEqual((await worker.request('connections.list')).connections, [])
  assert.deepEqual(host.data().secrets, {})
  await worker.deactivate()
})

test('two Connections from the same token are independent (§2.2, §4.1)', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  const first = await worker.request('connections.add', { token: TOKEN, org: 'orcasen', name: 'One' })
  const second = await worker.request('connections.add', { token: TOKEN, org: 'orcasen', name: 'Two' })
  assert.ok(first.ok && second.ok)
  assert.notEqual(first.id, second.id)
  assert.deepEqual(host.data().secrets, {
    [`connection:${first.id}:token`]: TOKEN,
    [`connection:${second.id}:token`]: TOKEN
  })

  await worker.request('connections.replaceToken', { id: first.id, token: NEW_TOKEN })
  await worker.request('connections.remove', { id: second.id })
  assert.deepEqual(host.data().secrets, { [`connection:${first.id}:token`]: NEW_TOKEN })
  assert.deepEqual(
    (await worker.request('connections.list')).connections.map(({ name }) => name),
    ['One']
  )
  await worker.deactivate()
})

test('a Rejected Connection shows in the status bar until its token is replaced (§6.7 signal 1)', async () => {
  const { host, worker, id } = await withConnection('Rejected')

  assert.deepEqual(host.callsOf('statusBar.update').at(-1), {
    id: 'sentry',
    text: 'Sentry: token rejected · –',
    icon: 'error',
    tone: 'danger',
    tooltip: 'Sentry: token rejected\nSentry: open a worktree in a repo that uses Sentry'
  })

  await worker.request('connections.replaceToken', { id, token: NEW_TOKEN })
  assert.deepEqual(host.callsOf('statusBar.update').at(-1), {
    id: 'sentry',
    text: '–',
    icon: 'bug',
    tone: 'neutral',
    tooltip: 'Sentry: open a worktree in a repo that uses Sentry'
  })
  assert.deepEqual(worker.posts.at(-1), { event: 'connections.changed', payload: {} })
  await worker.deactivate()
})

test('tokens never appear in storage, logs or results (§3.3)', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  const results: unknown[] = []
  const add = await worker.request('connections.add', { token: TOKEN, org: 'orcasen', name: 'OrcaSen' })
  assert.ok(add.ok)
  results.push(add, await worker.request('connections.orgs', { token: TOKEN }))
  sentry.fail('GET /api/0/', { status: 500 })
  results.push(await worker.request('connections.replaceToken', { id: add.id, token: NEW_TOKEN }))
  sentry.fail('GET /api/0/organizations/{org}/', { status: 401 })
  results.push(await worker.request('connections.replaceToken', { id: add.id, token: NEW_TOKEN }))
  results.push(await worker.request('connections.replaceToken', { id: add.id, token: NEW_TOKEN }))
  results.push(await worker.request('connections.rename', { id: add.id, name: 'Renamed' }))
  results.push(await worker.request('connections.list'))
  results.push(await worker.request('connections.removal', { id: add.id }))

  const seen = JSON.stringify([results, worker.logs, worker.posts, host.data().storage])
  assert.ok(!seen.includes(TOKEN), seen)
  assert.ok(!seen.includes(NEW_TOKEN), seen)
  await worker.deactivate()
})

test('more refusals: the org fails, Sentry is down, the answer is unexpected (§4.1)', async () => {
  const { worker } = await withConnection()
  sentry.fail('GET /api/0/organizations/{org}/', { status: 502 })
  assert.deepEqual(await worker.request('connections.add', { token: TOKEN, org: 'orcasen', name: '' }), {
    ok: false,
    message: "Couldn't reach OrcaSen: Sentry answered 502"
  })
  sentry.set('GET /api/0/', '<html>proxy login</html>')
  const notJson = await worker.request('connections.add', { token: TOKEN, org: 'orcasen', name: '' })
  assert.deepEqual(notJson, { ok: false, message: "Couldn't check the token with Sentry: Sentry's answer was unexpected" })

  await sentry.close()
  const down = await worker.request('connections.orgs', { token: TOKEN })
  assert.equal(down.ok, false)
  assert.match((down as { message: string }).message, /^Couldn't list the token's organizations: \S/)
  sentry = await startFakeSentry()
  await worker.deactivate()
})

test('Replace token refuses a 403 on the org as rejected (§4.3 check 1)', async () => {
  const { host, worker, id } = await withConnection()
  sentry.fail('GET /api/0/organizations/{org}/', { status: 403 })
  assert.deepEqual(await worker.request('connections.replaceToken', { id, token: NEW_TOKEN }), {
    ok: false,
    message: 'Sentry rejected this token'
  })
  assert.deepEqual(host.data().secrets, { [`connection:${id}:token`]: TOKEN })
  await worker.deactivate()
})

test('changing a removed Connection refuses, and leaves no token behind', async () => {
  const { host, worker, id } = await withConnection()
  await worker.request('connections.remove', { id })

  assert.deepEqual(await worker.request('connections.rename', { id, name: 'X' }), {
    ok: false,
    message: 'This Connection was removed'
  })
  assert.deepEqual(await worker.request('connections.replaceToken', { id, token: NEW_TOKEN }), {
    ok: false,
    message: 'This Connection was removed'
  })
  assert.deepEqual(host.data().secrets, {})
  await worker.deactivate()
})

test('a Connection removed while its token is being replaced keeps no token', async () => {
  const { host, worker, id } = await withConnection()
  // The removal lands while Replace token waits on Sentry.
  const replacing = worker.request('connections.replaceToken', { id, token: NEW_TOKEN })
  await worker.request('connections.remove', { id })
  assert.deepEqual(await replacing, { ok: false, message: 'This Connection was removed' })
  assert.deepEqual(host.data().secrets, {})
  await worker.deactivate()
})

// The token check (spec §6.2): a Connection that sent nothing for 10 min gets one
// `GET /organizations/{org}/`; a 401 there makes it Rejected (§4.2).
import { mock } from 'node:test'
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
  mock.timers.reset()
  await sentry.close()
})

const connection = (id: string, orgSlug: string) => ({
  id,
  name: orgSlug,
  apiBaseUrl: sentry.url,
  orgSlug,
  orgId: '1',
  userId: '2',
  status: 'OK'
})

async function until(done: () => boolean) {
  for (let i = 0; i < 5000 && !done(); i++) await new Promise((resolve) => setImmediate(resolve))
  assert.ok(done(), 'the worker never got there')
}

test('each Connection silent for 10 min gets a token check; a 401 makes only that one Rejected (§6.2, §4.2)', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-12-04T09:00:00Z') })
  sentry.set('GET /api/0/organizations/{org}/', { slug: 'orcasen' })
  sentry.set('GET /api/0/organizations/gone/', { detail: 'Invalid token' }, { status: 401 })
  const host = mockHost({
    storage: { connections: [connection('c1', 'orcasen'), connection('c2', 'gone')] },
    secrets: { 'connection:c1:token': 'sntryu_1', 'connection:c2:token': 'sntryu_2' }
  })
  const worker = await mountWorker(main, { host })
  const checks = () => sentry.requests.filter((r) => /^\/api\/0\/organizations\/[^/]+\/$/.test(r.path))

  mock.timers.tick(9 * 60_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(checks().length, 0)

  mock.timers.tick(60_000)
  await until(() => (host.data().storage.connections as { status: string }[])[1]?.status === 'Rejected')
  assert.deepEqual(checks().map((r) => r.path).sort(), ['/api/0/organizations/gone/', '/api/0/organizations/orcasen/'])
  assert.equal((host.data().storage.connections as { status: string }[])[0]?.status, 'OK')
  await until(() => (host.callsOf('statusBar.update').at(-1) as { text: string }).text.startsWith('Sentry: token rejected'))

  // Checked just now: the next minute sends nothing, and a Rejected Connection is never checked again.
  mock.timers.tick(60_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(checks().length, 2)
  await worker.deactivate()
})


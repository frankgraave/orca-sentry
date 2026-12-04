// The token check (spec §6.2): a Connection that sent nothing for 10 min gets one
// `GET /organizations/{org}/`; a 401 there makes it Rejected (§4.2).
import { mock } from 'node:test'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { connection as storedConnection, sentry, until, useFakeSentry } from '../test/worker-harness'
import * as main from './worker'

useFakeSentry()

const connection = (id: string, orgSlug: string) => storedConnection({ id, name: orgSlug, orgSlug })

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


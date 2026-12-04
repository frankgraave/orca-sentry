// Thin panel tests for Settings → Repos (spec §5.3) against a worker stubbed at plugin.request:
// which actions show per status, and which request is sent.
import type { RepoRow } from 'orca'
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

const ORCASEN = { id: 'c1', name: 'OrcaSen' }
const NODE = { id: '1', slug: 'node' }

/** A stubbed worker whose Repos tab lists `rows`, opened on Settings → Repos. */
function stubWorker(rows: RepoRow[], requests: Record<string, unknown> = {}) {
  const sent: { name: string; input: unknown }[] = []
  const answers: Record<string, unknown> = {
    'inbox.get': { shownRepo: null, shownWorktree: null },
    'panel.takeTarget': { target: { screen: 'settings', tab: 'repos' } },
    'connections.list': { connections: [{ ...ORCASEN, org: 'orcasen', status: 'OK' }] },
    'repos.scan': { ok: true },
    'repos.list': { repos: rows },
    ...requests
  }
  const stubs = Object.fromEntries(
    Object.entries(answers).map(([name, answer]) => [
      name,
      (input: unknown) => {
        sent.push({ name, input })
        return answer
      }
    ])
  )
  return { host: mockHost({ requests: stubs }), sent }
}

const row = (fields: Partial<RepoRow>): RepoRow => ({
  projectId: 'p1',
  name: 'orca-sentry',
  remoteHost: false,
  status: 'Not mapped',
  lines: [],
  ...fields
})

test('the panel asks the worker to scan the repos when it opens (§5.1)', async () => {
  const { host, sent } = stubWorker([row({})])
  const view = await mount(panel, { host })
  assert.ok(sent.some(({ name }) => name === 'repos.scan'))
  await view.unmount()
})

test('a Suggested repo offers each candidate, and confirming sends that Connection', async () => {
  const { host, sent } = stubWorker([
    row({
      status: 'Suggested',
      candidates: [
        { connection: ORCASEN, projects: [NODE] },
        { connection: { id: 'c2', name: 'Other' }, projects: [{ id: '9', slug: 'api' }] }
      ]
    })
  ], { 'repos.confirm': { ok: true } })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: 'Suggested' }))
  await view.press({ role: 'button', text: 'Use Other' })
  assert.deepEqual(sent.filter(({ name }) => name === 'repos.confirm'), [
    { name: 'repos.confirm', input: { projectId: 'p1', connectionId: 'c2' } }
  ])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('a mapped repo names its Connection and projects; Edit projects sends the ticked ones (§5.3)', async () => {
  const { host, sent } = stubWorker(
    [row({ status: 'Mapped (auto)', connection: ORCASEN, projects: [NODE] })],
    {
      'repos.projects': { ok: true, projects: [NODE, { id: '2', slug: 'node-m4' }] },
      'repos.map': { ok: true }
    }
  )
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: 'OrcaSen · node' }))
  await view.press({ role: 'button', text: 'Edit projects' })
  assert.equal(view.valueOf(view.find({ label: 'node' })!), true)
  await view.toggle({ label: 'node-m4' })
  await view.press({ role: 'button', text: 'Save' })
  assert.deepEqual(sent.filter(({ name }) => name === 'repos.map'), [
    { name: 'repos.map', input: { projectId: 'p1', connectionId: 'c1', projectIds: ['1', '2'] } }
  ])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a repo Not using Sentry only offers to use Sentry again', async () => {
  const { host, sent } = stubWorker([row({ status: 'Not using Sentry' })], {
    'repos.unmarkNotUsingSentry': { ok: true }
  })
  const view = await mount(panel, { host })

  assert.equal(view.find({ role: 'button', text: 'Detect again' }), null)
  await view.press({ role: 'button', text: 'Use Sentry' })
  assert.ok(sent.some(({ name }) => name === 'repos.unmarkNotUsingSentry'))
  await view.unmount()
})

test('a repo on a remote host has no Detect again, and shows its line', async () => {
  const { host } = stubWorker([
    row({ remoteHost: true, lines: ["Pick a Sentry project (remote host, can't read git)"] })
  ])
  const view = await mount(panel, { host })

  assert.equal(view.find({ role: 'button', text: 'Detect again' }), null)
  assert.ok(view.find({ role: 'button', text: 'Map' }))
  assert.ok(view.find({ text: "Pick a Sentry project (remote host, can't read git)" }))
  await view.unmount()
})

test('Detect again with no match keeps the mapping and says so (§5.1)', async () => {
  const { host } = stubWorker([
    row({ status: 'Mapped (manual)', connection: ORCASEN, projects: [NODE], detected: { kind: 'none' } })
  ])
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'No match found' }))
  assert.ok(view.find({ text: 'Mapped (manual)' }))
  await view.unmount()
})

test('a refused action shows on its repo', async () => {
  const { host } = stubWorker(
    [
      row({
        status: 'Mapped (manual)',
        connection: ORCASEN,
        projects: [NODE],
        detected: { kind: 'several', candidates: [{ connection: ORCASEN, projects: [NODE] }] }
      })
    ],
    { 'repos.pick': { ok: false, message: 'Run Detect again first' } }
  )
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: 'Use OrcaSen' })
  assert.ok(view.find({ text: 'Run Detect again first' }))
  await view.unmount()
})

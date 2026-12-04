// Thin panel tests for Settings → Repos (spec §5.3) against a worker stubbed at plugin.request:
// which actions show per status, and which request is sent.
import type { RepoRow } from 'orca'
import { assert, mount, test } from 'orca/testing'
import { stubWorker as stubPanelWorker } from '../test/panel-stub'
import * as panel from './panel'

const ORCASEN = { id: 'c1', name: 'OrcaSen' }
const NODE = { id: '1', slug: 'node' }

/** A stubbed worker whose Repos tab lists `rows`, opened on Settings → Repos. */
function stubWorker(rows: RepoRow[], requests: Record<string, unknown> = {}) {
  return stubPanelWorker({
    'panel.takeTarget': { target: { screen: 'settings', tab: 'repos' } },
    'connections.list': { connections: [{ ...ORCASEN, org: 'orcasen', status: 'OK' }] },
    'repos.list': { repos: rows },
    ...requests
  })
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
  await view.press({ role: 'button', label: 'Edit projects' })
  assert.equal(view.valueOf(view.find({ label: 'node' })!), true)
  await view.toggle({ label: 'node-m4' })
  await view.press({ role: 'button', text: 'Save' })
  assert.deepEqual(sent.filter(({ name }) => name === 'repos.map'), [
    { name: 'repos.map', input: { projectId: 'p1', connectionId: 'c1', projectIds: ['1', '2'] } }
  ])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test("a mapped repo's actions fit a narrow panel: Edit projects and Detect again are icons, Not using Sentry keeps its words (#85)", async () => {
  const { host } = stubWorker([row({ status: 'Mapped (auto)', connection: ORCASEN, projects: [NODE] })])
  const view = await mount(panel, { host })

  assert.equal(view.find({ type: 'IconButton', label: 'Edit projects' })?.props.icon, 'edit')
  assert.equal(view.find({ type: 'IconButton', label: 'Detect again' })?.props.icon, 'search')
  assert.equal(view.find({ type: 'Button', text: 'Not using Sentry' })?.type, 'Button')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a repo Not using Sentry only offers to use Sentry again', async () => {
  const { host, sent } = stubWorker([row({ status: 'Not using Sentry' })], {
    'repos.unmarkNotUsingSentry': { ok: true }
  })
  const view = await mount(panel, { host })

  assert.equal(view.find({ role: 'button', label: 'Detect again' }), null)
  await view.press({ role: 'button', text: 'Use Sentry' })
  assert.ok(sent.some(({ name }) => name === 'repos.unmarkNotUsingSentry'))
  await view.unmount()
})

test('a repo on a remote host has no Detect again, and shows its line', async () => {
  const { host } = stubWorker([
    row({ remoteHost: true, lines: ["Pick a Sentry project (remote host, can't read git)"] })
  ])
  const view = await mount(panel, { host })

  assert.equal(view.find({ role: 'button', label: 'Detect again' }), null)
  assert.ok(view.find({ role: 'button', label: 'Map' }))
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

test('an edit that would unlink Linked issues asks first; Cancel saves nothing, confirming saves (§5.3)', async () => {
  const { host, sent } = stubWorker(
    [row({ status: 'Mapped (manual)', connection: ORCASEN, projects: [NODE, { id: '2', slug: 'node-m4' }] })],
    {
      'repos.projects': { ok: true, projects: [NODE, { id: '2', slug: 'node-m4' }] },
      'repos.unlinking': { count: 3, message: '3 Linked issues in project node-m4 will be unlinked' },
      'repos.map': { ok: true }
    }
  )
  const view = await mount(panel, { host })
  await view.press({ role: 'button', label: 'Edit projects' })
  await view.toggle({ label: 'node-m4' })
  await view.press({ role: 'button', text: 'Save' })
  assert.deepEqual(sent.filter(({ name }) => name === 'repos.unlinking').at(-1)?.input, {
    projectId: 'p1',
    connectionId: 'c1',
    projectIds: ['1']
  })
  assert.ok(view.find({ type: 'Callout', label: '3 Linked issues in project node-m4 will be unlinked' }))
  assert.equal(sent.filter(({ name }) => name === 'repos.map').length, 0)

  await view.press({ role: 'button', text: 'Cancel' })
  assert.equal(view.find({ type: 'Callout', label: '3 Linked issues in project node-m4 will be unlinked' }), null)
  await view.press({ role: 'button', text: 'Save' })
  await view.press({ role: 'button', text: 'Unlink and save' })
  assert.deepEqual(sent.filter(({ name }) => name === 'repos.map').map(({ input }) => input), [
    { projectId: 'p1', connectionId: 'c1', projectIds: ['1'] }
  ])
  await view.unmount()
})

test('marking a repo with Linked issues Not using Sentry asks first (§5.3)', async () => {
  const { host, sent } = stubWorker([row({ status: 'Mapped (auto)', connection: ORCASEN, projects: [NODE] })], {
    'repos.unlinking': { count: 1, message: '1 Linked issue in project node will be unlinked' },
    'repos.markNotUsingSentry': { ok: true }
  })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: 'Not using Sentry' })
  assert.deepEqual(sent.filter(({ name }) => name === 'repos.unlinking').at(-1)?.input, { projectId: 'p1' })
  assert.equal(sent.filter(({ name }) => name === 'repos.markNotUsingSentry').length, 0)
  await view.press({ role: 'button', text: 'Unlink and save' })
  assert.equal(sent.filter(({ name }) => name === 'repos.markNotUsingSentry').length, 1)
  await view.unmount()
})

test("Detect again's single match that would unlink shows its confirmation; Use it picks, Cancel dismisses (§5.1)", async () => {
  const { host, sent } = stubWorker(
    [
      row({
        status: 'Mapped (manual)',
        connection: ORCASEN,
        projects: [NODE, { id: '2', slug: 'node-m4' }],
        detected: { kind: 'confirm', candidate: { connection: ORCASEN, projects: [NODE] }, message: '1 Linked issue in project node-m4 will be unlinked' }
      })
    ],
    { 'repos.pick': { ok: true }, 'repos.dismissDetected': { ok: true } }
  )
  const view = await mount(panel, { host })
  assert.ok(view.find({ type: 'Callout', label: 'Detect again found OrcaSen · node' }))
  assert.ok(view.find({ text: '1 Linked issue in project node-m4 will be unlinked' }))
  await view.press({ role: 'button', text: 'Use it' })
  assert.deepEqual(sent.filter(({ name }) => name === 'repos.pick').map(({ input }) => input), [{ projectId: 'p1', connectionId: 'c1' }])
  await view.press({ role: 'button', text: 'Cancel' })
  assert.deepEqual(sent.filter(({ name }) => name === 'repos.dismissDetected').map(({ input }) => input), [{ projectId: 'p1' }])
  await view.unmount()
})

test("a mapped repo's row has the On-merge dropdown; changing it sends the action (§9.1)", async () => {
  const { host, sent } = stubWorker(
    [
      row({ status: 'Mapped (manual)', connection: ORCASEN, projects: [NODE], onMerge: 'next-release' }),
      row({ projectId: 'p2', name: 'other' })
    ],
    { 'repos.setOnMerge': { ok: true } }
  )
  const view = await mount(panel, { host })
  const dropdowns = view.findAll({ type: 'Select', label: 'On merge' })
  assert.equal(dropdowns.length, 1)
  assert.equal(dropdowns[0]!.props.value, 'next-release')
  assert.deepEqual(
    (dropdowns[0]!.props.options as { label: string }[]).map((o) => o.label),
    ['Resolve in next release', 'Resolve', 'Off']
  )
  await view.select({ type: 'Select', label: 'On merge' }, 'off')
  assert.deepEqual(sent.filter(({ name }) => name === 'repos.setOnMerge'), [{ name: 'repos.setOnMerge', input: { projectId: 'p1', action: 'off' } }])
  await view.unmount()
})

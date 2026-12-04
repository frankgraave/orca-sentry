// Thin panel tests for Settings → Connections (spec §7.6, §4) against a worker stubbed at
// plugin.request: which buttons show in which state, and which request is sent.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

type Status = 'OK' | 'Rejected' | 'Unreachable'

/** A stubbed worker with one Connection, the target the panel takes, and every request it got. */
function stubWorker(options: { status?: Status; target?: unknown; requests?: Record<string, unknown> } = {}) {
  const sent: { name: string; input: unknown }[] = []
  const record =
    (name: string, answer: unknown) =>
    (input: unknown) => {
      sent.push({ name, input })
      return typeof answer === 'function' ? (answer as (i: unknown) => unknown)(input) : answer
    }
  const answers: Record<string, unknown> = {
    'inbox.get': { shownRepo: null, shownWorktree: null },
    'repos.list': { repos: [] },
    'repos.scan': { ok: true },
    'panel.takeTarget': { target: options.target ?? { screen: 'settings', tab: 'connections' } },
    'connections.list': {
      connections: options.status
        ? [{ id: 'c1', name: 'OrcaSen', org: 'orcasen', status: options.status }]
        : []
    },
    ...options.requests
  }
  const requests = Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, record(name, answer)]))
  return { host: mockHost({ requests }), sent }
}

test('the status bar target opens Settings → Connections, where a Rejected Connection asks for a new token', async () => {
  const { host } = stubWorker({ status: 'Rejected' })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: 'Token rejected – replace token' }))
  assert.ok(view.find({ role: 'button', text: 'Replace token' }))
  assert.ok(view.find({ role: 'button', text: 'Rename' }))
  assert.ok(view.find({ role: 'button', text: 'Remove' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('an OK Connection shows no rejected line', async () => {
  const { host } = stubWorker({ status: 'OK' })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: 'OK' }))
  assert.equal(view.find({ text: 'Token rejected – replace token' }), null)
  await view.unmount()
})

test('adding with one org picks it, names it after the org, and sends the token with both', async () => {
  const { host, sent } = stubWorker({
    requests: {
      'connections.orgs': { ok: true, orgs: [{ slug: 'orcasen', name: 'OrcaSen' }] },
      'connections.add': { ok: true, id: 'c2' }
    }
  })
  const view = await mount(panel, { host })

  await view.type({ label: 'Token' }, 'sntryu_x')
  await view.press({ role: 'button', text: 'Continue' })
  assert.equal(view.valueOf(view.find({ label: 'Organization' })!), 'orcasen')
  assert.equal(view.valueOf(view.find({ label: 'Name' })!), 'OrcaSen')
  await view.press({ role: 'button', text: 'Add Connection' })

  assert.deepEqual(sent.at(-1), {
    name: 'connections.add',
    input: { token: 'sntryu_x', org: 'orcasen', name: 'OrcaSen' }
  })
  assert.ok(view.find({ role: 'button', text: 'Continue' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a refused token shows the worker\'s message on the form', async () => {
  const { host } = stubWorker({
    requests: { 'connections.orgs': { ok: false, message: 'Sentry rejected this token' } }
  })
  const view = await mount(panel, { host })

  await view.type({ label: 'Token' }, 'sntryu_x')
  await view.press({ role: 'button', text: 'Continue' })
  assert.ok(view.find({ text: 'Sentry rejected this token' }))
  await view.unmount()
})

test('Replace token sends the new token for that Connection', async () => {
  const { host, sent } = stubWorker({
    status: 'Rejected',
    requests: { 'connections.replaceToken': { ok: false, message: "This token can't reach OrcaSen" } }
  })
  const view = await mount(panel, { host })

  await view.press({ role: 'button', text: 'Replace token' })
  await view.type({ label: 'New token' }, 'sntryu_new')
  await view.press({ role: 'button', text: 'Save token' })
  assert.deepEqual(sent.at(-1), { name: 'connections.replaceToken', input: { id: 'c1', token: 'sntryu_new' } })
  assert.ok(view.find({ text: "This token can't reach OrcaSen" }))
  await view.unmount()
})

test('Remove asks first, with the counts, then sends the removal (§4.4)', async () => {
  const { host, sent } = stubWorker({
    status: 'OK',
    requests: {
      'connections.removal': { repoMappings: 0, linkedIssues: 0, unfinishedOnMergeRuns: 0 },
      'connections.remove': { ok: true }
    }
  })
  const view = await mount(panel, { host })

  await view.press({ role: 'button', text: 'Remove' })
  assert.ok(
    view.find({
      text: 'This removes 0 Repo mappings, 0 Linked issues, 0 unfinished On-merge runs. Nothing changes in Sentry.'
    })
  )
  assert.notEqual(sent.at(-1)?.name, 'connections.remove')
  await view.press({ role: 'button', text: 'Remove Connection' })
  assert.deepEqual(sent.at(-1), { name: 'connections.remove', input: { id: 'c1' } })
  await view.unmount()
})

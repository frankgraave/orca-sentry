// Thin panel tests (spec §12.2) against a worker stubbed at plugin.request.
import { assert, mount, test } from 'orca/testing'
import { stubWorker } from '../test/panel-stub'
import * as panel from './panel'

test('takes the status bar target when it opens and when the worker says one is pending', async () => {
  let taken = 0
  const { host } = stubWorker({
    'panel.takeTarget': () => {
      taken += 1
      return { target: { screen: 'inbox' } }
    }
  })
  const view = await mount(panel, { host })
  assert.equal(taken, 1)

  await view.post('panel.targetPending', {})
  assert.equal(taken, 2)
  assert.ok(view.find({ text: 'Open a worktree in a repo that uses Sentry' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a hidden panel leaves the status bar target until the person can see it', async () => {
  let taken = 0
  const { host } = stubWorker({
    'panel.takeTarget': () => {
      taken += 1
      return { target: { screen: 'inbox' } }
    }
  })
  const view = await mount(panel, { host, visible: false })
  await view.post('panel.targetPending', {})
  assert.equal(taken, 0)

  await view.setVisible(true)
  assert.equal(taken, 1)

  await view.setVisible(false)
  await view.setVisible(true)
  assert.equal(taken, 1)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('with no shown repo, the Inbox asks to open a worktree in a repo that uses Sentry', async () => {
  const { host } = stubWorker()
  const view = await mount(panel, { host })

  assert.equal(view.find({ role: 'heading' })?.text, 'Sentry')
  assert.ok(view.find({ text: 'Open a worktree in a repo that uses Sentry' }))
  assert.deepEqual(host.callsOf('plugin.request'), [
    { name: 'inbox.get' },
    { name: 'connections.list' },
    { name: 'repos.list' },
    { name: 'repos.scan' },
    { name: 'panel.takeTarget' },
    // Showing the panel marks every On-merge run seen (§6.7).
    { name: 'panel.visible', input: { visible: true } }
  ])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

// Thin panel tests (spec §12.2) against a worker stubbed at plugin.request.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

test('with no shown repo, the Inbox asks to open a worktree in a repo that uses Sentry', async () => {
  const host = mockHost({ requests: { 'inbox.get': () => ({ shownRepo: null }) } })
  const view = await mount(panel, { host })

  assert.equal(view.find({ role: 'heading' })?.text, 'Sentry')
  assert.ok(view.find({ text: 'Open a worktree in a repo that uses Sentry' }))
  assert.deepEqual(host.callsOf('plugin.request'), [{ name: 'inbox.get' }])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

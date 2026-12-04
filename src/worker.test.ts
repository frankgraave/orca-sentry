// Runs src/worker.ts's activate(orca) over a mock host, as Orca would.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('with no shown repo, the status bar shows the base text and the Inbox has no repo', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  try {
    assert.deepEqual(host.callsOf('statusBar.update').at(-1), {
      id: 'sentry',
      text: '–',
      icon: 'bug',
      tone: 'neutral',
      tooltip: 'Sentry: open a worktree in a repo that uses Sentry'
    })
    assert.deepEqual(await worker.request('inbox.get'), {
      shownRepo: null,
      shownWorktree: null,
      connection: null,
      updatedAt: null,
      inbox: null,
      mine: null,
      linked: null,
      skipped: 0,
      noAccess: false,
      banners: []
    })
    assert.deepEqual(worker.refusals, [])
  } finally {
    // A failed assertion still stops the worker's timers, or the test run never ends.
    await worker.deactivate()
  }
})

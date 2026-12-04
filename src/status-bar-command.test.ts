// The status bar command (spec §6.7 Click target), run through mountWorker. A fake `orca` CLI on
// PATH stands in for Orca's: it records its arguments and exits with the code a test sets.
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { mock } from 'node:test'
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const BASE_TOOLTIP = 'Sentry: open a worktree in a repo that uses Sentry'
const COMMAND = 'sentry.openFromStatusBar'

let dir: string
let savedPath: string | undefined
let savedUserData: string | undefined

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fake-orca-'))
  savedPath = process.env.PATH
  savedUserData = process.env.ORCA_USER_DATA_PATH
  process.env.PATH = `${dir}${delimiter}${savedPath ?? ''}`
  delete process.env.ORCA_USER_DATA_PATH
})

afterEach(async () => {
  process.env.PATH = savedPath
  if (savedUserData === undefined) delete process.env.ORCA_USER_DATA_PATH
  else process.env.ORCA_USER_DATA_PATH = savedUserData
  mock.timers.reset()
  await rm(dir, { recursive: true, force: true })
})

async function fakeOrca(exitCode: number): Promise<void> {
  const script = `#!/bin/sh\necho "$@" > "${join(dir, 'args')}"\nexit ${exitCode}\n`
  await writeFile(join(dir, 'orca'), script)
  await chmod(join(dir, 'orca'), 0o755)
}

const lastTooltip = (host: ReturnType<typeof mockHost>) =>
  (host.callsOf('statusBar.update').at(-1) as { tooltip?: string }).tooltip

test('a click shows the panel through the orca CLI and leaves the Inbox as the target', async () => {
  await fakeOrca(0)
  const host = mockHost()
  const worker = await mountWorker(main, { host })

  await worker.command(COMMAND)

  assert.equal((await readFile(join(dir, 'args'), 'utf8')).trim(), 'plugin open local.sentry --panel sentry')
  assert.deepEqual(
    worker.posts.filter(({ event }) => event === 'panel.targetPending'),
    [{ event: 'panel.targetPending', payload: {} }]
  )
  assert.equal(lastTooltip(host), BASE_TOOLTIP)
  assert.deepEqual(await worker.request('panel.takeTarget'), { target: { screen: 'inbox' } })
  assert.deepEqual(await worker.request('panel.takeTarget'), { target: null })
  await worker.deactivate()
})

test('when the CLI fails, the tooltip says where the panel is until the target is taken', async () => {
  await fakeOrca(1)
  const host = mockHost()
  const worker = await mountWorker(main, { host })

  await worker.command(COMMAND)

  assert.equal(lastTooltip(host), `${BASE_TOOLTIP}\nOpen the Sentry panel in the right sidebar`)
  assert.ok(worker.logs.some((line) => line.includes('orca plugin open')), worker.logs.join('\n'))
  assert.deepEqual(await worker.request('panel.takeTarget'), { target: { screen: 'inbox' } })
  assert.equal(lastTooltip(host), BASE_TOOLTIP)
  await worker.deactivate()
})

test('a target nobody takes is dropped 5 minutes after the click', async () => {
  await fakeOrca(1)
  mock.timers.enable({ apis: ['setTimeout'] })
  const host = mockHost()
  const worker = await mountWorker(main, { host })

  await worker.command(COMMAND)
  mock.timers.tick(5 * 60 * 1000)

  assert.equal(lastTooltip(host), BASE_TOOLTIP)
  assert.deepEqual(await worker.request('panel.takeTarget'), { target: null })
  await worker.deactivate()
})

test('with a Rejected Connection, a click targets Settings → Connections (§6.7 signal 1)', async () => {
  await fakeOrca(0)
  const host = mockHost({
    storage: {
      connections: [
        {
          id: 'c1',
          name: 'OrcaSen',
          apiBaseUrl: 'https://de.sentry.io',
          orgSlug: 'orcasen',
          orgId: '1',
          userId: '2',
          status: 'Rejected'
        }
      ]
    },
    secrets: { 'connection:c1:token': 'sntryu_test' }
  })
  const worker = await mountWorker(main, { host })

  await worker.command(COMMAND)
  assert.deepEqual(await worker.request('panel.takeTarget'), {
    target: { screen: 'settings', tab: 'connections' }
  })
  await worker.deactivate()
})

// Fix in worktree (spec §7.5, §8.1) and its settings (§8.3, §7.6 Fix), through the worker against
// the fake Sentry and a mocked workspace.create.
import { assert, hostError, test } from 'orca/testing'
import { DEFAULT_TEMPLATE } from './prompt'
import { startWorker, useFakeSentry } from '../test/worker-harness'

useFakeSentry()

/** The recorded regressed Sentry issue NODE-3 (test/fixtures/sentry/issue.json). */
const NODE_3 = '165637815'
const FIX = { issueId: NODE_3, name: 'sentry/node-3-error-payment-provider-timeout', agent: 'claude', prompt: 'Fix NODE-3' } as const

test('Fix in worktree creates the worktree in the target repo with the agent and prompt, opens it, and links the Sentry issue to the id Orca returns (§7.5, §8.1)', async () => {
  const { host, worker } = await startWorker({ results: { 'workspace.create': { workspaceId: 'api-2' } } })
  assert.deepEqual(await worker.request('issue.fix', FIX), { ok: true, worktree: { id: 'api-2', name: 'api-2' } })
  // No baseBranch: Orca's own rule picks the base.
  assert.deepEqual(host.callsOf('workspace.create'), [
    { projectId: 'api', name: FIX.name, agent: 'claude', prompt: 'Fix NODE-3', open: true }
  ])
  const record = host.data().storage['worktree:api-2'] as { links: { issueId: string }[]; metadata: { repoId: string; path: string; branch: string } }
  assert.deepEqual(record.links.map((l) => l.issueId), [NODE_3])
  assert.deepEqual([record.metadata.repoId, record.metadata.path, record.metadata.branch], ['api', '/x', 'c'])
})

test('with no agent, workspace.create gets neither agent nor prompt (§7.5)', async () => {
  const { host, worker } = await startWorker({ results: { 'workspace.create': { workspaceId: 'api-2' } } })
  await worker.request('issue.fix', { ...FIX, agent: 'none' })
  assert.deepEqual(host.callsOf('workspace.create'), [{ projectId: 'api', name: FIX.name, open: true }])
})

test('a new worktree Orca does not list yet is linked without reading git at an unknown path (§8.1)', async () => {
  const { host, worker } = await startWorker({ results: { 'workspace.create': { workspaceId: 'api-9' } } })
  assert.deepEqual(await worker.request('issue.fix', FIX), { ok: true, worktree: { id: 'api-9', name: FIX.name } })
  const record = host.data().storage['worktree:api-9'] as { links: { issueId: string }[]; metadata: Record<string, unknown> }
  assert.deepEqual(record.links.map((l) => l.issueId), [NODE_3])
  assert.deepEqual(record.metadata, { repoId: 'api', path: '', branch: null })
})

test("Orca's error from workspace.create comes back for the Callout, and nothing is linked (§7.5)", async () => {
  const { host, worker } = await startWorker({
    results: {
      'workspace.create': () => {
        throw hostError('action_failed', 'Orca could not complete this action')
      }
    }
  })
  const result = await worker.request('issue.fix', FIX)
  assert.equal(!result.ok && result.message, "Couldn't create the worktree: Orca could not complete this action")
  assert.deepEqual(Object.keys(host.data().storage).filter((k) => k.startsWith('worktree:')), [])
})

test('Fix in worktree is not offered on a repo on an SSH or runtime host (§7.5)', async () => {
  const remote = {
    'project.list': { projects: [{ id: 'api', name: 'api', kind: 'git', hostId: 'ssh:box', path: '/repos/api' }], truncated: false }
  }
  const { host, worker } = await startWorker({ results: remote })
  const shown = await worker.request('issue.get', { issueId: NODE_3 })
  assert.ok(shown.ok)
  assert.equal(shown.issue.canFix, false)
  const result = await worker.request('issue.fix', FIX)
  assert.equal(result.ok, false)
  assert.equal(host.callsOf('workspace.create').length, 0)
})

test('Fix in worktree is offered on a repo on this machine (§7.5)', async () => {
  const { worker } = await startWorker()
  const view = await worker.request('issue.get', { issueId: NODE_3 })
  assert.ok(view.ok)
  assert.equal(view.issue.canFix, true)
})

test('the prompt template and default agent are stored only when changed; Reset deletes them (§8.3)', async () => {
  const { host, worker } = await startWorker()
  assert.deepEqual(await worker.request('fix.settings'), { template: DEFAULT_TEMPLATE, templateChanged: false, agent: 'claude', agentChanged: false })

  await worker.request('fix.save', { template: 'Fix {{shortId}}', agent: 'codex' })
  assert.equal(host.data().storage.promptTemplate, 'Fix {{shortId}}')
  assert.equal(host.data().storage.defaultAgent, 'codex')
  assert.deepEqual(await worker.request('fix.settings'), { template: 'Fix {{shortId}}', templateChanged: true, agent: 'codex', agentChanged: true })

  // Saving the built-in value is no change: nothing stays stored, so upgrades can improve it.
  await worker.request('fix.save', { agent: 'claude' })
  assert.equal(host.data().storage.defaultAgent, undefined)

  // Reset to default deletes the stored value.
  assert.deepEqual(await worker.request('fix.save', { template: null }), {
    template: DEFAULT_TEMPLATE,
    templateChanged: false,
    agent: 'claude',
    agentChanged: false
  })
  assert.equal(host.data().storage.promptTemplate, undefined)
})

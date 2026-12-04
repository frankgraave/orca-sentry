// The Regression warning for a Linked issue (spec §6.4), status bar signal 2 and its click target
// (§6.7), and the Issue screen's target repo for a Linked issue (§7.4), through the worker.
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, assert, beforeEach, test } from 'orca/testing'
import { issue, NODE, NODE_M4, sentry, settle, startWorker, until, useFakeSentry } from '../test/worker-harness'

useFakeSentry()

// A fake `orca` CLI on PATH, so the status bar command never reaches a real Orca.
let dir: string
let savedPath: string | undefined
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fake-orca-'))
  await writeFile(join(dir, 'orca'), '#!/bin/sh\nexit 0\n')
  await chmod(join(dir, 'orca'), 0o755)
  savedPath = process.env.PATH
  process.env.PATH = `${dir}${delimiter}${savedPath ?? ''}`
})
afterEach(async () => {
  process.env.PATH = savedPath
  await rm(dir, { recursive: true, force: true })
})

const LINKED = 'GET /api/0/organizations/{org}/issues/?project=-1' as const
const at = (iso: string) => Date.parse(iso)
const link = (issueId: string, fields: Record<string, unknown> = {}) => ({
  connectionId: 'c1',
  issueId,
  shortId: `NODE-${issueId}`,
  projectId: NODE,
  linkedAt: at('2026-12-01T00:00:00Z'),
  acknowledgedAt: null,
  ...fields
})
const metadata = (fields: Record<string, unknown> = {}) => ({ repoId: 'api', path: '/w', branch: 'b', headSha: 'h', baseAtLink: 'b0', ...fields })
/** A regressed Sentry issue whose detail has these `set_regression` times. */
function regressed(id: string, regressions: string[]) {
  sentry.set(`GET /api/0/organizations/{org}/issues/${id}/` as const, {
    ...issue(id, { substatus: 'regressed' }),
    firstSeen: '2026-11-01T00:00:00Z',
    activity: regressions.map((when, i) => ({ id: `${id}${i}`, type: 'set_regression', dateCreated: when, data: {} }))
  })
  return issue(id, { substatus: 'regressed' })
}
const statusBar = (host: { callsOf(name: string): unknown[] }) =>
  host.callsOf('statusBar.update').at(-1) as { text: string; icon: string; tone: string; tooltip: string }

test('the warning fires only when the newest set_regression is later than both linkedAt and acknowledgedAt (§6.4, §12.5 item 2)', async () => {
  sentry.set(LINKED, [
    regressed('1', ['2026-11-20T00:00:00Z', '2026-12-02T00:00:00Z']),
    // Already regressed when it was linked: no warning.
    regressed('2', ['2026-11-30T00:00:00Z']),
    // Regressed after the link, but acknowledged after that.
    regressed('3', ['2026-12-02T00:00:00Z']),
    issue('4', { substatus: 'ongoing' })
  ])
  const { host } = await startWorker({
    storage: {
      'worktree:api-1': {
        links: [link('1'), link('2'), link('3', { acknowledgedAt: at('2026-12-03T00:00:00Z') }), link('4')],
        metadata: metadata()
      }
    }
  })
  await until(() => statusBar(host).text.includes('regressed'))
  await settle()
  // The Inbox count follows after ` · ` (§6.7); `refresh` stands in for `rotate` until #59.
  const shown = statusBar(host)
  assert.match(shown.text, /^NODE-1 regressed · \S+$/)
  assert.deepEqual([shown.icon, shown.tone], ['refresh', 'danger'])
  assert.match(shown.tooltip, /^NODE-1 regressed\n/)
  // Only a Linked issue showing substatus=regressed gets its detail fetched (§6.4).
  assert.equal(sentry.requests.filter((r) => r.path.endsWith('/issues/4/')).length, 0)
})

test('several warnings count distinct Sentry issues; a click opens the newest; opening it acknowledges every link of it (§6.7 signal 2)', async () => {
  sentry.set(LINKED, [regressed('1', ['2026-12-02T00:00:00Z']), regressed('2', ['2026-12-03T00:00:00Z'])])
  const { host, worker } = await startWorker({
    storage: {
      'worktree:api-1': { links: [link('1'), link('2')], metadata: metadata() },
      'worktree:api-2': { links: [link('2')], metadata: metadata({ path: '/x' }) }
    }
  })
  await until(() => statusBar(host).text.startsWith('2 regressed'))

  await worker.command('sentry.openFromStatusBar')
  assert.deepEqual(await worker.request('panel.takeTarget'), { target: { screen: 'issue', issueId: '2' } })
  const before = Date.now()
  await worker.request('issue.get', { issueId: '2' })
  const stored = host.data().storage as Record<string, { links: { issueId: string; acknowledgedAt: number | null }[] }>
  for (const id of ['api-1', 'api-2']) {
    assert.ok(stored[`worktree:${id}`]!.links.find((l) => l.issueId === '2')!.acknowledgedAt! >= before, id)
  }
  assert.match(statusBar(host).text, /^NODE-1 regressed · /)

  await worker.command('sentry.openFromStatusBar')
  assert.deepEqual(await worker.request('panel.takeTarget'), { target: { screen: 'issue', issueId: '1' } })
})

test('unlinking ends the warning; the Undo writes the link back and the warning returns (§6.4)', async () => {
  sentry.set(LINKED, [regressed('165637815', ['2026-12-02T00:00:00Z'])])
  const { host, worker } = await startWorker({
    storage: { 'worktree:api-1': { links: [link('165637815', { shortId: 'NODE-3' })], metadata: metadata() } }
  })
  await until(() => statusBar(host).text.startsWith('NODE-3 regressed'))
  const unlinked = await worker.request('issue.unlink', { issueId: '165637815' })
  assert.ok(unlinked.ok)
  assert.ok(!statusBar(host).text.includes('regressed'), statusBar(host).text)
  await worker.request('issue.undo', { feedbackId: unlinked.feedback.id })
  assert.match(statusBar(host).text, /^NODE-3 regressed · /)
})

test("a Linked issue outside the shown repo's projects opens on its most recently linked worktree's repo (§7.4 target repo)", async () => {
  // The repo `web` is mapped to NODE_M4; the shown repo `api` to NODE only.
  sentry.set('GET /api/0/organizations/{org}/issues/{id}/', { ...(await recordedIssue()), project: { id: NODE_M4, slug: 'm4' } })
  const { worker } = await startWorker({
    storage: {
      repos: {
        api: { mapping: { connectionId: 'c1', projectIds: [NODE], origin: 'manual' } },
        web: { mapping: { connectionId: 'c1', projectIds: [NODE_M4], origin: 'manual' } }
      },
      'worktree:web-1': {
        links: [link('165637815', { shortId: 'NODE-3', projectId: NODE_M4, linkedAt: 2 })],
        metadata: metadata({ repoId: 'web', path: '/v' })
      },
      'worktree:web-2': {
        links: [link('165637815', { shortId: 'NODE-3', projectId: NODE_M4, linkedAt: 1 })],
        metadata: metadata({ repoId: 'web', path: '/u' })
      }
    }
  })
  const result = await worker.request('issue.get', { issueId: '165637815' })
  assert.ok(result.ok, !result.ok ? result.message : '')
  // Link and Unlink are hidden; the solid button opens that worktree, and the source reads from it.
  assert.equal(result.issue.link, null)
  assert.equal(result.issue.linkedHere, true)
  assert.deepEqual(result.issue.openWorktree, { id: 'web-1', name: 'web-1' })
  assert.deepEqual(result.issue.source, { kind: 'worktree', worktree: { id: 'web-1', name: 'web-1' } })

  assert.deepEqual(await worker.request('issue.openWorktree', { worktreeId: 'web-1' }), { ok: true })
})

test('"Linked here" and Open <worktree> follow a link in the shown worktree (§7.4)', async () => {
  const { worker } = await startWorker()
  let result = await worker.request('issue.get', { issueId: '165637815' })
  assert.ok(result.ok)
  assert.equal(result.issue.linkedHere, false)
  assert.equal(result.issue.openWorktree, null)
  await worker.request('issue.link', { issueId: '165637815' })
  result = await worker.request('issue.get', { issueId: '165637815' })
  assert.ok(result.ok)
  assert.equal(result.issue.linkedHere, true)
  assert.deepEqual(result.issue.openWorktree, { id: 'api-1', name: 'api-1' })
})

async function recordedIssue() {
  const { readFile } = await import('node:fs/promises')
  return JSON.parse(await readFile(new URL('../test/fixtures/sentry/issue.json', import.meta.url), 'utf8')).body
}

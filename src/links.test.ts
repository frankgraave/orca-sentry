// Linked issues (spec §8.1, §2.1, §7.4 Info) through the worker's requests, against the fake Sentry
// and a real git repo standing in for worktree api-1.
import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { NODE_M4, sentry, startWorker, useFakeSentry } from '../test/worker-harness'

useFakeSentry()

/** The recorded regressed Sentry issue NODE-3, in project NODE (test/fixtures/sentry/issue.json). */
const NODE_3 = '165637815'
const DETAIL = 'GET /api/0/organizations/{org}/issues/{id}/' as const

/** A git repo with one commit; `remoteRef` also points `origin/<remoteRef>` at a second one. */
async function gitRepo({ remoteRef }: { remoteRef?: 'HEAD' | 'main' | 'master' } = {}) {
  const path = await mkdtemp(join(tmpdir(), 'worktree-'))
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', path, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'fix')
  git('remote', 'add', 'origin', 'https://github.com/acme/api.git')
  await writeFile(join(path, 'a.txt'), 'a')
  git('add', '.')
  git('commit', '-q', '-m', 'base')
  const base = git('rev-parse', 'HEAD')
  if (remoteRef === 'HEAD') {
    git('update-ref', 'refs/remotes/origin/main', base)
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  } else if (remoteRef) {
    git('update-ref', `refs/remotes/origin/${remoteRef}`, base)
  }
  await writeFile(join(path, 'a.txt'), 'b')
  git('commit', '-q', '-am', 'fix')
  return { path, base, head: git('rev-parse', 'HEAD') }
}

const worktreeRecord = (host: { data(): { storage: Record<string, unknown> } }, id = 'api-1') =>
  host.data().storage[`worktree:${id}`] as { links: Record<string, unknown>[]; metadata?: Record<string, unknown> } | undefined

test("Link stores the Linked issue with its project id, and at a worktree's first link its Worktree metadata (§8.1, §2.1)", async () => {
  const repo = await gitRepo({ remoteRef: 'HEAD' })
  const { host, worker } = await startWorker({ worktree: { path: repo.path } })
  const before = Date.now()
  assert.deepEqual(await worker.request('issue.link', { issueId: NODE_3 }), { ok: true })

  const record = worktreeRecord(host)!
  assert.equal(record.links.length, 1)
  const [link] = record.links
  assert.deepEqual({ ...link, linkedAt: undefined }, {
    connectionId: 'c1',
    issueId: NODE_3,
    shortId: 'NODE-3',
    projectId: '4512539982823504',
    linkedAt: undefined,
    acknowledgedAt: null
  })
  assert.ok((link!.linkedAt as number) >= before)
  assert.deepEqual(record.metadata, { repoId: 'api', path: repo.path, branch: 'b', headSha: repo.head, baseAtLink: repo.base })
})

test('base at link is the first of <remote>/HEAD, /main, /master, and missing without any (§8.1, §9.2)', async () => {
  for (const [remoteRef, hasBase] of [['main', true], ['master', true], [undefined, false]] as const) {
    const repo = await gitRepo({ remoteRef })
    const { host, worker } = await startWorker({ worktree: { path: repo.path } })
    await worker.request('issue.link', { issueId: NODE_3 })
    assert.equal(worktreeRecord(host)!.metadata!.baseAtLink, hasBase ? repo.base : null, String(remoteRef))
    await worker.deactivate()
  }
})

test('an SSH or runtime worktree gets Worktree metadata without SHAs (§8.1)', async () => {
  const { host, worker } = await startWorker({ worktree: { hostId: 'ssh:box', path: '/remote/api' } })
  assert.deepEqual(await worker.request('issue.link', { issueId: NODE_3 }), { ok: true })
  assert.deepEqual(worktreeRecord(host)!.metadata, { repoId: 'api', path: '/remote/api', branch: 'b' })
})

test("only Sentry issues from the worktree repo's own Repo mapping can be linked (§8.1, §12.5 item 6)", async () => {
  const { host, worker } = await startWorker({ projectIds: [NODE_M4] })
  const result = await worker.request('issue.link', { issueId: NODE_3 })
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.message, "This Sentry issue isn't in api's Sentry projects")
  assert.equal(worktreeRecord(host), undefined)
})

test('links are many-to-many: a worktree holds several, and a Sentry issue can be linked in several worktrees (§2.2)', async () => {
  const repo = await gitRepo({ remoteRef: 'main' })
  const other = { connectionId: 'c1', issueId: '777', shortId: 'NODE-7', projectId: '4512539982823504', linkedAt: 1, acknowledgedAt: null }
  const elsewhere = { ...other, issueId: NODE_3, shortId: 'NODE-3' }
  // Issue 777 isn't on the fake Sentry; without this its detail fetch would answer with NODE-3.
  sentry.set('GET /api/0/organizations/{org}/issues/777/', { detail: 'Not found' }, { status: 404 })
  const { host, worker } = await startWorker({
    worktree: { path: repo.path },
    storage: {
      'worktree:api-1': { links: [other], metadata: { repoId: 'api', path: repo.path, branch: 'b', headSha: repo.head, baseAtLink: repo.base } },
      'worktree:api-2': { links: [elsewhere], metadata: { repoId: 'api', path: '/elsewhere', branch: 'c', baseAtLink: null } }
    }
  })
  await worker.request('issue.link', { issueId: NODE_3 })
  assert.deepEqual(worktreeRecord(host)!.links.map((l) => l.issueId), ['777', NODE_3])
  assert.deepEqual(worktreeRecord(host, 'api-2')!.links, [elsewhere])
  // A second Link of the same Sentry issue in the same worktree adds nothing.
  await worker.request('issue.link', { issueId: NODE_3 })
  assert.equal(worktreeRecord(host)!.links.length, 2)
})

test('with no shown worktree, Link is refused (§7.4)', async () => {
  const { host, worker } = await startWorker()
  await worker.emit('workspace.removed', { workspaceId: 'api-1', kind: 'worktree', path: '/w' })
  const result = await worker.request('issue.link', { issueId: NODE_3 })
  assert.equal(!result.ok && result.message, 'Open a worktree in api to link this Sentry issue')
  assert.equal(worktreeRecord(host), undefined)
})

test('Unlink deletes only the Linked issue; its Undo writes the record back unchanged (§7.4 Info, §8.1)', async () => {
  const link = { connectionId: 'c1', issueId: NODE_3, shortId: 'NODE-3', projectId: '4512539982823504', linkedAt: 5, acknowledgedAt: 7 }
  const metadata = { repoId: 'api', path: '/w', branch: 'b', headSha: 'abc', baseAtLink: 'def' }
  const { host, worker } = await startWorker({ storage: { 'worktree:api-1': { links: [link], metadata } } })

  const unlinked = await worker.request('issue.unlink', { issueId: NODE_3 })
  assert.ok(unlinked.ok)
  assert.equal(unlinked.feedback.message, 'Unlinked from api-1')
  assert.deepEqual(worktreeRecord(host), { links: [], metadata })

  assert.deepEqual(await worker.request('issue.undo', { feedbackId: unlinked.feedback.id }), { ok: true })
  assert.deepEqual(worktreeRecord(host), { links: [link], metadata })
  assert.equal(sentry.requests.filter((r) => r.method !== 'GET').length, 0)
})

test('the Issue screen says whether the Sentry issue is linked here, and which worktree Link would use (§7.4)', async () => {
  sentry.set(DETAIL, { ...(await recorded()), id: NODE_3 })
  const { worker } = await startWorker()
  let result = await worker.request('issue.get', { issueId: NODE_3 })
  assert.ok(result.ok)
  assert.deepEqual(result.issue.link, { worktree: { id: 'api-1', name: 'api-1' }, linked: false })

  await worker.request('issue.link', { issueId: NODE_3 })
  result = await worker.request('issue.get', { issueId: NODE_3 })
  assert.ok(result.ok)
  assert.deepEqual(result.issue.link, { worktree: { id: 'api-1', name: 'api-1' }, linked: true })
})

async function recorded() {
  const { readFile } = await import('node:fs/promises')
  return JSON.parse(await readFile(new URL('../test/fixtures/sentry/issue.json', import.meta.url), 'utf8')).body
}

test('the Activity timeline lists each link as "linked in Orca", in any worktree (§6.1, §7.4 Activity)', async () => {
  const elsewhere = { connectionId: 'c1', issueId: NODE_3, shortId: 'NODE-3', projectId: '4512539982823504', linkedAt: Date.parse('2026-12-04T08:00:00Z'), acknowledgedAt: null }
  const { worker } = await startWorker({
    storage: { 'worktree:api-2': { links: [elsewhere], metadata: { repoId: 'api', path: '/x', branch: 'c', baseAtLink: null } } }
  })
  const result = await worker.request('issue.get', { issueId: NODE_3 })
  assert.ok(result.ok)
  assert.deepEqual(
    result.issue.activity.filter((a) => a.kind === 'linked'),
    [{ id: 'link:api-2', kind: 'linked', text: 'Linked in Orca to api-2', at: '2026-12-04T08:00:00.000Z', by: null }]
  )
})

test('opening a merged Sentry issue acknowledges links still holding its old id (§6.4)', async () => {
  // Sentry serves the old id 1 with the surviving NODE-3.
  sentry.set('GET /api/0/organizations/{org}/issues/1/', await recorded())
  const old = { connectionId: 'c1', issueId: '1', shortId: 'NODE-1', projectId: '4512539982823504', linkedAt: 1, acknowledgedAt: null }
  const { host, worker } = await startWorker({
    storage: { 'worktree:api-2': { links: [old], metadata: { repoId: 'api', path: '/x', branch: 'c', baseAtLink: null } } }
  })
  const before = Date.now()
  await worker.request('issue.get', { issueId: '1' })
  const [link] = worktreeRecord(host, 'api-2')!.links
  assert.ok((link!.acknowledgedAt as number) >= before)
})

test("Unlink's Undo is refused once the worktree is gone (§7.4 Info, §8.1)", async () => {
  const link = { connectionId: 'c1', issueId: NODE_3, shortId: 'NODE-3', projectId: '4512539982823504', linkedAt: 5, acknowledgedAt: null }
  const { host, worker } = await startWorker({
    storage: { 'worktree:api-1': { links: [link], metadata: { repoId: 'api', path: '/w', branch: 'b', baseAtLink: null } } }
  })
  const unlinked = await worker.request('issue.unlink', { issueId: NODE_3 })
  assert.ok(unlinked.ok)
  await worker.emit('workspace.removed', { workspaceId: 'api-1', kind: 'worktree', path: '/w' })
  const undone = await worker.request('issue.undo', { feedbackId: unlinked.feedback.id })
  assert.equal(!undone.ok && undone.message, "Couldn't undo: api-1 is no longer in Orca")
  assert.equal(worktreeRecord(host), undefined)
})

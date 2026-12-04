// The merge signal (spec §9.2) against real git repos: the remote and target ref, the fetch, own
// commits plus the tree proof, and the worktree commit after removal.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { checkedRemote, fetchRemote, isMerged, mergeBase, removedWorktreeCommit, targetRef } from './git'
import { gitRepo, sh } from '../test/git-fixture'

/** The repo's target after a fetch, as the check reads it. */
async function fetchedTarget(repo: string) {
  assert.deepEqual(await fetchRemote(repo, 'origin'), { ok: true })
  return (await targetRef(repo, 'origin'))!.sha
}

test('a fresh worktree with no commits of its own is never merged, though its tree matches (§9.2 own commits)', async () => {
  const g = gitRepo()
  const wt = g.worktree('fix')
  const head = sh(wt, 'rev-parse', 'HEAD')
  assert.equal(await isMerged(g.repo, head, g.base, await fetchedTarget(g.repo)), false)
})

test('a fast-forward merge is caught (§9.2, §12.5 item 3)', async () => {
  const g = gitRepo()
  const wt = g.worktree('fix')
  const head = g.commit(wt, 'a.txt', 'fixed\n')
  assert.equal(await isMerged(g.repo, head, g.base, await fetchedTarget(g.repo)), false)
  g.mergeOnRemote('fix', 'ff')
  assert.equal(await isMerged(g.repo, head, g.base, await fetchedTarget(g.repo)), true)
})

test('a merge commit and a squash merge are caught, also after other work lands on main (§9.2 tree proof)', async () => {
  for (const how of ['merge', 'squash'] as const) {
    const g = gitRepo()
    const wt = g.worktree('fix')
    const head = g.commit(wt, 'a.txt', 'fixed\n')
    g.advanceRemote('b.txt', 'other\n')
    g.mergeOnRemote('fix', how)
    g.advanceRemote('c.txt', 'later\n')
    assert.equal(await isMerged(g.repo, head, g.base, await fetchedTarget(g.repo)), true, how)
  }
})

test('a branch with work not on the target is not merged (§9.2)', async () => {
  const g = gitRepo()
  const wt = g.worktree('fix')
  g.commit(wt, 'a.txt', 'fixed\n')
  g.mergeOnRemote('fix', 'squash')
  // A commit after the merge that the target doesn't have.
  const later = g.commit(wt, 'd.txt', 'more\n')
  assert.equal(await isMerged(g.repo, later, g.base, await fetchedTarget(g.repo)), false)
})

test('the target ref is <remote>/HEAD, else /main, then /master; local branches never count (§9.2 step 3)', async () => {
  const g = gitRepo()
  assert.equal((await targetRef(g.repo, 'origin'))!.ref, 'refs/remotes/origin/HEAD')
  sh(g.repo, 'symbolic-ref', '--delete', 'refs/remotes/origin/HEAD')
  assert.equal((await targetRef(g.repo, 'origin'))!.ref, 'refs/remotes/origin/main')
  sh(g.repo, 'update-ref', 'refs/remotes/origin/master', g.base)
  sh(g.repo, 'update-ref', '-d', 'refs/remotes/origin/main')
  assert.equal((await targetRef(g.repo, 'origin'))!.ref, 'refs/remotes/origin/master')
  sh(g.repo, 'update-ref', '-d', 'refs/remotes/origin/master')
  // Local `main` is there, and still not used.
  assert.equal(sh(g.repo, 'rev-parse', 'main'), g.base)
  assert.equal(await targetRef(g.repo, 'origin'), null)
})

test('the checked remote is the mapped remote, else origin, else the only remote (§9.2 step 1)', async () => {
  const g = gitRepo()
  assert.equal(await checkedRemote(g.repo, 'upstream'), 'upstream')
  assert.equal(await checkedRemote(g.repo, undefined), 'origin')
  sh(g.repo, 'remote', 'rename', 'origin', 'fork')
  assert.equal(await checkedRemote(g.repo, undefined), 'fork')
  sh(g.repo, 'remote', 'add', 'other', g.remote)
  assert.equal(await checkedRemote(g.repo, undefined), null)
})

test("a failed fetch says git's error, and leaves the last fetched target in place (§9.2 step 2)", async () => {
  const g = gitRepo()
  sh(g.repo, 'remote', 'set-url', 'origin', join(g.root, 'gone.git'))
  const fetched = await fetchRemote(g.repo, 'origin')
  assert.equal(fetched.ok, false)
  assert.match(!fetched.ok ? fetched.error : '', /gone\.git/)
  assert.equal((await targetRef(g.repo, 'origin'))!.sha, g.base)
})

test('a missing base at link is filled with the merge base of the worktree commit and the target (§8.1)', async () => {
  const g = gitRepo()
  const wt = g.worktree('fix')
  const head = g.commit(wt, 'a.txt', 'fixed\n')
  g.advanceRemote('b.txt', 'other\n')
  assert.equal(await mergeBase(g.repo, head, await fetchedTarget(g.repo)), g.base)
})

test('after removal the worktree commit is its branch while it exists, else the last-seen head SHA (§9.2)', async () => {
  const g = gitRepo()
  const wt = g.worktree('fix')
  const head = g.commit(wt, 'a.txt', 'fixed\n')
  execFileSync('git', ['-C', g.repo, 'worktree', 'remove', wt])
  assert.equal(await removedWorktreeCommit(g.repo, 'fix', 'f'.repeat(40)), head)
  sh(g.repo, 'branch', '-q', '-D', 'fix')
  assert.equal(await removedWorktreeCommit(g.repo, 'fix', head), head)
  assert.equal(await removedWorktreeCommit(g.repo, 'fix', 'f'.repeat(40)), null)
})

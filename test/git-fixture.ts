// Real git repos for the merge signal (spec §9.2): a bare "remote" standing in for GitHub, the
// repo cloned from it, and worktrees of that repo, all in a temp folder.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false']

/** `git -C <cwd> <args>`'s trimmed output. */
export const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...IDENTITY, ...args], { encoding: 'utf8' }).trim()

/** A bare remote with one commit on `main`, and the repo cloned from it, with `origin/HEAD` set. */
export function gitRepo() {
  const root = mkdtempSync(join(tmpdir(), 'merge-'))
  const remote = join(root, 'remote.git')
  const seed = join(root, 'seed')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
  execFileSync('git', ['init', '-q', '-b', 'main', seed])
  writeFileSync(join(seed, 'a.txt'), 'a\n')
  sh(seed, 'add', '.')
  sh(seed, 'commit', '-q', '-m', 'base')
  sh(seed, 'push', '-q', remote, 'main')
  const repo = join(root, 'repo')
  execFileSync('git', ['clone', '-q', remote, repo])

  /** Writes `file` in `cwd` and commits it; the new commit's SHA. */
  const commit = (cwd: string, file: string, text: string, message = `change ${file}`) => {
    writeFileSync(join(cwd, file), text)
    sh(cwd, 'add', '.')
    sh(cwd, 'commit', '-q', '-m', message)
    return sh(cwd, 'rev-parse', 'HEAD')
  }
  /** A worktree of the repo on a new branch from `origin/main`. */
  const worktree = (branch: string) => {
    const path = join(root, branch)
    sh(repo, 'worktree', 'add', '-q', '-b', branch, path, 'origin/main')
    return path
  }
  /** What a merge on GitHub does, done in the seed clone: `merge` (a merge commit), `squash` or
   *  `ff` (fast-forward), then pushed to the remote. */
  const mergeOnRemote = (branch: string, how: 'merge' | 'squash' | 'ff') => {
    sh(repo, 'push', '-q', 'origin', branch)
    sh(seed, 'fetch', '-q', remote, `${branch}:${branch}`)
    sh(seed, 'pull', '-q', remote, 'main')
    if (how === 'ff') sh(seed, 'merge', '-q', '--ff-only', branch)
    else if (how === 'merge') sh(seed, 'merge', '-q', '--no-ff', '-m', `Merge ${branch}`, branch)
    else {
      sh(seed, 'merge', '-q', '--squash', branch)
      sh(seed, 'commit', '-q', '-m', `${branch} (squashed)`)
    }
    sh(seed, 'push', '-q', remote, 'main')
  }
  /** Another commit lands on the remote's `main`. */
  const advanceRemote = (file: string, text: string) => {
    sh(seed, 'pull', '-q', remote, 'main')
    commit(seed, file, text)
    sh(seed, 'push', '-q', remote, 'main')
  }
  return { root, remote, repo, commit, worktree, mergeOnRemote, advanceRemote, base: sh(repo, 'rev-parse', 'origin/main') }
}

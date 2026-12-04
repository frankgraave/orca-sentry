// The git the worker runs itself (spec §8.1, §9.2): a worktree's HEAD, its repo's remote and target
// ref, the fetch, and the merge signal. Reads that fail read as "not known".
import { execFile } from 'node:child_process'
import { readRemotes } from './git-config'

const TIMEOUT_MS = 10_000
/** A fetch may take longer than a read. */
const FETCH_TIMEOUT_MS = 60_000
/** No prompt can hold a fetch up: it fails fast into §9.2's failed-fetch rule (§14 item 1). */
const FETCH_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }

type Ran = { code: number; stdout: string; stderr: string }

/** `git -C <path> <args>`, with its exit code (non-zero when git couldn't run at all). */
function run(path: string, args: string[], { timeout = TIMEOUT_MS, env }: { timeout?: number; env?: NodeJS.ProcessEnv } = {}): Promise<Ran> {
  return new Promise((resolve) => {
    execFile('git', ['-C', path, ...args], { timeout, env }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : 128) : 0
      resolve({ code, stdout: String(stdout), stderr: String(stderr || (error && !stderr ? error.message : '')) })
    })
  })
}

/** `git -C <path> <args>`'s output, or null when git fails or prints nothing. */
async function git(path: string, args: string[]): Promise<string | null> {
  const { code, stdout } = await run(path, args)
  return code === 0 ? stdout.trim() || null : null
}

const commit = (path: string, ref: string) => git(path, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])

/** The worktree's `HEAD` commit. */
export const headSha = (path: string) => commit(path, 'HEAD')

/** The remote the merge check uses (§9.2 step 1): the mapped remote, else `origin`, else the only one. */
export async function checkedRemote(path: string, mappedRemote: string | undefined): Promise<string | null> {
  if (mappedRemote) return mappedRemote
  const remotes = await readRemotes(path)
  return remotes.find((r) => r.name === 'origin')?.name ?? (remotes.length === 1 ? remotes[0]!.name : null)
}

/** The target ref (§9.2 step 3): `<remote>/HEAD`, else `/main`, then `/master`, as a ref with its
 *  commit. Local branches are never used. */
export async function targetRef(path: string, remote: string): Promise<{ ref: string; sha: string } | null> {
  for (const branch of ['HEAD', 'main', 'master']) {
    const ref = `refs/remotes/${remote}/${branch}`
    const sha = await commit(path, ref)
    if (sha) return { ref, sha }
  }
  return null
}

/** The target ref's commit for the repo's checked remote; null when there is none. */
export async function targetSha(path: string, mappedRemote: string | undefined): Promise<string | null> {
  const remote = await checkedRemote(path, mappedRemote)
  return remote ? ((await targetRef(path, remote))?.sha ?? null) : null
}

/** `git fetch <remote>` (§9.2 step 2), with git's own last error line when it fails. */
export async function fetchRemote(path: string, remote: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const { code, stderr } = await run(path, ['fetch', '--quiet', remote], { timeout: FETCH_TIMEOUT_MS, env: FETCH_ENV })
  if (code === 0) return { ok: true }
  // git's first fatal line says what went wrong; the lines after it are general advice.
  const lines = stderr.trim().split('\n').filter(Boolean)
  const reason = lines.find((l) => /^(fatal|error):/.test(l)) ?? lines[0]
  return { ok: false, error: reason?.replace(/^(fatal|error):\s*/, '') ?? `git exited with ${code}` }
}

/** `git merge-base <a> <b>`: how a missing base at link is filled (§8.1). */
export const mergeBase = (path: string, a: string, b: string) => git(path, ['merge-base', a, b])

/** Whether a commit is in the repo: the last-seen head SHA after the worktree is gone (§9.2). */
export const hasCommit = async (path: string, sha: string) => (await commit(path, sha)) !== null

/** The worktree commit after `workspace.removed` (§9.2): `refs/heads/<branch>` if it still exists,
 *  else the last-seen head SHA if the shared object store still has it. */
export async function removedWorktreeCommit(repoPath: string, branch: string | null, lastSeen: string | undefined): Promise<string | null> {
  const fromBranch = branch ? await commit(repoPath, `refs/heads/${branch}`) : null
  if (fromBranch) return fromBranch
  return lastSeen && (await hasCommit(repoPath, lastSeen)) ? lastSeen : null
}

/** The merge signal (§9.2 step 4): the commit has commits of its own (it isn't reachable from its
 *  base at link), and merging it into the target ref changes nothing (`merge-tree --write-tree`,
 *  as Orca's own "merged" cleanup checks). */
export async function isMerged(path: string, worktreeCommit: string, base: string, target: string): Promise<boolean> {
  const ownCommits = (await run(path, ['merge-base', '--is-ancestor', worktreeCommit, base])).code === 1
  if (!ownCommits) return false
  // A conflict exits 1 but still prints the merged tree first; that tree differs from the target's.
  const merged = await run(path, ['merge-tree', '--write-tree', target, worktreeCommit])
  const mergedTree = merged.stdout.split('\n', 1)[0]?.trim()
  const targetTree = await git(path, ['rev-parse', `${target}^{tree}`])
  return Boolean(mergedTree && targetTree && mergedTree === targetTree)
}

// The git reads Linked issues need (spec §8.1, §9.2): a worktree's HEAD, and the SHA of its repo's
// target ref. The worker runs git itself; any failure reads as "not known".
import { execFile } from 'node:child_process'
import { readRemotes } from './git-config'

const TIMEOUT_MS = 10_000

/** `git -C <path> <args>`'s output, or null when git fails. */
function git(path: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', ['-C', path, ...args], { timeout: TIMEOUT_MS }, (error, stdout) => {
      resolve(error ? null : String(stdout).trim() || null)
    })
  })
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

/** The target ref's commit (§9.2 step 3): `<remote>/HEAD`, else `/main`, then `/master`. Local
 *  branches are never used. */
export async function targetSha(path: string, mappedRemote: string | undefined): Promise<string | null> {
  const remote = await checkedRemote(path, mappedRemote)
  if (!remote) return null
  for (const branch of ['HEAD', 'main', 'master']) {
    const sha = await commit(path, `refs/remotes/${remote}/${branch}`)
    if (sha) return sha
  }
  return null
}

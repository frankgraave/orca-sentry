// A repo's remotes, read from its git config file by the worker itself (spec §5.1 step 1).
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

/** A git remote: its name and fetch URL. */
export type Remote = { name: string; url: string }

/** Every remote with a URL, in the order the config file names them; [] when there's no config. */
export async function readRemotes(repoPath: string): Promise<Remote[]> {
  const config = await configPath(repoPath)
  if (!config) return []
  let text: string
  try {
    text = await readFile(config, 'utf8')
  } catch {
    return []
  }
  const remotes: Remote[] = []
  let current: string | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    const section = /^\[\s*remote\s+"([^"]+)"\s*\]$/.exec(line)
    if (section) {
      current = section[1]!
      continue
    }
    if (line.startsWith('[')) {
      current = null
      continue
    }
    const url = /^url\s*=\s*(.+)$/i.exec(line)
    if (current && url && !remotes.some((remote) => remote.name === current)) {
      remotes.push({ name: current, url: url[1]!.trim() })
    }
  }
  return remotes
}

/** `.git/config`, or for a `.git` file (a worktree or submodule) the config of the repo it points at. */
async function configPath(repoPath: string): Promise<string | null> {
  const dotGit = join(repoPath, '.git')
  try {
    if ((await stat(dotGit)).isDirectory()) return join(dotGit, 'config')
    const gitdir = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8'))?.[1]?.trim()
    if (!gitdir) return null
    const dir = isAbsolute(gitdir) ? gitdir : resolve(repoPath, gitdir)
    try {
      const common = (await readFile(join(dir, 'commondir'), 'utf8')).trim()
      return join(isAbsolute(common) ? common : resolve(dir, common), 'config')
    } catch {
      return join(dir, 'config')
    }
  } catch {
    return null
  }
}

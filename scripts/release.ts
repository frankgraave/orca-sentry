// The release script (spec §13.3 step 1): bumps the manifest version, the proxy package, the
// manifest's `mcpServers` pin and the worker's PLUGIN_VERSION to one version, and commits "Release vX.Y.Z". The Release workflow
// uses `--notes` to print the version's CHANGELOG.md section for the GitHub release (§13.1).
//
//   node scripts/release.ts 0.2.0
//   node scripts/release.ts --notes 0.2.0
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/
const PROXY_PACKAGE = '@frankgraave/sentry-for-orca-mcp'
/** The worker's own copy of the version, which `sentry_status` and the proxy handshake report. */
const PLUGIN_VERSION_FILE = 'src/agent-protocol.ts'
const pluginVersion = (version: string) => `export const PLUGIN_VERSION = '${version}'`

type Result = { ok: true; from: string } | { ok: false; message: string }

/** Semver precedence: negative when `a` comes before `b`. A pre-release comes before its release. */
function compare(a: string, b: string): number {
  const [, ...pa] = SEMVER.exec(a)!
  const [, ...pb] = SEMVER.exec(b)!
  for (let i = 0; i < 3; i++) if (Number(pa[i]) !== Number(pb[i])) return Number(pa[i]) - Number(pb[i])
  if (pa[3] === pb[3]) return 0
  if (pa[3] === undefined) return 1
  if (pb[3] === undefined) return -1
  const ia = pa[3].split('.')
  const ib = pb[3].split('.')
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) {
    if (ia[i] === undefined) return -1
    if (ib[i] === undefined) return 1
    const [x, y] = [ia[i]!, ib[i]!]
    const numeric = /^\d+$/.test(x) && /^\d+$/.test(y)
    if (x !== y) return numeric ? Number(x) - Number(y) : x < y ? -1 : 1
  }
  return 0
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The text under the version's `## <version>` (or `## [<version>]`) heading, up to the next
 *  `## ` heading; null when CHANGELOG.md has none. */
export function changelogSection(changelog: string, version: string): string | null {
  const heading = new RegExp(`^## \\[?${escapeRegExp(version)}\\]?(?:\\s.*)?$`)
  const lines = changelog.split('\n')
  const start = lines.findIndex((line) => heading.test(line))
  if (start === -1) return null
  const end = lines.findIndex((line, i) => i > start && line.startsWith('## '))
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join('\n')
    .trim()
}

/** Replaces the first `count` `"version": "<from>"`s; the files keep their own formatting. */
const withVersion = (text: string, from: string, to: string, count = 1) => {
  let left = count
  return text.replace(new RegExp(`"version": "${escapeRegExp(from)}"`, 'g'), (found) => (left-- > 0 ? `"version": "${to}"` : found))
}

/** Bumps every version to `version` and commits "Release v<version>" in the repo at `root`. */
export async function release(root: string, version: string): Promise<Result> {
  if (!SEMVER.test(version)) return { ok: false, message: `${version} is not a version like 1.2.3 or 1.2.3-rc.1` }
  const git = (...args: string[]) => run('git', ['-C', root, ...args], { encoding: 'utf8' })
  const file = (name: string) => join(root, name)
  const manifest = await readFile(file('orca-plugin.json'), 'utf8')
  const from = (JSON.parse(manifest) as { version: string }).version
  if (compare(version, from) <= 0) return { ok: false, message: `${version} is not newer than ${from}` }
  const changelog = await readFile(file('CHANGELOG.md'), 'utf8').catch(() => '')
  if (changelogSection(changelog, version) === null) return { ok: false, message: `CHANGELOG.md has no "## ${version}" section` }
  if ((await git('status', '--porcelain')).stdout.trim()) return { ok: false, message: 'Commit or stash your changes first' }
  // One version everywhere (§13.1): a file that drifted would otherwise be left behind.
  const proxyVersion = (JSON.parse(await readFile(file('proxy/package.json'), 'utf8')) as { version: string }).version
  if (proxyVersion !== from) return { ok: false, message: `proxy/package.json is ${proxyVersion}, the manifest ${from}` }
  if (!manifest.includes(`${PROXY_PACKAGE}@${from}`)) return { ok: false, message: `The mcpServers pin isn't ${PROXY_PACKAGE}@${from}` }
  const constant = await readFile(file(PLUGIN_VERSION_FILE), 'utf8')
  if (!constant.includes(pluginVersion(from))) return { ok: false, message: `${PLUGIN_VERSION_FILE}'s PLUGIN_VERSION isn't '${from}'` }

  const pin = new RegExp(`${escapeRegExp(PROXY_PACKAGE)}@${escapeRegExp(from)}`, 'g')
  await writeFile(file('orca-plugin.json'), withVersion(manifest, from, version).replace(pin, `${PROXY_PACKAGE}@${version}`))
  const proxy = await readFile(file('proxy/package.json'), 'utf8')
  await writeFile(file('proxy/package.json'), withVersion(proxy, from, version))
  // The lockfile names the package's own version twice: at the top and under `packages[""]`.
  const lock = await readFile(file('proxy/package-lock.json'), 'utf8')
  await writeFile(file('proxy/package-lock.json'), withVersion(lock, from, version, 2))
  await writeFile(file(PLUGIN_VERSION_FILE), constant.replace(pluginVersion(from), pluginVersion(version)))

  await git('add', 'orca-plugin.json', 'proxy/package.json', 'proxy/package-lock.json', PLUGIN_VERSION_FILE)
  await git('commit', '-q', '-m', `Release v${version}`)
  return { ok: true, from }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const [first, second] = process.argv.slice(2)
  if (first === '--notes') {
    if (!second) {
      console.error('Usage: node scripts/release.ts --notes <version>')
      process.exit(1)
    }
    const notes = changelogSection(await readFile(join(root, 'CHANGELOG.md'), 'utf8'), second)
    if (notes === null) {
      console.error(`CHANGELOG.md has no "## ${second}" section`)
      process.exit(1)
    }
    console.log(notes)
  } else if (first) {
    const result = await release(root, first)
    if (!result.ok) {
      console.error(result.message)
      process.exit(1)
    }
    console.log(`Release v${first} committed (was ${result.from}). Push it, open a PR and merge it to main.`)
  } else {
    console.error('Usage: node scripts/release.ts <version> | --notes <version>')
    process.exit(1)
  }
}

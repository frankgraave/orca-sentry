// The local release script (spec §13.3 step 1) against a temp git repo holding small copies of the
// files it changes, and the CHANGELOG.md section the Release workflow copies into the GitHub release.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, test } from 'orca/testing'
import { changelogSection, release } from './release'

const CHANGELOG = `# Changelog

## 0.2.0

- Something new.

## 0.1.0

- First release.
`
/** The versioned files at 0.1.0, formatted as in the repo; the lockfile has a dependency at 0.1.0 too. */
const FILES = {
  'orca-plugin.json': `{
  "id": "sentry",
  "version": "0.1.0",
  "contributes": {
    "mcpServers": [
      { "name": "sentry-for-orca", "command": "npx", "args": ["-y", "@frankgraave/sentry-for-orca-mcp@0.1.0"] }
    ]
  }
}
`,
  'proxy/package.json': `{
  "name": "@frankgraave/sentry-for-orca-mcp",
  "version": "0.1.0",
  "files": ["dist"]
}
`,
  'proxy/package-lock.json': `{
  "name": "@frankgraave/sentry-for-orca-mcp",
  "version": "0.1.0",
  "lockfileVersion": 3,
  "packages": {
    "": {
      "name": "@frankgraave/sentry-for-orca-mcp",
      "version": "0.1.0"
    },
    "node_modules/some-dependency": {
      "version": "0.1.0"
    }
  }
}
`,
  'src/agent-protocol.ts': `export const PROTOCOL = 1
export const PLUGIN_VERSION = '0.1.0'
`
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A git repo with the versioned files at 0.1.0 and a CHANGELOG.md, committed. */
function repo(changelog = CHANGELOG, files: Record<string, string> = FILES) {
  const root = mkdtempSync(join(tmpdir(), 'release-'))
  roots.push(root)
  mkdirSync(join(root, 'proxy'))
  mkdirSync(join(root, 'src'))
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text)
  writeFileSync(join(root, 'CHANGELOG.md'), changelog)
  git(root, 'init', '-q', '-b', 'main')
  // The script commits with the person's own git setup; the test repo has its own, unsigned.
  git(root, 'config', 'user.name', 'Test')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'commit.gpgsign', 'false')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'start')
  return root
}
const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8')

test('release bumps the manifest, the proxy package, the mcpServers pin and PLUGIN_VERSION, and commits "Release vX.Y.Z" (§13.3)', async () => {
  const root = repo()
  assert.deepEqual(await release(root, '0.2.0'), { ok: true, from: '0.1.0' })

  // Only the versions change, formatting included; the dependency's 0.1.0 stays.
  assert.equal(read(root, 'orca-plugin.json'), FILES['orca-plugin.json'].replaceAll('0.1.0', '0.2.0'))
  assert.equal(read(root, 'proxy/package.json'), FILES['proxy/package.json'].replace('0.1.0', '0.2.0'))
  assert.equal(
    read(root, 'proxy/package-lock.json'),
    FILES['proxy/package-lock.json'].replace('"version": "0.1.0"', '"version": "0.2.0"').replace('"version": "0.1.0"', '"version": "0.2.0"')
  )
  assert.equal(JSON.parse(read(root, 'proxy/package-lock.json')).packages['node_modules/some-dependency'].version, '0.1.0')
  assert.equal(read(root, 'src/agent-protocol.ts'), FILES['src/agent-protocol.ts'].replace('0.1.0', '0.2.0'))
  assert.equal(git(root, 'log', '-1', '--format=%s'), 'Release v0.2.0')
  assert.equal(git(root, 'status', '--porcelain'), '')
})

test('release refuses a version that is not semver or not newer, a version CHANGELOG.md lacks, and a dirty tree', async () => {
  const root = repo()
  assert.deepEqual(await release(root, '0.2'), { ok: false, message: '0.2 is not a version like 1.2.3 or 1.2.3-rc.1' })
  assert.deepEqual(await release(root, '0.1.0'), { ok: false, message: '0.1.0 is not newer than 0.1.0' })
  assert.deepEqual(await release(root, '0.0.9'), { ok: false, message: '0.0.9 is not newer than 0.1.0' })
  assert.deepEqual(await release(root, '0.3.0'), { ok: false, message: 'CHANGELOG.md has no "## 0.3.0" section' })
  writeFileSync(join(root, 'stray.txt'), 'x')
  assert.deepEqual(await release(root, '0.2.0'), { ok: false, message: 'Commit or stash your changes first' })
  assert.equal(read(root, 'orca-plugin.json'), FILES['orca-plugin.json'])
  assert.equal(git(root, 'log', '-1', '--format=%s'), 'start')
})

test('release refuses when the proxy, the pin or PLUGIN_VERSION has drifted from the manifest (§13.1 one version)', async () => {
  const drifted = repo(CHANGELOG, { ...FILES, 'proxy/package.json': FILES['proxy/package.json'].replace('0.1.0', '0.0.9') })
  assert.deepEqual(await release(drifted, '0.2.0'), { ok: false, message: 'proxy/package.json is 0.0.9, the manifest 0.1.0' })
  const pinned = repo(CHANGELOG, { ...FILES, 'orca-plugin.json': FILES['orca-plugin.json'].replace('mcp@0.1.0', 'mcp@0.0.9') })
  assert.deepEqual(await release(pinned, '0.2.0'), {
    ok: false,
    message: "The mcpServers pin isn't @frankgraave/sentry-for-orca-mcp@0.1.0"
  })
  const constant = repo(CHANGELOG, { ...FILES, 'src/agent-protocol.ts': FILES['src/agent-protocol.ts'].replace('0.1.0', '0.0.9') })
  assert.deepEqual(await release(constant, '0.2.0'), { ok: false, message: "src/agent-protocol.ts's PLUGIN_VERSION isn't '0.1.0'" })
})

test('a pre-release counts as newer than the release before it and older than its own release', async () => {
  const root = repo(`${CHANGELOG}\n## 0.2.0-rc.1\n\n- Release candidate.\n`)
  assert.deepEqual(await release(root, '0.2.0-rc.1'), { ok: true, from: '0.1.0' })
  assert.deepEqual(await release(root, '0.2.0'), { ok: true, from: '0.2.0-rc.1' })
})

test("the GitHub release's notes are the version's CHANGELOG.md section (§13.1)", () => {
  assert.equal(changelogSection(CHANGELOG, '0.2.0'), '- Something new.')
  assert.equal(changelogSection(CHANGELOG, '0.1.0'), '- First release.')
  assert.equal(changelogSection(CHANGELOG, '0.1.1'), null)
  // `## [0.2.0] - 2026-12-04` headings count too.
  assert.equal(changelogSection('## [0.2.0] - 2026-12-04\n\nNotes.\n', '0.2.0'), 'Notes.')
})

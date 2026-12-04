// Plugin and proxy share one version, and the manifest pins exactly it (spec §10.6, §13.1); the
// worker's and the proxy's copies of the socket protocol agree (§10.1).
import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import * as proxy from '../proxy/src/protocol.ts'
import { MISMATCH, PLUGIN_VERSION, PROTOCOL } from './agent-protocol'

const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))

test('the plugin, the proxy package and the manifest pin carry one version (§13.1)', () => {
  const manifest = json('../orca-plugin.json')
  assert.equal(PLUGIN_VERSION, manifest.version)
  assert.equal(json('../proxy/package.json').version, manifest.version)
  assert.deepEqual(manifest.contributes.mcpServers, [
    { name: 'sentry-for-orca', command: 'npx', args: ['-y', `@frankgraave/sentry-for-orca-mcp@${manifest.version}`] }
  ])
})

test("the worker's and the proxy's protocol copies agree (§10.6)", () => {
  assert.equal(proxy.PROTOCOL, PROTOCOL)
  assert.equal(proxy.MISMATCH, MISMATCH)
})

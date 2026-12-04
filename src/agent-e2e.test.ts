// The one end-to-end test (spec §12.4): an MCP client starts the real proxy (proxy/src) in a
// worktree, and the proxy finds the worker under test through the rendezvous directory in this
// test's HOME, then reaches the fake Sentry through it.
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { PROTOCOL } from './agent-protocol'
import { sentry, startWorker, useFakeSentry } from '../test/worker-harness'

useFakeSentry()

const PROXY = new URL('../proxy/src/index.ts', import.meta.url).pathname

/** A line-by-line JSON-RPC client over the proxy's stdio, as an agent's MCP client is. Started
 *  with async `spawn`: this process also serves the worker's socket. */
function mcpClient(cwd: string) {
  const child = spawn(process.execPath, [PROXY], { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ['pipe', 'pipe', 'pipe'] })
  const waiting = new Map<number, (message: Record<string, unknown>) => void>()
  let buffered = ''
  let errors = ''
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (errors += chunk))
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    buffered += chunk
    let at: number
    while ((at = buffered.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffered.slice(0, at)) as { id?: number }
      buffered = buffered.slice(at + 1)
      if (message.id !== undefined) waiting.get(message.id)?.(message)
    }
  })
  let next = 0
  return {
    request(method: string, params: Record<string, unknown> = {}) {
      const id = ++next
      return new Promise<Record<string, any>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no answer to ${method}; proxy stderr: ${errors}`)), 10_000)
        waiting.set(id, (message) => {
          clearTimeout(timer)
          resolve(message)
        })
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    },
    notify(method: string) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`)
    },
    close: () => new Promise((resolve) => child.once('exit', resolve).kill())
  }
}

test('an agent in a worktree: the real proxy finds the worker, shakes hands, and link_issue and linked_issues work end to end (§10, §12.4)', async () => {
  // Orca lists the worktree as given; the proxy's cwd is its real path (on macOS /tmp is a symlink).
  const worktree = join(process.env.HOME!, 'api-1')
  mkdirSync(join(worktree, 'src'), { recursive: true })
  const { host } = await startWorker({ worktree: { path: worktree } })
  const detail = JSON.parse(readFileSync(new URL('../test/fixtures/sentry/issue.json', import.meta.url), 'utf8')).body
  sentry.set('GET /api/0/organizations/{org}/issues/?group=165637815', [detail])

  const client = mcpClient(realpathSync(join(worktree, 'src')))
  try {
    const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } })
    assert.equal(init.result.serverInfo.name, 'sentry-for-orca')
    client.notify('notifications/initialized')
    const listed = await client.request('tools/list')
    assert.equal(listed.result.tools.length, 8)

    // The handshake: the worker that knows this worktree, on this protocol.
    const status = await client.request('tools/call', { name: 'sentry_status', arguments: {} })
    assert.match(status.result.content[0].text, new RegExp(`picked because it knows this worktree[\\s\\S]*protocol ${PROTOCOL}`))

    const linked = await client.request('tools/call', { name: 'link_issue', arguments: { issue: 'NODE-3' } })
    assert.equal(linked.result.isError, undefined)
    assert.match(linked.result.content[0].text, /^Linked NODE-3 \(165637815\) to api-1/)
    assert.deepEqual((host.data().storage['worktree:api-1'] as { links: { shortId: string }[] }).links.map((l) => l.shortId), ['NODE-3'])

    const list = await client.request('tools/call', { name: 'linked_issues', arguments: {} })
    assert.match(list.result.content[0].text, /^1 Linked issue in api-1:\n\n- \*\*NODE-3\*\* \(165637815\)/)
  } finally {
    await client.close()
  }
})

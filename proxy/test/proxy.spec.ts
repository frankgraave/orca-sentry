// The proxy against fake workers on real sockets (spec §10.1, §10.6, §12.4): the static tool list,
// finding the worker, the handshake, and what every tool says with no worker.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { MISMATCH, NOT_RUNNING, PROTOCOL } from '../src/protocol.ts'
import { createProxy } from '../src/proxy.ts'

let dir: string
const servers: Server[] = []
const children: ChildProcess[] = []

beforeEach(() => {
  dir = mkdtempSync('/tmp/sfo-proxy-')
})
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))))
  for (const child of children.splice(0)) child.kill()
  rmSync(dir, { recursive: true, force: true })
})

/** A live process that isn't this one, so several fake workers can each have a live pid. */
async function livePid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  children.push(child)
  await new Promise((resolve) => child.once('spawn', resolve))
  return child.pid!
}

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''])
  await new Promise((resolve) => child.once('exit', resolve))
  return child.pid!
}

type FakeWorker = { pid: number; calls: Record<string, unknown>[]; stop(): Promise<void> }

/** A fake worker: answers the handshake with `protocol`, knows the paths under `knows`, and
 *  answers a call with `answer` (by default its own pid). */
async function fakeWorker({
  pid = process.pid,
  protocol = PROTOCOL,
  knows = [] as string[],
  startedAt = Date.now(),
  answer = (call: Record<string, unknown>) => ({ text: `worker ${pid}: ${String(call.tool)}`, isError: false })
} = {}): Promise<FakeWorker> {
  const calls: Record<string, unknown>[] = []
  const sockets = new Set<import('node:net').Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    let buffered = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      buffered += chunk
      let at: number
      while ((at = buffered.indexOf('\n')) >= 0) {
        const request = JSON.parse(buffered.slice(0, at)) as Record<string, unknown> & { id: number; op: string }
        buffered = buffered.slice(at + 1)
        const reply =
          request.op === 'hello'
            ? { op: 'hello', protocol, plugin: '0.1.0', pid }
            : request.op === 'knows'
              ? { op: 'knows', knows: knows.some((p) => String(request.cwd).startsWith(p)) }
              : (calls.push(request), { op: 'call', ...answer(request) })
        socket.write(`${JSON.stringify({ id: request.id, ...reply })}\n`)
      }
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(join(dir, `w-${pid}.sock`), resolve))
  writeFileSync(join(dir, `w-${pid}.json`), JSON.stringify({ pid, protocol, userData: null, startedAt }))
  return {
    pid,
    calls,
    stop: () =>
      new Promise((resolve) => {
        rmSync(join(dir, `w-${pid}.json`), { force: true })
        server.close(() => resolve())
        // Drop the proxy's open socket, as a worker that quits does.
        for (const socket of sockets) socket.destroy()
      })
  }
}

const textOf = (result: { content: { text: string }[] }) => result.content[0]!.text

describe('the static tool list', () => {
  test('lists all eight tools with snake_case parameters, with no worker running (§10.3, §10.6)', () => {
    const tools = createProxy({ dirs: [dir], cwd: '/w' }).listTools()
    expect(tools.map((t) => t.name)).toEqual([
      'sentry_status',
      'linked_issues',
      'get_issue',
      'search_issues',
      'list_events',
      'link_issue',
      'unlink_issue',
      'add_comment'
    ])
    const params = tools.flatMap((t) => Object.keys(t.inputSchema.properties))
    expect(new Set(params)).toEqual(new Set(['issue', 'org', 'event', 'full_stacktrace', 'query', 'sort', 'limit', 'text']))
    expect(tools.find((t) => t.name === 'get_issue')!.inputSchema.required).toEqual(['issue'])
    expect(tools.find((t) => t.name === 'add_comment')!.inputSchema.required).toEqual(['issue', 'text'])
    expect(tools.find((t) => t.name === 'search_issues')!.inputSchema.properties.sort).toMatchObject({ enum: ['last_seen', 'first_seen', 'events', 'users'] })
  })
})

describe('finding the worker', () => {
  test('with no worker, every tool, sentry_status included, says what to do (§10.6)', async () => {
    const proxy = createProxy({ dirs: [dir, join(dir, 'missing')], cwd: '/w' })
    for (const tool of proxy.listTools()) {
      const result = await proxy.callTool(tool.name, { issue: 'P-1', text: 'x' })
      expect([textOf(result), result.isError]).toEqual([NOT_RUNNING, true])
    }
  })

  test('a worker that starts later is found on the next call (§10.1 step 4)', async () => {
    const proxy = createProxy({ dirs: [dir], cwd: '/w' })
    expect(textOf(await proxy.callTool('sentry_status'))).toBe(NOT_RUNNING)
    const worker = await fakeWorker()
    expect(textOf(await proxy.callTool('sentry_status'))).toBe(`worker ${worker.pid}: sentry_status`)
    proxy.close()
  })

  test('the worker that knows the worktree wins over a newer one; the cwd and how it was picked go with each call (§10.1)', async () => {
    const knowing = await fakeWorker({ knows: ['/w'], startedAt: 1 })
    const newer = await fakeWorker({ pid: await livePid(), startedAt: 2 })
    const proxy = createProxy({ dirs: [dir], cwd: '/w/src' })
    expect(textOf(await proxy.callTool('get_issue', { issue: 'P-1' }))).toBe(`worker ${knowing.pid}: get_issue`)
    expect(knowing.calls).toEqual([{ id: 3, op: 'call', tool: 'get_issue', args: { issue: 'P-1' }, cwd: '/w/src', picked: 'knows this worktree' }])
    expect(newer.calls).toEqual([])
    proxy.close()
  })

  test('when no worker knows the cwd: the only one, else the most recently started (§10.1 step 3)', async () => {
    const older = await fakeWorker({ startedAt: 1 })
    const only = createProxy({ dirs: [dir], cwd: '/home/me' })
    await only.callTool('sentry_status')
    expect(older.calls.at(-1)!.picked).toBe('the only one')
    only.close()

    const newer = await fakeWorker({ pid: await livePid(), startedAt: 2 })
    const several = createProxy({ dirs: [dir], cwd: '/home/me' })
    expect(textOf(await several.callTool('sentry_status'))).toBe(`worker ${newer.pid}: sentry_status`)
    expect(newer.calls.at(-1)!.picked).toBe('the most recently started')
    several.close()
  })

  test('entries of dead workers are deleted (§10.1 step 1)', async () => {
    const pid = await deadPid()
    writeFileSync(join(dir, `w-${pid}.json`), JSON.stringify({ pid, protocol: PROTOCOL, userData: null, startedAt: 1 }))
    writeFileSync(join(dir, `w-${pid}.sock`), '')
    const proxy = createProxy({ dirs: [dir], cwd: '/w' })
    expect(textOf(await proxy.callTool('sentry_status'))).toBe(NOT_RUNNING)
    expect([existsSync(join(dir, `w-${pid}.json`)), existsSync(join(dir, `w-${pid}.sock`))]).toEqual([false, false])
  })

  test('a worker that goes away mid-session fails the call; the next call searches again (§10.1 step 4)', async () => {
    const first = await fakeWorker()
    const proxy = createProxy({ dirs: [dir], cwd: '/w' })
    expect(textOf(await proxy.callTool('sentry_status'))).toBe(`worker ${first.pid}: sentry_status`)
    await first.stop()
    // Let the proxy see its socket close.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(textOf(await proxy.callTool('sentry_status'))).toBe(NOT_RUNNING)
    await fakeWorker()
    expect(textOf(await proxy.callTool('sentry_status'))).toBe(`worker ${first.pid}: sentry_status`)
    proxy.close()
  })
})

describe('the handshake and results', () => {
  test('a worker of another protocol: every tool returns the plain restart message (§10.6, §12.5 item 9)', async () => {
    const worker = await fakeWorker({ protocol: PROTOCOL + 1 })
    const proxy = createProxy({ dirs: [dir], cwd: '/w' })
    for (const tool of ['sentry_status', 'get_issue', 'link_issue']) {
      const result = await proxy.callTool(tool, { issue: 'P-1' })
      expect([textOf(result), result.isError]).toEqual([MISMATCH, true])
    }
    expect(worker.calls).toEqual([])
    proxy.close()
  })

  test("the worker's isError answer is an isError result with one text block; an unknown tool is a JSON-RPC error (§10.5)", async () => {
    await fakeWorker({ answer: () => ({ text: 'Sentry refused this: no access to this project', isError: true }) })
    const proxy = createProxy({ dirs: [dir], cwd: '/w' })
    expect(await proxy.callTool('get_issue', { issue: 'P-1' })).toEqual({
      content: [{ type: 'text', text: 'Sentry refused this: no access to this project' }],
      isError: true
    })
    await expect(proxy.callTool('nope')).rejects.toMatchObject({ code: -32602 })
    proxy.close()
  })
})

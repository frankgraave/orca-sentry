// The worker's end of the agent interface (spec §10.1): a 0600 Unix socket in the rendezvous
// directory, with `w-<pid>.json` beside it so MCP proxies can find this worker.
import { chmod, mkdir, unlink, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { MISMATCH, PLUGIN_VERSION, PROTOCOL, type AgentAnswer, type AgentRequest, type Picked, type Rendezvous } from './agent-protocol'

/** Longest socket path macOS takes (`sun_path` is 104 bytes with its terminator). */
const SOCKET_PATH_MAX = 103
/** The longest request line taken (a tool call's arguments, a comment's text included). */
const LINE_MAX = 1024 * 1024

export type AgentHandlers = {
  knows(cwd: string): Promise<boolean>
  call(tool: string, args: Record<string, unknown>, cwd: string, picked: Picked): Promise<{ text: string; isError: boolean }>
}

/** `~/.sentry-for-orca/run/`, or `$TMPDIR/sfo-<uid>/` when the socket path would be too long. */
export function rendezvousDir(pid = process.pid): string {
  const home = join(homedir(), '.sentry-for-orca', 'run')
  if (join(home, `w-${pid}.sock`).length <= SOCKET_PATH_MAX) return home
  return join(tmpdir(), `sfo-${process.getuid?.() ?? 'user'}`)
}

/** Listens until `stop`; a failure to listen is logged and leaves agents without tools. */
export async function startAgentSocket(handlers: AgentHandlers, log: (message: string) => void): Promise<() => Promise<void>> {
  const dir = rendezvousDir()
  const socketPath = join(dir, `w-${process.pid}.sock`)
  const infoPath = join(dir, `w-${process.pid}.json`)
  const clients = new Set<Socket>()
  const server = createServer((socket) => serve(socket, handlers, clients))
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await chmod(dir, 0o700)
    await unlink(socketPath).catch(() => undefined)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => resolve())
    })
    await chmod(socketPath, 0o600)
    const info: Rendezvous = { pid: process.pid, protocol: PROTOCOL, userData: process.env.ORCA_USER_DATA_PATH ?? null, startedAt: Date.now() }
    await writeFile(infoPath, JSON.stringify(info), { mode: 0o600 })
  } catch (error) {
    log(`Agent tools are off: couldn't open ${socketPath}: ${error instanceof Error ? error.message : String(error)}`)
    server.close()
    return async () => undefined
  }
  return async () => {
    for (const client of clients) client.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await Promise.all([unlink(socketPath).catch(() => undefined), unlink(infoPath).catch(() => undefined)])
  }
}

/** Answers one proxy's requests, one JSON object per line. Calls are refused until the proxy's
 *  hello names this protocol (§10.6). */
function serve(socket: Socket, handlers: AgentHandlers, clients: Set<Socket>): void {
  clients.add(socket)
  socket.on('close', () => clients.delete(socket))
  socket.on('error', () => socket.destroy())
  socket.setEncoding('utf8')
  let protocol: number | null = null
  let buffered = ''
  const answer = (message: AgentAnswer) => {
    if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`)
  }
  async function handle(request: AgentRequest): Promise<void> {
    if (request.op === 'hello') {
      protocol = request.protocol
      return answer({ id: request.id, op: 'hello', protocol: PROTOCOL, plugin: PLUGIN_VERSION, pid: process.pid })
    }
    if (request.op === 'knows') {
      const knows = await handlers.knows(request.cwd).catch(() => false)
      return answer({ id: request.id, op: 'knows', knows })
    }
    if (protocol !== PROTOCOL) return answer({ id: request.id, op: 'call', text: MISMATCH, isError: true })
    try {
      const result = await handlers.call(request.tool, request.args ?? {}, request.cwd, request.picked)
      answer({ id: request.id, op: 'call', ...result })
    } catch (error) {
      answer({ id: request.id, op: 'call', text: `The Sentry for Orca plugin failed: ${error instanceof Error ? error.message : String(error)}`, isError: true })
    }
  }
  socket.on('data', (chunk: string) => {
    buffered += chunk
    // A line this long is no request; the peer is dropped rather than buffered without end.
    if (buffered.length > LINE_MAX) return socket.destroy()
    let newline: number
    while ((newline = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, newline)
      buffered = buffered.slice(newline + 1)
      if (!line.trim()) continue
      let request: AgentRequest
      try {
        request = JSON.parse(line) as AgentRequest
      } catch {
        continue
      }
      void handle(request)
    }
  })
}

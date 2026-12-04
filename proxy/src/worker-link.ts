// Finding the plugin's worker and talking to it (spec §10.1): the rendezvous directory, one
// socket per live worker, the worker that knows this worktree winning.
import { readdir, readFile, unlink } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL, type Picked, type Rendezvous, type WorkerAnswer, type WorkerRequest } from './protocol.ts'

/** How long one answer may take: a tool call is a few Sentry requests of at most 10 s each. */
const ANSWER_MS = 60_000
/** How long a worker may take to accept the socket and answer the handshake. */
const CONNECT_MS = 2_000

type Ask = WorkerRequest extends infer R ? (R extends WorkerRequest ? Omit<R, 'id'> : never) : never

/** The rendezvous directories (§10.1): `~/.sentry-for-orca/run/`, and the `$TMPDIR/sfo-<uid>/`
 *  a worker uses when that socket path would be too long. */
export function rendezvousDirs(): string[] {
  return [join(homedir(), '.sentry-for-orca', 'run'), join(tmpdir(), `sfo-${process.getuid?.() ?? 'user'}`)]
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists under another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** One worker's socket, answering requests by id. */
export class WorkerConnection {
  readonly info: Rendezvous
  private readonly socket: Socket
  private readonly waiting = new Map<number, { resolve: (answer: WorkerAnswer) => void; reject: (error: Error) => void }>()
  private next = 0
  closed = false

  private constructor(info: Rendezvous, socket: Socket) {
    this.info = info
    this.socket = socket
    let buffered = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      buffered += chunk
      let at: number
      while ((at = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, at)
        buffered = buffered.slice(at + 1)
        try {
          const answer = JSON.parse(line) as WorkerAnswer
          this.waiting.get(answer.id)?.resolve(answer)
          this.waiting.delete(answer.id)
        } catch {
          // Not an answer; ignored.
        }
      }
    })
    const gone = () => {
      this.closed = true
      for (const { reject } of this.waiting.values()) reject(new Error('the worker went away'))
      this.waiting.clear()
    }
    socket.on('close', gone)
    socket.on('error', gone)
  }

  static open(path: string, info: Rendezvous): Promise<WorkerConnection> {
    return new Promise((resolve, reject) => {
      const socket = connect(path)
      const timer = setTimeout(() => {
        socket.destroy()
        reject(new Error('no answer'))
      }, CONNECT_MS)
      socket.once('connect', () => {
        clearTimeout(timer)
        resolve(new WorkerConnection(info, socket))
      })
      socket.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
  }

  ask(request: Ask, ms = ANSWER_MS): Promise<WorkerAnswer> {
    if (this.closed) return Promise.reject(new Error('the worker went away'))
    const id = ++this.next
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new Error(`no answer within ${Math.round(ms / 1000)} s`))
      }, ms)
      this.waiting.set(id, {
        resolve: (answer) => {
          clearTimeout(timer)
          resolve(answer)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        }
      })
      this.socket.write(`${JSON.stringify({ ...request, id })}\n`)
    })
  }

  close(): void {
    this.closed = true
    this.socket.destroy()
  }
}

/** A found worker: its socket, the protocol it answered with, and how it was picked. */
export type Found = { connection: WorkerConnection; protocol: number; picked: Picked }

/** Finding the worker (§10.1): live entries only (dead ones are deleted), the one whose
 *  `workspace.list` has `cwd` winning; else the only one, else the most recently started. */
export async function findWorker(dirs: string[], cwd: string): Promise<Found | null> {
  const candidates: { connection: WorkerConnection; protocol: number; knows: boolean }[] = []
  for (const dir of dirs) {
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      continue
    }
    for (const name of names.filter((n) => /^w-\d+\.json$/.test(n))) {
      const base = join(dir, name.slice(0, -'.json'.length))
      let info: Rendezvous
      try {
        info = JSON.parse(await readFile(`${base}.json`, 'utf8')) as Rendezvous
      } catch {
        continue
      }
      if (!alive(info.pid)) {
        await Promise.all([unlink(`${base}.json`).catch(() => undefined), unlink(`${base}.sock`).catch(() => undefined)])
        continue
      }
      let connection: WorkerConnection | undefined
      try {
        connection = await WorkerConnection.open(`${base}.sock`, info)
        const hello = await connection.ask({ op: 'hello', protocol: PROTOCOL }, CONNECT_MS)
        const knows = await connection.ask({ op: 'knows', cwd }, CONNECT_MS)
        candidates.push({
          connection,
          protocol: hello.op === 'hello' ? hello.protocol : -1,
          knows: knows.op === 'knows' && knows.knows
        })
      } catch {
        // A worker that doesn't answer is passed over this time.
        connection?.close()
      }
    }
  }
  const knowing = candidates.find((c) => c.knows)
  const newest = [...candidates].sort((a, b) => b.connection.info.startedAt - a.connection.info.startedAt)[0]
  const chosen = knowing ?? newest
  for (const c of candidates) if (c !== chosen) c.connection.close()
  if (!chosen) return null
  const picked: Picked = knowing ? 'knows this worktree' : candidates.length === 1 ? 'the only one' : 'the most recently started'
  return { connection: chosen.connection, protocol: chosen.protocol, picked }
}

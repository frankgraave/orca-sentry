// A stand-in for the MCP proxy (spec §10.1): it finds the worker's socket in the rendezvous
// directory and talks to it as the proxy does, one JSON object per line.
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { PROTOCOL, type AgentAnswer, type AgentRequest, type Picked, type Rendezvous } from '../src/agent-protocol'
import { rendezvousDir } from '../src/agent-socket'

type Ask = AgentRequest extends infer R ? (R extends AgentRequest ? Omit<R, 'id'> : never) : never

/** Connects to the running worker's socket; `hello` is sent first unless `protocol` is null. */
export async function agentPeer({ protocol = PROTOCOL as number | null } = {}) {
  const dir = rendezvousDir()
  const info = JSON.parse(readFileSync(join(dir, `w-${process.pid}.json`), 'utf8')) as Rendezvous
  const socket = connect(join(dir, `w-${process.pid}.sock`))
  await new Promise<void>((resolve, reject) => socket.once('connect', resolve).once('error', reject))
  socket.setEncoding('utf8')
  const waiting = new Map<number, (answer: AgentAnswer) => void>()
  let buffered = ''
  socket.on('data', (chunk: string) => {
    buffered += chunk
    let at: number
    while ((at = buffered.indexOf('\n')) >= 0) {
      const answer = JSON.parse(buffered.slice(0, at)) as AgentAnswer
      buffered = buffered.slice(at + 1)
      waiting.get(answer.id)?.(answer)
      waiting.delete(answer.id)
    }
  })
  let next = 0
  const ask = (request: Ask) =>
    new Promise<AgentAnswer>((resolve) => {
      const id = ++next
      waiting.set(id, resolve)
      socket.write(`${JSON.stringify({ ...request, id })}\n`)
    })
  if (protocol !== null) await ask({ op: 'hello', protocol })
  return {
    info,
    ask,
    /** A tool call from `cwd`, by default inside worktree api-1 (at /w). */
    async call(tool: string, args: Record<string, unknown> = {}, { cwd = '/w/src', picked = 'knows this worktree' as Picked } = {}) {
      const answer = await ask({ op: 'call', tool, args, cwd, picked })
      return answer as Extract<AgentAnswer, { op: 'call' }>
    },
    close: () => socket.destroy()
  }
}

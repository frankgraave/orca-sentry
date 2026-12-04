// The proxy's tools (spec §10.1, §10.5, §10.6): the static list, and each call forwarded to the
// worker with the working directory. With no worker, or one of another protocol, every tool says
// what to do.
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { MISMATCH, NOT_RUNNING, PROTOCOL } from './protocol.ts'
import { TOOLS, type Tool } from './tools.ts'
import { findWorker, type Found } from './worker-link.ts'

export type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean }

const result = (text: string, isError: boolean): ToolResult => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) })

export function createProxy({ dirs, cwd }: { dirs: string[]; cwd: string }) {
  let worker: Found | null = null

  /** The connected worker; while there is none, each call searches again (§10.1). */
  async function connected(): Promise<Found | null> {
    if (worker && !worker.connection.closed) return worker
    worker = await findWorker(dirs, cwd)
    return worker
  }

  return {
    listTools(): Tool[] {
      return TOOLS
    },

    async callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
      // A protocol fault, so a JSON-RPC error rather than a tool result (§10.5).
      if (!TOOLS.some((t) => t.name === name)) throw new McpError(ErrorCode.InvalidParams, `Unknown tool ${name}`)
      const found = await connected()
      if (!found) return result(NOT_RUNNING, true)
      if (found.protocol !== PROTOCOL) return result(MISMATCH, true)
      try {
        const answer = await found.connection.ask({ op: 'call', tool: name, args, cwd, picked: found.picked })
        if (answer.op !== 'call') return result('The Sentry for Orca plugin answered something unexpected; try again.', true)
        return result(answer.text, answer.isError)
      } catch (error) {
        // Gone mid-call: this call fails, the next one searches again (§10.1 step 4).
        if (found.connection.closed) {
          worker = null
          return result(NOT_RUNNING, true)
        }
        return result(`The Sentry for Orca plugin didn't answer: ${(error as Error).message}. Try again.`, true)
      }
    },

    close(): void {
      worker?.connection.close()
      worker = null
    }
  }
}

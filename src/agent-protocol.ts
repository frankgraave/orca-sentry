// What the MCP proxy and the worker say over the worker's socket (spec §10.1, §10.6): one JSON
// object per line, each request with an `id` its answer repeats. proxy/src/protocol.ts is the
// proxy's copy; the two must agree, and PROTOCOL changes whenever they stop doing so.

/** The version the handshake compares; a mismatch refuses every tool (§10.6). */
export const PROTOCOL = 1
/** The plugin's version, as orca-plugin.json and proxy/package.json give it (§13.1). */
export const PLUGIN_VERSION = '0.1.3'

/** How the proxy picked this worker (§10.1 Finding the worker), for `sentry_status`. */
export type Picked = 'knows this worktree' | 'the only one' | 'the most recently started'

export type AgentRequest =
  | { id: number; op: 'hello'; protocol: number }
  /** Whether this worker's `workspace.list` has a worktree containing `cwd`. */
  | { id: number; op: 'knows'; cwd: string }
  | { id: number; op: 'call'; tool: string; args: Record<string, unknown>; cwd: string; picked: Picked }

export type AgentAnswer =
  | { id: number; op: 'hello'; protocol: number; plugin: string; pid: number }
  | { id: number; op: 'knows'; knows: boolean }
  | { id: number; op: 'call'; text: string; isError: boolean }

/** What `w-<pid>.json` holds beside the socket (§10.1 Rendezvous). */
export type Rendezvous = { pid: number; protocol: number; userData: string | null; startedAt: number }

export const MISMATCH = 'Plugin and MCP proxy versions differ; restart the agent.'

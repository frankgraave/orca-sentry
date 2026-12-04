// What the proxy and the plugin's worker say over the worker's socket (spec §10.1, §10.6): one JSON
// object per line, each request with an `id` its answer repeats. The worker's copy is
// src/agent-protocol.ts in the plugin; the two must agree, and PROTOCOL changes whenever they
// stop doing so.

/** The version the handshake compares; a mismatch refuses every tool (§10.6). */
export const PROTOCOL = 1

/** How the proxy picked its worker (§10.1 Finding the worker), for `sentry_status`. */
export type Picked = 'knows this worktree' | 'the only one' | 'the most recently started'

export type WorkerRequest =
  | { id: number; op: 'hello'; protocol: number }
  | { id: number; op: 'knows'; cwd: string }
  | { id: number; op: 'call'; tool: string; args: Record<string, unknown>; cwd: string; picked: Picked }

export type WorkerAnswer =
  | { id: number; op: 'hello'; protocol: number; plugin: string; pid: number }
  | { id: number; op: 'knows'; knows: boolean }
  | { id: number; op: 'call'; text: string; isError: boolean }

/** What `w-<pid>.json` holds beside each worker's socket (§10.1 Rendezvous). */
export type Rendezvous = { pid: number; protocol: number; userData: string | null; startedAt: number }

export const MISMATCH = 'Plugin and MCP proxy versions differ; restart the agent.'
export const NOT_RUNNING =
  "The Sentry for Orca plugin isn't running. Open Orca and enable the Sentry for Orca plugin, then call the tool again."

// The worker as thin panel tests stub it at plugin.request (spec §12.2): every request the panel
// sends on mount has an answer, and every request is recorded.
import type { InboxView } from 'orca'
import { mockHost } from 'orca/testing'
import { DEFAULT_TEMPLATE } from '../src/prompt'

/** The Inbox with no shown repo (§6.1). */
export const NO_SHOWN_REPO: InboxView = {
  shownRepo: null,
  shownWorktree: null,
  connection: null,
  updatedAt: null,
  inbox: null,
  mine: null,
  linked: null,
  skipped: 0,
  noAccess: false,
  banners: []
}

/** A stubbed worker. An answer that is a function is called with the input. */
export function stubWorker(answers: Record<string, unknown> = {}) {
  const sent: { name: string; input: unknown }[] = []
  const all: Record<string, unknown> = {
    'inbox.get': NO_SHOWN_REPO,
    'panel.takeTarget': { target: null },
    'connections.list': { connections: [] },
    'repos.scan': { ok: true },
    'panel.visible': { ok: true },
    'repos.list': { repos: [] },
    // No Repo mapping change unlinks anything unless a test says so (§5.3).
    'repos.unlinking': { count: 0, message: null },
    'fix.settings': { template: DEFAULT_TEMPLATE, templateChanged: false, agent: 'claude', agentChanged: false },
    ...answers
  }
  const requests = Object.fromEntries(
    Object.entries(all).map(([name, answer]) => [
      name,
      (input: unknown) => {
        sent.push({ name, input })
        return typeof answer === 'function' ? (answer as (i: unknown) => unknown)(input) : answer
      }
    ])
  )
  return { host: mockHost({ requests }), sent }
}

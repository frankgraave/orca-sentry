// The panel <-> worker contract (spec §7.7), declared once: src/panel.tsx and src/worker.ts both read it.
export {}

declare module 'orca' {
  /** A screen the panel can be asked to open on (§6.7 click targets). */
  type PanelScreen = { screen: 'inbox' } | { screen: 'settings'; tab: 'connections' }

  /** A Connection as the panel sees it: no token, no ids it doesn't need (§4). */
  type ConnectionView = { id: string; name: string; org: string; status: 'OK' | 'Rejected' | 'Unreachable' }
  /** A refused Add, Replace token or Rename, with the message the form shows (§4.1, §4.3). */
  type Refused = { ok: false; message: string }

  interface PluginRequests {
    /** Every Connection, in the order they were added. */
    'connections.list': { output: { connections: ConnectionView[] } }
    /** The orgs a pasted token reaches, for the Add form's org picker (§4.1 step 2). */
    'connections.orgs': {
      input: { token: string }
      output: { ok: true; orgs: { slug: string; name: string }[] } | Refused
    }
    /** Checks the token against the picked org and saves a new Connection (§4.1). */
    'connections.add': {
      input: { token: string; org: string; name: string }
      output: { ok: true; id: string } | Refused
    }
    /** Checks a new token for the Connection's own org and stores it (§4.3). */
    'connections.replaceToken': { input: { id: string; token: string }; output: { ok: true } | Refused }
    'connections.rename': { input: { id: string; name: string }; output: { ok: true } | Refused }
    /** What removing the Connection deletes, for the counted confirmation (§4.4). */
    'connections.removal': {
      input: { id: string }
      output: { repoMappings: number; linkedIssues: number; unfinishedOnMergeRuns: number }
    }
    /** Deletes the Connection, its token and what `connections.removal` counted (§4.4). */
    'connections.remove': { input: { id: string }; output: { ok: true } }
    /** What the Inbox screen shows. There is no shown repo until a mapped repo has had focus
     *  (§6.1); focus tracking isn't built yet, so it is always null for now. */
    'inbox.get': { output: { shownRepo: null } }
    /** The pending target a status bar click left (§6.7), cleared by taking it. */
    'panel.takeTarget': { output: { target: PanelScreen | null } }
  }
  interface PluginPanelEvents {
    /** A status bar click left a pending target; the panel takes it. */
    'panel.targetPending': Record<string, never>
    /** A Connection was added, changed or removed; the panel lists them again. */
    'connections.changed': Record<string, never>
  }
}

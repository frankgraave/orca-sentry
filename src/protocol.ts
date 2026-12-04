// The panel <-> worker contract (spec §7.7), declared once: src/panel.tsx and src/worker.ts both read it.
export {}

declare module 'orca' {
  /** A screen the panel can be asked to open on. Only the Inbox exists yet. */
  type PanelScreen = { screen: 'inbox' }

  interface PluginRequests {
    /** What the Inbox screen shows. There is no shown repo until a mapped repo has had focus
     *  (§6.1); focus tracking isn't built yet, so it is always null for now. */
    'inbox.get': { output: { shownRepo: null } }
    /** The pending target a status bar click left (§6.7), cleared by taking it. */
    'panel.takeTarget': { output: { target: PanelScreen | null } }
  }
  interface PluginPanelEvents {
    /** A status bar click left a pending target; the panel takes it. */
    'panel.targetPending': Record<string, never>
  }
}

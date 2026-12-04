// The panel <-> worker contract (spec §7.7), declared once: src/panel.tsx and src/worker.ts both read it.
export {}

declare module 'orca' {
  interface PluginRequests {
    /** What the Inbox screen shows. There is no shown repo until a mapped repo has had focus
     *  (§6.1); focus tracking isn't built yet, so it is always null for now. */
    'inbox.get': { output: { shownRepo: null } }
  }
}

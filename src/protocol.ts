// The panel <-> worker contract (spec §7.7), declared once: src/panel.tsx and src/worker.ts both read it.
export {}

declare module 'orca' {
  /** A screen the panel can be asked to open on (§6.7 click targets). */
  type PanelScreen = { screen: 'inbox' } | { screen: 'settings'; tab: 'connections' | 'repos' }

  /** A Connection as the panel sees it: no token, no ids it doesn't need (§4). */
  type ConnectionView = { id: string; name: string; org: string; status: 'OK' | 'Rejected' | 'Unreachable' }
  /** A refused Add, Replace token or Rename, with the message the form shows (§4.1, §4.3). */
  type Refused = { ok: false; message: string }

  /** A Repo mapping's status (§5.3). */
  type RepoStatus = 'Mapped (auto)' | 'Mapped (manual)' | 'Suggested' | 'Not mapped' | 'Not using Sentry'
  /** A Sentry project, by id with its slug for display. */
  type SentryProjectView = { id: string; slug: string }
  /** One Orca repo in Settings → Repos (§5.3). */
  type RepoRow = {
    projectId: string
    name: string
    /** On an SSH or runtime host: no automatic mapping (§5.1). */
    remoteHost: boolean
    status: RepoStatus
    /** The Repo mapping's Connection and projects, when mapped. */
    connection?: { id: string; name: string }
    projects?: SentryProjectView[]
    /** The candidates of a Suggested repo. */
    candidates?: RepoCandidate[]
    /** The last "Detect again" that kept the current mapping, shown under the row (§5.1). */
    detected?: { kind: 'none' } | { kind: 'several'; candidates: RepoCandidate[] }
    /** The lines under the row (§5.3). */
    lines: string[]
  }
  /** One Connection a repo could be mapped under, with the projects that matched. */
  type RepoCandidate = { connection: { id: string; name: string }; projects: SentryProjectView[] }

  /** One Sentry issue's row on the Inbox screen (§7.3). `file` has no line yet (#63). */
  type IssueRow = {
    id: string
    shortId: string
    title: string
    substatus: string | null
    file: string | null
    events: number
    lastSeen: string
  }
  /** One tab's rows and its count: "100+" when Sentry has more than one page (§6.6). */
  type IssueQueue = { rows: IssueRow[]; count: string }
  /** What the Inbox screen shows (§7.3). `inbox` and `mine` are null until the first poll answers. */
  type InboxView = {
    shownRepo: { projectId: string; name: string } | null
    shownWorktree: { id: string; name: string } | null
    /** The shown repo's Connection, for the Rejected and Unreachable states. */
    connection: { id: string; name: string; status: ConnectionView['status'] } | null
    /** When the cache was last filled (ms), for "Updated X ago" (§6.3). */
    updatedAt: number | null
    inbox: IssueQueue | null
    mine: IssueQueue | null
    /** Sentry issues in the Inbox hidden by a Skip, for "N skipped · bring back" (§7.3). */
    skipped: number
    /** Every mapped project answered 403 (§6.5). */
    noAccess: boolean
  }

  interface PluginRequests {
    /** Runs automatic mapping for every unmapped repo (§5.1); the panel asks when it opens. */
    'repos.scan': { output: { ok: true } }
    /** Every Orca repo with its status (§5.3). */
    'repos.list': { output: { repos: RepoRow[] } }
    /** Confirms one candidate of a Suggested repo (§5.1). */
    'repos.confirm': { input: { projectId: string; connectionId: string }; output: { ok: true } | Refused }
    /** Picks a candidate from the last "Detect again" (§5.1). */
    'repos.pick': { input: { projectId: string; connectionId: string }; output: { ok: true } | Refused }
    /** Maps a repo by hand or edits its mapping: Mapped (manual) (§5.2, §5.3). */
    'repos.map': {
      input: { projectId: string; connectionId: string; projectIds: string[] }
      output: { ok: true } | Refused
    }
    /** The projects a Connection's token can see (§5.2). */
    'repos.projects': {
      input: { connectionId: string }
      output: { ok: true; projects: SentryProjectView[] } | Refused
    }
    /** Detect again for one repo (§5.1). */
    'repos.detectAgain': { input: { projectId: string }; output: { ok: true } | Refused }
    /** Marks the repo Not using Sentry, deleting its Repo mapping (§5.3). */
    'repos.markNotUsingSentry': { input: { projectId: string }; output: { ok: true } | Refused }
    /** Back to Not mapped; detection runs for it (§5.3). */
    'repos.unmarkNotUsingSentry': { input: { projectId: string }; output: { ok: true } | Refused }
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
    /** What the Inbox screen shows (§7.3); there is no shown repo until a mapped repo has had focus (§6.1). */
    'inbox.get': { output: InboxView }
    /** The refresh icon: polls now, through waits, retrying skipped projects (§6.2, §6.5). */
    'inbox.refresh': { output: InboxView }
    /** One page of the All tab: the shown repo's unresolved Sentry issues, last seen first (§6.3, §6.6).
     *  `cursor` is the next page's, null on the last page. */
    'inbox.all': {
      input: { cursor?: string }
      output: { ok: true; rows: IssueRow[]; count: string; cursor: string | null } | Refused
    }
    /** Skips a Sentry issue in the Inbox for 24 h (§7.3). */
    'inbox.skip': { input: { issueId: string }; output: { ok: true } | Refused }
    /** "bring back": ends the Skips hiding issues of the shown repo's Inbox (§7.3). */
    'inbox.bringBack': { output: { ok: true } }
    /** The pending target a status bar click left (§6.7), cleared by taking it. */
    'panel.takeTarget': { output: { target: PanelScreen | null } }
  }
  interface PluginPanelEvents {
    /** A status bar click left a pending target; the panel takes it. */
    'panel.targetPending': Record<string, never>
    /** A Connection was added, changed or removed; the panel lists them again. */
    'connections.changed': Record<string, never>
    /** A Repo mapping or Repo state changed; the panel lists the repos again. */
    'repos.changed': Record<string, never>
    /** The shown repo or its cached queues changed; the panel asks for the Inbox again. */
    'inbox.changed': Record<string, never>
  }
}

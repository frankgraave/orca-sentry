// The panel <-> worker contract (spec §7.7), declared once: src/panel.tsx and src/worker.ts both read it.
export {}

declare module 'orca' {
  /** A screen the panel can be asked to open on (§6.7 click targets). */
  type PanelScreen =
    | { screen: 'inbox' }
    | { screen: 'settings'; tab: 'connections' | 'repos' }
    /** The Issue screen of one Sentry issue, with no list to walk (§7.4 item 1). */
    | { screen: 'issue'; issueId: string }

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
    /** The last "Detect again" that kept the current mapping, shown under the row (§5.1); `confirm`
     *  is a single match that waits for the unlink confirmation (§5.3). */
    detected?:
      | { kind: 'none' }
      | { kind: 'several'; candidates: RepoCandidate[] }
      | { kind: 'confirm'; candidate: RepoCandidate; message: string }
    /** The lines under the row (§5.3). */
    lines: string[]
    /** A mapped repo's On-merge action (§9.1). */
    onMerge?: OnMergeAction
  }
  /** What happens to a repo's Linked issues once a worktree's merge is found (§9.1). */
  type OnMergeAction = 'next-release' | 'resolve' | 'off'
  /** One On-merge banner (§7.3, §9.5), with the buttons it offers by state. */
  type OnMergeBanner = {
    worktreeId: string
    /** The Orca repo, for Change. */
    repoId: string
    title: string
    state: 'pending' | 'undo pending' | 'done' | 'undone'
    lines: string[]
    undo: boolean
    change: boolean
    dismiss: boolean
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
  /** The Linked tab (§7.3): the shown worktree's Linked issues, counted by links. `note` is the
   *  line a remote-host worktree shows. A row Sentry no longer returns is `notFound`. */
  type LinkedQueue = { rows: (IssueRow & { notFound: boolean })[]; count: string; note: string | null }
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
    /** Null with no shown worktree: "Open a worktree in <repo>". */
    linked: LinkedQueue | null
    /** Sentry issues in the Inbox hidden by a Skip, for "N skipped · bring back" (§7.3). */
    skipped: number
    /** Every mapped project answered 403 (§6.5). */
    noAccess: boolean
    /** Every undismissed On-merge run, whatever the shown repo, newest first (§7.3). */
    banners: OnMergeBanner[]
  }

  /** One stack frame on the Trace tab (§7.4), in the order shown: crash first. */
  type FrameView = {
    /** The frame's file as a path in the worktree (#68), and its line. */
    file: string
    line: number | null
    function: string | null
    inApp: boolean
  }
  /** One row of the Steps tab (§7.4): breadcrumbs oldest first, ending with the error. */
  type StepView = { time: string; type: string; what: string }
  /** One table of the Info tab (§7.4). */
  type InfoGroup = { title: 'History' | 'Where' | 'Tags' | 'Ownership'; items: { label: string; value: string }[] }
  /** One entry of the Activity timeline (§7.4), newest first. */
  type ActivityView = {
    id: string
    kind: 'first seen' | 'resolved' | 'regressed' | 'assigned' | 'linked' | 'comment'
    text: string
    at: string
    by: string | null
  }
  /** Where the file button and the Trace source view read from (§7.4): the shown worktree. */
  type SourceAccess =
    | { kind: 'worktree'; worktree: { id: string; name: string } }
    | { kind: 'no worktree'; repo: string }
    | { kind: 'remote host'; worktree: { id: string; name: string } }
  /** One line of a frame's source, read from the shown worktree (§7.4 Trace). */
  type SourceLine = { number: number; text: string }
  /** What the Issue screen shows (§7.4), from the Sentry issue detail and its recommended event. */
  type IssueView = {
    id: string
    shortId: string
    title: string
    status: string
    substatus: string | null
    priority: string | null
    permalink: string
    /** The top in-app frame as `file:line`, for the file button; null without one. */
    location: { file: string; line: number | null } | null
    events: number
    users: number
    lastSeen: string
    release: string | null
    /** For a Regression: the release it came back in, and the one it was resolved in. */
    regression: { cameBackIn: string | null; resolvedIn: string | null } | null
    frames: FrameView[]
    steps: StepView[]
    info: InfoGroup[]
    activity: ActivityView[]
    source: SourceAccess
    /** The worktree Link and Unlink use, and whether the Sentry issue is linked there; null hides
     *  them: no shown worktree, or a target repo other than the shown repo (§7.4). */
    link: { worktree: { id: string; name: string }; linked: boolean } | null
    /** The "Linked here" pill (§7.4 item 2). */
    linkedHere: boolean
    /** The worktree the solid Open <worktree> button shows, once linked there (§7.4 item 6). */
    openWorktree: { id: string; name: string } | null
    /** Fix in worktree is offered: the target repo is on this machine, not an SSH or runtime host (§7.5). */
    canFix: boolean
  }
  /** The agents Fix in worktree offers, as Orca's own ids; `none` starts no agent (§8.3). */
  type FixAgent = 'claude' | 'codex' | 'none'
  /** Settings → Fix (§7.6, §8.3): what applies, and whether each was changed from the built-in. */
  type FixSettings = { template: string; templateChanged: boolean; agent: FixAgent; agentChanged: boolean }
  /** A Resolve, Archive, Take, Skip or comment that went through, for the feedback Callout (§7.2). */
  type Feedback = { id: string; message: string }
  /** A triage action on the Issue screen (§7.4 item 6). */
  type TriageAction = 'resolve' | 'archive' | 'take' | 'skip'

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
    /** What a Repo mapping change would unlink, for the confirmation (§5.3): with `connectionId`
     *  and `projectIds`, an edit to them; without, marking the repo Not using Sentry. */
    'repos.unlinking': {
      input: { projectId: string; connectionId?: string; projectIds?: string[] }
      output: { count: number; message: string | null }
    }
    /** Cancel on Detect again's confirmation: the old mapping stays (§5.1). */
    'repos.dismissDetected': { input: { projectId: string }; output: { ok: true } }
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
    /** Opens the Issue screen on a Sentry issue of the shown repo (§7.4), fetching its detail and
     *  recommended event, reused for 30 s (§6.3). */
    'issue.get': { input: { issueId: string }; output: { ok: true; issue: IssueView } | Refused }
    /** Resolve, Archive, Take or Skip (§7.4 item 6); the feedback's Undo restores the prior state. */
    'issue.act': { input: { issueId: string; action: TriageAction }; output: { ok: true; feedback: Feedback } | Refused }
    /** Posts a comment (§7.4 Activity); Undo deletes it. */
    'issue.comment': { input: { issueId: string; text: string }; output: { ok: true; feedback: Feedback } | Refused }
    /** Undoes what a feedback Callout reported; a failure reads "Couldn't undo: <reason>" (§7.4). */
    'issue.undo': { input: { feedbackId: string }; output: { ok: true } | Refused }
    /** Links the Sentry issue to the shown worktree (§8.1). */
    'issue.link': { input: { issueId: string }; output: { ok: true } | Refused }
    /** Unlinks it from the shown worktree; the feedback's Undo writes the link back (§7.4 Info). */
    'issue.unlink': { input: { issueId: string }; output: { ok: true; feedback: Feedback } | Refused }
    /** Opens a frame's file in the Sentry issue's worktree, at the top (§7.4 item 3). */
    'issue.openFile': { input: { issueId: string; file: string }; output: { ok: true } | Refused }
    /** Fix in worktree (§7.5): creates the worktree in the target repo, then links the Sentry issue to it. */
    'issue.fix': {
      input: { issueId: string; name: string; agent: FixAgent; prompt: string }
      output: { ok: true; worktree: { id: string; name: string } } | Refused
    }
    /** The prompt template and default agent that apply (§8.3). */
    'fix.settings': { output: FixSettings }
    /** Saves the template and / or default agent; `null` is Reset to default (§7.6 Fix). */
    'fix.save': { input: { template?: string | null; agent?: FixAgent | null }; output: FixSettings }
    /** Shows a linked worktree in Orca (§7.4 Open <worktree>). */
    'issue.openWorktree': { input: { worktreeId: string }; output: { ok: true } | Refused }
    /** The source around a frame's line, from the Sentry issue's worktree on disk (§7.4 Trace). */
    'issue.source': {
      input: { issueId: string; file: string; line: number | null }
      output: { ok: true; lines: SourceLine[] } | Refused
    }
    /** Sets a mapped repo's On-merge action (§9.1). */
    'repos.setOnMerge': { input: { projectId: string; action: OnMergeAction }; output: { ok: true } | Refused }
    /** Undo on an On-merge banner (§9.5): cancels a pending run, sets back what it resolved. */
    'onMerge.undo': { input: { worktreeId: string }; output: { ok: true } | Refused }
    /** Dismiss on an On-merge banner (§9.5). */
    'onMerge.dismiss': { input: { worktreeId: string }; output: { ok: true } | Refused }
    /** Whether the person can see the panel: opening it marks every On-merge run seen (§6.7). */
    'panel.visible': { input: { visible: boolean }; output: { ok: true } }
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

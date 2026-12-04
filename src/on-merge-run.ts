// The On-merge run record (spec §2.1, §9.7) and what the panel and the status bar read from it
// (§9.5, §6.7 signal 3). The run is self-contained: its banner, retries and Undo need nothing else.
import type { OnMergeBanner } from 'orca'
import './protocol'
import type { OnMergeAction } from './repo-mapping'

/** A run issue's outcome (§9.7): resolved in next release, resolved by the Resolve action,
 *  resolved because the project has no release, skipped with a reason, or cancelled by Undo. */
export type Outcome = 'next-release' | 'resolved' | 'no-release' | 'skipped' | 'cancelled'
/** A final failure, with the reason the banner gives. */
export type Failed = { failed: string }

export type RunIssue = {
  issueId: string
  shortId: string
  projectId: string
  /** The short id the run first had, when Sentry merged that Sentry issue into this one (§9.3). */
  mergedFrom?: string
  /** Null while the run still owes it its action. */
  outcome: Outcome | null
  reason?: string
  comment: null | 'posted' | 'cancelled' | Failed
  undo?: null | 'set-back' | Failed
  undoComment?: null | 'posted' | 'not-needed' | Failed
}

export type OnMergeRun = {
  state: 'pending' | 'done'
  /** The merged SHA (§9.2): the worktree commit proven merged. */
  sha: string
  branch: string | null
  /** The On-merge action that applied when the merge was found. */
  action: OnMergeAction
  connectionId: string
  /** The Orca repo. */
  projectId: string
  worktreeName: string
  repoName: string
  foundAt: number
  issues: RunIssue[]
  undo: null | 'pending' | 'done'
  dismissed: boolean
  seen: boolean
  /** Its Connection was removed with nothing owed (§4.4): the banner offers only Dismiss. */
  connectionRemoved?: true
}

const RESOLVED: readonly (Outcome | null)[] = ['next-release', 'resolved', 'no-release']
/** Whether the run resolved the Sentry issue. */
export const resolvedBy = (issue: RunIssue) => RESOLVED.includes(issue.outcome)

/** Whether the run still owes Sentry writes: pending, or its Undo pending (§2.4). */
export const owes = (run: OnMergeRun) => run.state === 'pending' || run.undo === 'pending'

/** Whether the run has a banner until dismissed: every run but one under Off (§9.5). */
export const showsBanner = (run: OnMergeRun) => run.action !== 'off' && !run.dismissed

/** Signal 3's text and tone (§6.7). */
export type OnMergeSignal = { text: string; tone: 'warning' | 'success' | 'neutral' }

/** Signal 3 (§6.7) from every run, or null when no run counts. */
export function signalOf(runs: OnMergeRun[]): OnMergeSignal | null {
  const unseen = runs.filter((run) => run.action !== 'off' && !run.seen)
  if (unseen.length === 0) return null
  if (unseen.some((run) => run.state === 'pending')) return { text: 'On merge pending', tone: 'warning' }
  const resolved = unseen.flatMap((run) => run.issues).filter((issue) => resolvedBy(issue) && issue.undo !== 'set-back').length
  return resolved === 0 ? { text: 'On merge: nothing resolved', tone: 'neutral' } : { text: `${resolved} resolved on merge`, tone: 'success' }
}

const shortSha = (sha: string) => sha.slice(0, 7)

/** The comment on each Sentry issue the run resolves (§9.4). */
export function mergeComment(run: OnMergeRun, issue: RunIssue): string {
  const text = `Resolved by Orca on merge of \`${run.branch ?? run.worktreeName}\` (\`${shortSha(run.sha)}\`)`
  return issue.outcome === 'no-release' ? `${text}, no release yet, resolved directly` : text
}

/** How a run issue is named: `<old short id> → merged into <survivor>` after a Sentry merge (§9.3). */
const nameOf = (issue: RunIssue) => (issue.mergedFrom ? `${issue.mergedFrom} → merged into ${issue.shortId}` : issue.shortId)
const reasonOf = (state: unknown) => (state && typeof state === 'object' && 'failed' in state ? String((state as Failed).failed) : null)

/** The banner's lines for a run's outcomes (§9.5). */
function outcomeLines(run: OnMergeRun): string[] {
  const named = (outcome: Outcome) => run.issues.filter((i) => i.outcome === outcome).map(nameOf)
  const lines: string[] = []
  const listed = (label: string, names: string[]) => names.length && lines.push(`${label}: ${names.join(', ')}`)
  listed('Resolved in next release', named('next-release'))
  listed('Resolved', named('resolved'))
  listed('No release yet, resolved directly', named('no-release'))
  for (const issue of run.issues) if (issue.outcome === 'skipped') lines.push(`Skipped ${nameOf(issue)}: ${issue.reason}`)
  listed('Cancelled', named('cancelled'))
  for (const issue of run.issues) {
    const reason = reasonOf(issue.comment)
    if (reason) lines.push(`${issue.shortId}: comment not added: ${reason}`)
  }
  return lines
}

/** What the On-merge banner shows for a run with a banner (§9.5). */
export function bannerOf(worktreeId: string, run: OnMergeRun, repoMapped: boolean): OnMergeBanner {
  const title = `${run.worktreeName} in ${run.repoName} merged at ${shortSha(run.sha)}`
  const base = { worktreeId, repoId: run.projectId, title }
  const removed = run.connectionRemoved ? ['Connection removed'] : []
  const canChange = repoMapped && !run.connectionRemoved
  if (run.state === 'pending') {
    return { ...base, state: 'pending', lines: ['On merge pending', ...outcomeLines(run)], undo: true, change: canChange, dismiss: false }
  }
  if (run.undo === 'pending') return { ...base, state: 'undo pending', lines: ['Undo pending'], undo: false, change: false, dismiss: false }
  if (run.undo === 'done') {
    const setBack = run.issues.filter((i) => i.undo === 'set-back').length
    const failures = run.issues.flatMap((i) => {
      const reason = reasonOf(i.undo) ?? reasonOf(i.undoComment)
      return reason ? [`${i.shortId}: ${reason}`] : []
    })
    const noun = setBack === 1 ? 'Sentry issue' : 'Sentry issues'
    return { ...base, state: 'undone', lines: [`Undone: ${setBack} ${noun} set back to unresolved`, ...failures, ...removed], undo: false, change: false, dismiss: true }
  }
  const lines = outcomeLines(run)
  return {
    ...base,
    state: 'done',
    lines: [...(lines.length ? lines : ['Nothing to resolve']), ...removed],
    undo: !run.connectionRemoved && run.issues.some(resolvedBy),
    change: canChange,
    dismiss: true
  }
}

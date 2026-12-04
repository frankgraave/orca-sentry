// What agent tools return (spec §10.4): compact Markdown with fixed sections, every Sentry issue
// with its short id, numeric id and URL, and caps that say what was left out.
import { exceptionOf, type IssueDetail, type SentryEvent, type SentryFrame } from './issue'

/** At most this many frames, in-app first (§10.4). */
export const FRAME_CAP = 30
/** At most this many breadcrumbs, the newest (§10.4). */
export const BREADCRUMB_CAP = 20
/** About 8K tokens per result (§10.4), at about 4 characters a token. */
export const RESULT_CAP = 32_000

/** A Sentry issue as a summary item needs it: list rows and the detail both have these fields. */
export type SummaryIssue = {
  id: string
  shortId: string
  title: string
  culprit?: string | null
  status?: string | null
  substatus?: string | null
  priority?: string | null
  count?: string | null
  userCount?: number | null
  lastSeen?: string | null
  firstSeen?: string | null
  permalink?: string | null
}

/** `3m ago`, `5h ago`, `2d ago`. */
export function ago(at: string | number, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - (typeof at === 'number' ? at : Date.parse(at))) / 60_000))
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)}h ago`
  return `${Math.floor(minutes / (24 * 60))}d ago`
}

/** `340`, `1.2k`, `3.4M`. */
export function compact(value: string | number): string {
  const n = Number(value)
  if (!Number.isFinite(n)) return String(value)
  if (n < 1000) return String(n)
  const [divisor, unit] = n < 1_000_000 ? [1000, 'k'] : [1_000_000, 'M']
  const scaled = n / divisor
  return `${scaled < 10 ? scaled.toFixed(1).replace(/\.0$/, '') : Math.floor(scaled)}${unit}`
}

/** The summary item (§10.4): short id, numeric id, title and culprit; status, counts and times;
 *  the URL. Fields without a value are left out. */
export function summary(issue: SummaryIssue, extra: string[] = []): string {
  const head = `- **${issue.shortId}** (${issue.id}) ${issue.title}${issue.culprit ? `: \`${issue.culprit}\`` : ''}`
  const facts = [
    issue.status,
    issue.substatus,
    issue.priority,
    issue.count != null && `${compact(issue.count)} events`,
    issue.userCount != null && `${compact(issue.userCount)} users`,
    issue.lastSeen && `last seen ${ago(issue.lastSeen)}`,
    issue.firstSeen && `first seen ${ago(issue.firstSeen)}`
  ].filter(Boolean)
  return [head, facts.length > 0 && `  ${facts.join(' · ')}`, issue.permalink && `  ${issue.permalink}`, ...extra.map((line) => `  ${line}`)]
    .filter(Boolean)
    .join('\n')
}

/** A frame as the stack trace lists it; `path` is its repo path when Sentry knows one. */
type ShownFrame = { frame: SentryFrame; path: string }

/** Frames crash first, in-app before the rest, cut at 30 unless `full`; system frames hidden
 *  unless `full`, and counted (§10.4). */
export function stackTrace(frames: ShownFrame[], full: boolean): { lines: string[]; note: string | null } {
  const crashFirst = [...frames].reverse()
  const inApp = crashFirst.filter((f) => f.frame.inApp)
  const system = crashFirst.filter((f) => !f.frame.inApp)
  const shown = full ? crashFirst : inApp.length > 0 ? inApp : system
  const kept = full ? shown : shown.slice(0, FRAME_CAP)
  const left: string[] = []
  if (!full && inApp.length > 0 && system.length > 0) left.push(`${system.length} system frames hidden`)
  if (kept.length < shown.length) left.push(`${shown.length - kept.length} more frames cut`)
  const lines = kept.map(({ frame, path }) => {
    const where = `${path || frame.filename || frame.absPath || '?'}${frame.lineNo ? `:${frame.lineNo}` : ''}`
    return `- \`${where}\`${frame.function ? ` in ${frame.function}` : ''}${frame.inApp ? '' : ' (system)'}`
  })
  return { lines, note: left.length > 0 ? `${left.join('; ')}; pass \`full_stacktrace: true\` for all frames.` : null }
}

type Crumb = { timestamp: string; type?: string; category?: string | null; message?: string | null; level?: string }

/** The last 20 breadcrumbs, oldest first (§10.3). */
export function breadcrumbs(event: SentryEvent | null): string[] {
  const entry = event?.entries?.find((e) => e.type === 'breadcrumbs') as { data: { values?: Crumb[] } } | undefined
  const all = entry?.data.values ?? []
  const kept = all.slice(-BREADCRUMB_CAP)
  const lines = kept.map((c) => `- ${c.timestamp.slice(11, 19)} ${c.category ?? c.type ?? 'default'}${c.message ? `: ${c.message}` : ''}`)
  return all.length > kept.length ? [`(${all.length - kept.length} older breadcrumbs left out)`, ...lines] : lines
}

const release = (r: IssueDetail['firstRelease']) => r?.shortVersion ?? r?.version ?? null

/** `get_issue` (§10.3): the Sentry issue, then the event's exception, stack trace, breadcrumbs,
 *  tags, request and context. */
export function issueMarkdown(detail: IssueDetail, event: (SentryEvent & { eventID?: string; contexts?: Record<string, unknown> }) | null, trace: { lines: string[]; note: string | null }, eventLabel: string): string {
  const exception = exceptionOf(event)
  const request = event?.entries?.find((e) => e.type === 'request') as { data: { method?: string; url?: string } } | undefined
  const releases = [release(detail.firstRelease) && `first release ${release(detail.firstRelease)}`, release(detail.lastRelease) && `last release ${release(detail.lastRelease)}`].filter(Boolean)
  const sections = [
    summary(detail),
    releases.length > 0 ? releases.join(' · ') : null,
    event ? `Event ${event.eventID ?? '?'} (${eventLabel}) at ${event.dateCreated}` : 'No event could be loaded.',
    '## Exception',
    exception ? [exception.type, exception.value].filter(Boolean).join(': ') : 'None in this event.',
    '## Stack trace',
    trace.lines.length > 0 ? trace.lines.join('\n') : 'No frames in this event.',
    trace.note,
    '## Breadcrumbs',
    breadcrumbs(event).join('\n') || 'None.',
    // The issue detail lists its tag keys without their values, so the event's tags stand in.
    '## Tags',
    (event?.tags ?? []).map(({ key, value }) => `- ${key}: ${value}`).join('\n') || 'None.',
    request?.data.url ? `## Request\n${request.data.method ?? 'GET'} ${request.data.url}` : null,
    event?.contexts && Object.keys(event.contexts).length > 0 ? `## Context\n${contextLines(event.contexts)}` : null
  ]
  return sections.filter((s) => s !== null && s !== '').join('\n\n')
}

/** One line per context, its scalar fields as `key=value`. */
function contextLines(contexts: Record<string, unknown>): string {
  return Object.entries(contexts)
    .map(([name, value]) => {
      const fields = value && typeof value === 'object' ? Object.entries(value).filter(([, v]) => v !== null && typeof v !== 'object') : []
      return `- ${name}: ${fields.map(([k, v]) => `${k}=${String(v)}`).join(', ')}`
    })
    .join('\n')
}

/** Cuts a result to about 8K tokens, saying so (§10.4). */
export function capped(text: string, more: string): string {
  if (text.length <= RESULT_CAP) return text
  return `${text.slice(0, RESULT_CAP)}\n\n(Cut at about 8K tokens; ${more}.)`
}

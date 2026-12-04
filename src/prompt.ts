// Fix in worktree's default worktree name and prompt (spec §7.5, §8.2). Pure, so the panel and the
// worker can share it.
import type { FixAgent } from 'orca'
import './protocol'

/** The built-in prompt template (§8.2). */
export const DEFAULT_TEMPLATE = `Fix Sentry issue {{shortId}}: {{title}}
{{url}}

{{reason}}
{{events}} events
Last seen in {{release}}
Top in-app frame: {{location}}

This worktree is linked to {{shortId}}. For the stack trace, breadcrumbs
and tags, call the get_issue tool of the sentry-for-orca MCP server (not
another Sentry connector); use its list_events tool if you need other
occurrences.

Find the root cause rather than guarding the symptom. Where practical,
add a test that fails before your fix. When the cause is outside this
repo or not a code bug, stop and explain instead of changing code.
Don't change the issue's status in Sentry: merging this branch takes
care of that.`

/** The agents offered, as Orca's own ids, the built-in default first (§8.3). */
export const AGENTS: { value: FixAgent; label: string }[] = [
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'none', label: 'No agent' }
]
export const DEFAULT_AGENT: FixAgent = 'claude'

/** The fixed set of placeholders (§8.2). */
export const PLACEHOLDERS = ['shortId', 'title', 'url', 'location', 'reason', 'events', 'release'] as const
export type PromptValues = Partial<Record<(typeof PLACEHOLDERS)[number], string>>

const SLUG_MAX = 40
/** Letters NFKD leaves whole, as their plain ASCII spelling. */
const UNDECOMPOSED: Record<string, string> = {
  ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', þ: 'th',
  Æ: 'AE', Œ: 'OE', Ø: 'O', Ł: 'L', Đ: 'D', Þ: 'TH'
}

/** `sentry/<shortid>-<slug>` (§7.5): the slug from the title, lowercase ASCII, runs of other
 *  characters as one `-`, cut to at most 40 characters at the last `-`; an empty slug goes with
 *  its dash. */
export function worktreeName(shortId: string, title: string): string {
  let slug = title
    .replace(/[ßæœøłđþÆŒØŁĐÞ]/g, (letter) => UNDECOMPOSED[letter]!)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (slug.length > SLUG_MAX) {
    // A dash at index 40 means the first 40 characters end on a whole word.
    const cut = slug.lastIndexOf('-', SLUG_MAX)
    slug = slug.slice(0, cut > 0 ? cut : SLUG_MAX).replace(/-+$/, '')
  }
  return `sentry/${shortId.toLowerCase()}${slug ? `-${slug}` : ''}`
}

/** Fills the template (§8.2): a line with any placeholder lacking a value is dropped; an unknown
 *  placeholder stays as it is. No conditional syntax. */
export function renderPrompt(template: string, values: PromptValues): string {
  const known = new Set<string>(PLACEHOLDERS)
  return template
    .split('\n')
    .flatMap((line) => {
      const names = [...line.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!).filter((name) => known.has(name))
      if (names.some((name) => !values[name as keyof PromptValues])) return []
      return [line.replace(/\{\{(\w+)\}\}/g, (all, name: string) => (known.has(name) ? values[name as keyof PromptValues]! : all))]
    })
    .join('\n')
}

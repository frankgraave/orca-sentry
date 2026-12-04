// The Fix in worktree screen (spec §7.5): the worktree name, the agent and its prompt, prefilled from
// the open Sentry issue; Create makes the worktree in the target repo and links the Sentry issue to it.
import {
  atom,
  Button,
  Callout,
  Field,
  Heading,
  Input,
  plugin,
  read,
  Row,
  Select,
  set,
  Stack,
  Text,
  Textarea,
  update,
  type FixAgent,
  type IssueView
} from 'orca'
import { AGENTS, renderPrompt, worktreeName, type PromptValues } from './prompt'
import './protocol'
import { REASONS } from './reasons'

/** The open Fix in worktree screen: its fields, and Orca's error from the last Create. Kept per
 *  workspace, so an edited prompt survives a panel reload. */
type Draft = { issue: IssueView; name: string; agent: FixAgent; prompt: string; error?: string }
export const fixDraft = atom<Draft | null>('fixDraft', null, { persist: 'workspace' })
const creating = atom(false)

/** The placeholders' values, from what the Issue screen already loaded (§8.2). */
export function promptValues(issue: IssueView): PromptValues {
  const location = issue.location && `${issue.location.file}${issue.location.line ? `:${issue.location.line}` : ''}`
  return {
    shortId: issue.shortId,
    title: issue.title,
    url: issue.permalink,
    location: location ?? undefined,
    reason: REASONS[issue.substatus ?? '']?.label,
    events: String(issue.events),
    release: issue.release ?? undefined
  }
}

/** Opens the screen with the name from the slug rule, the default agent and the rendered template. */
export async function openFix(issue: IssueView): Promise<void> {
  const settings = await plugin.request('fix.settings')
  set(fixDraft, {
    issue,
    name: worktreeName(issue.shortId, issue.title),
    agent: settings.agent,
    prompt: renderPrompt(settings.template, promptValues(issue))
  })
}

/** Any edit clears Orca's last error; a refused Create sets it. */
const edit = (fields: Partial<Draft>) => update(fixDraft, (draft) => (draft ? { ...draft, error: undefined, ...fields } : draft))

/** Create (§7.5). An edited prompt is for this run only; it is never saved to the template. */
async function create(draft: Draft, onCreated: () => void): Promise<void> {
  set(creating, true)
  try {
    const { issue, name, agent, prompt } = draft
    const result = await plugin.request('issue.fix', { issueId: issue.id, name: name.trim(), agent, prompt })
    if (!result.ok) return edit({ error: result.message })
    set(fixDraft, null)
    onCreated()
  } finally {
    set(creating, false)
  }
}

export function FixScreen({ onCreated }: { onCreated: () => void }) {
  const draft = read(fixDraft)
  const waiting = read(creating)
  if (!draft) return null
  return (
    <Stack gap="md">
      <Row align="center">
        <Button variant="ghost" size="sm" onPress={() => set(fixDraft, null)}>
          {`‹ ${draft.issue.shortId}`}
        </Button>
      </Row>
      <Stack gap="xs">
        <Heading level={1}>Fix in worktree</Heading>
        <Text muted size="sm">
          {draft.issue.title}
        </Text>
      </Stack>
      {/* Orca's own error: a name clash it can't resolve, a disabled agent, anything else (§7.5). */}
      {draft.error ? <Callout tone="danger" title={draft.error} /> : null}
      <Field label="Worktree name">
        <Input label="Worktree name" labelHidden value={draft.name} onChange={(name) => edit({ name })} />
      </Field>
      <Select label="Agent" value={draft.agent} options={AGENTS} onChange={(agent) => edit({ agent: agent as FixAgent })} />
      {draft.agent === 'none' ? null : (
        <Textarea label="Prompt" rows={12} value={draft.prompt} onChange={(prompt) => edit({ prompt })} />
      )}
      <Button variant="solid" disabled={waiting || draft.name.trim() === ''} onPress={() => void create(draft, onCreated)}>
        Create worktree
      </Button>
    </Stack>
  )
}

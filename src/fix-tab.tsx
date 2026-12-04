// Settings → Fix (spec §7.6, §8.3): the prompt template and the default agent, each with Reset to
// default and Undo. Values are stored only when changed.
import { atom, Button, Callout, plugin, read, Row, Select, set, Skeleton, Stack, Text, Textarea, type FixAgent, type FixSettings } from 'orca'
import { AGENTS, DEFAULT_AGENT, PLACEHOLDERS } from './prompt'
import './protocol'

/** What applies now, as the worker last said; undefined until it answers. */
const fixSettings = atom<FixSettings | undefined>(undefined)
/** The template as edited, until saved. */
const templateDraft = atom<string | null>(null)
/** The last Reset, with the value its Undo writes back (§7.2). */
const reset = atom<{ message: string; undo: { template?: string; agent?: FixAgent } } | null>(null)
const saving = atom(false)

export function loadFixSettings(): void {
  void plugin.request('fix.settings').then((settings) => set(fixSettings, settings))
}

async function save(change: { template?: string | null; agent?: FixAgent | null }): Promise<void> {
  set(saving, true)
  try {
    set(fixSettings, await plugin.request('fix.save', change))
    if (change.template !== undefined) set(templateDraft, null)
  } finally {
    set(saving, false)
  }
}

async function resetTemplate(current: string): Promise<void> {
  await save({ template: null })
  set(reset, { message: 'Prompt template reset to default', undo: { template: current } })
}

async function resetAgent(current: FixAgent): Promise<void> {
  await save({ agent: null })
  set(reset, { message: `Default agent reset to ${AGENTS.find((a) => a.value === DEFAULT_AGENT)!.label}`, undo: { agent: current } })
}

export function FixTab() {
  const settings = read(fixSettings)
  const waiting = read(saving)
  const shownReset = read(reset)
  if (!settings) return <Skeleton lines={4} label="Loading the Fix settings" />
  const draft = read(templateDraft) ?? settings.template
  return (
    <Stack gap="md">
      {shownReset ? (
        <Callout tone="success" title={shownReset.message}>
          <Row gap="xs">
            <Button
              size="xs"
              variant="outline"
              disabled={waiting}
              onPress={() => {
                set(reset, null)
                void save(shownReset.undo)
              }}
            >
              Undo
            </Button>
            <Button size="xs" variant="ghost" onPress={() => set(reset, null)}>
              Dismiss
            </Button>
          </Row>
        </Callout>
      ) : null}
      <Stack gap="xs">
        <Select
          label="Default agent"
          value={settings.agent}
          options={AGENTS}
          disabled={waiting}
          onChange={(agent) => void save({ agent: agent as FixAgent })}
        />
        {settings.agentChanged ? (
          <Row>
            <Button size="xs" variant="ghost" disabled={waiting} onPress={() => void resetAgent(settings.agent)}>
              Reset to default
            </Button>
          </Row>
        ) : null}
      </Stack>
      <Stack gap="xs">
        <Textarea label="Prompt template" rows={16} value={draft} onChange={(text) => set(templateDraft, text)} />
        <Text size="xs" muted>
          {`${PLACEHOLDERS.map((name) => `{{${name}}}`).join(' ')} · a line whose placeholder has no value is left out`}
        </Text>
        <Row gap="xs">
          <Button variant="outline" size="sm" disabled={waiting || draft === settings.template} onPress={() => void save({ template: draft })}>
            Save template
          </Button>
          {settings.templateChanged ? (
            <Button variant="ghost" size="sm" disabled={waiting} onPress={() => void resetTemplate(settings.template)}>
              Reset to default
            </Button>
          ) : null}
        </Row>
      </Stack>
    </Stack>
  )
}

// The prompt template and default agent (spec §8.3): one each per Orca host, stored only when
// changed, so the built-in defaults apply (and can improve) until then.
import type { FixAgent, FixSettings } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { DEFAULT_AGENT, DEFAULT_TEMPLATE } from './prompt'

const TEMPLATE_KEY = 'promptTemplate'
const AGENT_KEY = 'defaultAgent'

export function createFixSettings(orca: OrcaWorkerApi) {
  async function read(): Promise<FixSettings> {
    const template = (await orca.storage.get(TEMPLATE_KEY)) as string | null
    const agent = (await orca.storage.get(AGENT_KEY)) as FixAgent | null
    return {
      template: template ?? DEFAULT_TEMPLATE,
      templateChanged: template !== null,
      agent: agent ?? DEFAULT_AGENT,
      agentChanged: agent !== null
    }
  }

  /** Stores a value, or deletes it when it is null (Reset to default) or the built-in one. */
  async function store(key: string, value: string | null | undefined, builtIn: string): Promise<void> {
    if (value === undefined) return
    if (value === null || value === builtIn) await orca.storage.delete(key)
    else await orca.storage.set(key, value)
  }

  return {
    read,

    /** Saves what changed; `null` resets that one to its default (§7.6 Fix). */
    async save({ template, agent }: { template?: string | null; agent?: FixAgent | null }): Promise<FixSettings> {
      await store(TEMPLATE_KEY, template, DEFAULT_TEMPLATE)
      await store(AGENT_KEY, agent, DEFAULT_AGENT)
      return read()
    }
  }
}

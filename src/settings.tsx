// The Settings screen (spec §7.6): the Repos tab (§5.3, in repos-tab.tsx) and the Connections tab
// (§4): each Connection's status, Add, Replace token, Rename and Remove. Every action is a worker
// request.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  Field,
  Grid,
  Input,
  plugin,
  read,
  Row,
  Select,
  set,
  Skeleton,
  Stack,
  Tab,
  Tabs,
  Text,
  update,
  type ConnectionView
} from 'orca'
import './protocol'
import { FixTab, loadFixSettings } from './fix-tab'
import { Repos } from './repos-tab'

/** The Settings tab on show; a status bar click target can pick it (§6.7). */
export type SettingsTab = 'repos' | 'connections' | 'fix'
/** The Settings tab on show. */
export const settingsTab = atom<SettingsTab>('repos')

/** Shows a Settings tab; the Fix tab loads its settings as it opens. */
export function showSettingsTab(tab: SettingsTab): void {
  set(settingsTab, tab)
  if (tab === 'fix') loadFixSettings()
}

type Removal = { repoMappings: number; linkedIssues: number; unfinishedOnMergeRuns: number }

/** The Connections, as the worker last listed them; undefined until it answers. */
const connections = atom<ConnectionView[] | undefined>(undefined)

/** The one Connection being changed, if any, and the form's state. */
type Editing =
  | { id: string; mode: 'replace' | 'rename'; value: string; error?: string }
  | { id: string; mode: 'remove'; removal: Removal }
const editing = atom<Editing | null>(null)

/** The Add form (§4.1): the token first, then the org and the name. */
type AddForm =
  | { step: 'token'; token: string; error?: string }
  | { step: 'org'; token: string; orgs: { slug: string; name: string }[]; org: string; name: string; error?: string }
const EMPTY_ADD_FORM: AddForm = { step: 'token', token: '' }
const addForm = atom<AddForm>(EMPTY_ADD_FORM)

/** Whether a request from this screen is on its way, so its buttons wait. */
const busy = atom(false)

/** Asks the worker for the Connections again; the panel calls it on mount and on each change. */
export function loadConnections(): void {
  void plugin.request('connections.list').then(({ connections: list }) => set(connections, list))
}

async function whileBusy<T>(work: () => Promise<T>): Promise<T> {
  set(busy, true)
  try {
    return await work()
  } finally {
    set(busy, false)
  }
}

const STATUS_TONE = { OK: 'success', Rejected: 'danger', Unreachable: 'warning' } as const

/** The Settings screen (§7.6): Repos, Connections and Fix. */
export function Settings() {
  return (
    <Tabs label="Settings" value={read(settingsTab)} onChange={(tab) => showSettingsTab(tab as SettingsTab)}>
      <Tab value="repos" label="Repos">
        <Repos connections={read(connections)} />
      </Tab>
      <Tab value="connections" label="Connections">
        <Connections />
      </Tab>
      <Tab value="fix" label="Fix">
        <FixTab />
      </Tab>
    </Tabs>
  )
}

function Connections() {
  const list = read(connections)
  if (list === undefined) return <Skeleton lines={3} label="Loading the Connections" />
  return (
    <Stack gap="md">
      {list.length === 0 ? <EmptyState icon="plug" title="No Connections yet" /> : null}
      {list.map((connection) => (
        <ConnectionCard key={connection.id} connection={connection} />
      ))}
      <AddConnection />
    </Stack>
  )
}

function ConnectionCard({ connection }: { connection: ConnectionView }) {
  const edit = read(editing)
  const waiting = read(busy)
  const mine = edit?.id === connection.id ? edit : null
  const start = (mode: 'replace' | 'rename') =>
    set(editing, { id: connection.id, mode, value: mode === 'rename' ? connection.name : '' })
  const startRemove = async () => {
    const removal = await plugin.request('connections.removal', { id: connection.id })
    set(editing, { id: connection.id, mode: 'remove', removal })
  }
  return (
    <Card>
      <Stack gap="sm">
        {/* The status sits beside the name it belongs to. */}
        <Row justify="between" align="center" gap="sm">
          <Text weight="semibold">{connection.name}</Text>
          <Badge tone={STATUS_TONE[connection.status]}>{connection.status}</Badge>
        </Row>
        <Text muted size="sm">
          {connection.org}
        </Text>
        {connection.status === 'Rejected' ? <Text tone="danger">Token rejected – replace token</Text> : null}
        {mine?.mode === 'remove' ? (
          <RemoveConfirmation connection={connection} removal={mine.removal} />
        ) : mine ? (
          <EditForm connection={connection} edit={mine} />
        ) : (
          <Grid columns={3} gap="sm">
            <Button variant="outline" disabled={waiting} onPress={() => start('replace')}>
              Replace token
            </Button>
            <Button variant="outline" disabled={waiting} onPress={() => start('rename')}>
              Rename
            </Button>
            <Button variant="outline" tone="danger" disabled={waiting} onPress={() => void startRemove()}>
              Remove
            </Button>
          </Grid>
        )}
      </Stack>
    </Card>
  )
}

function EditForm({
  connection,
  edit
}: {
  connection: ConnectionView
  edit: { id: string; mode: 'replace' | 'rename'; value: string; error?: string }
}) {
  const waiting = read(busy)
  const replacing = edit.mode === 'replace'
  const submit = async () => {
    const result = await whileBusy(() =>
      replacing
        ? plugin.request('connections.replaceToken', { id: connection.id, token: edit.value })
        : plugin.request('connections.rename', { id: connection.id, name: edit.value })
    )
    if (result.ok) set(editing, null)
    else update(editing, (current) => (current && current.mode !== 'remove' ? { ...current, error: result.message } : current))
  }
  const setValue = (value: string) =>
    update(editing, (current) => (current && current.mode !== 'remove' ? { ...current, value, error: undefined } : current))
  return (
    <Stack gap="sm">
      <Field label={replacing ? 'New token' : 'Name'} error={edit.error}>
        <Input
          label={replacing ? 'New token' : 'Name'}
          labelHidden
          type={replacing ? 'password' : 'text'}
          value={edit.value}
          invalid={edit.error !== undefined}
          onChange={setValue}
          onSubmit={() => void submit()}
        />
      </Field>
      <Grid columns={2} gap="sm">
        <Button variant="outline" disabled={waiting || edit.value.trim() === ''} onPress={() => void submit()}>
          {replacing ? 'Save token' : 'Save name'}
        </Button>
        <Button variant="outline" disabled={waiting} onPress={() => set(editing, null)}>
          Cancel
        </Button>
      </Grid>
    </Stack>
  )
}

function RemoveConfirmation({ connection, removal }: { connection: ConnectionView; removal: Removal }) {
  const waiting = read(busy)
  const remove = async () => {
    await whileBusy(() => plugin.request('connections.remove', { id: connection.id }))
    set(editing, null)
  }
  return (
    <Callout tone="danger" title={`Remove ${connection.name}?`}>
      <Stack gap="sm">
        <Text>
          {`This removes ${removal.repoMappings} Repo mappings, ${removal.linkedIssues} Linked issues, ${removal.unfinishedOnMergeRuns} unfinished On-merge runs. Nothing changes in Sentry.`}
        </Text>
        <Grid columns={2} gap="sm">
          <Button variant="outline" tone="danger" disabled={waiting} onPress={() => void remove()}>
            Remove Connection
          </Button>
          <Button variant="outline" disabled={waiting} onPress={() => set(editing, null)}>
            Cancel
          </Button>
        </Grid>
      </Stack>
    </Callout>
  )
}

function AddConnection() {
  const form = read(addForm)
  const waiting = read(busy)

  const listOrgs = async () => {
    if (form.step !== 'token') return
    const result = await whileBusy(() => plugin.request('connections.orgs', { token: form.token }))
    if (!result.ok) return set(addForm, { ...form, error: result.message })
    // With only one org, it is picked automatically (§4.1 step 2).
    const [first] = result.orgs
    set(addForm, {
      step: 'org',
      token: form.token,
      orgs: result.orgs,
      org: result.orgs.length === 1 ? first!.slug : '',
      name: result.orgs.length === 1 ? first!.name : ''
    })
  }
  const add = async () => {
    if (form.step !== 'org') return
    const result = await whileBusy(() =>
      plugin.request('connections.add', { token: form.token, org: form.org, name: form.name })
    )
    if (result.ok) set(addForm, EMPTY_ADD_FORM)
    else set(addForm, { ...form, error: result.message })
  }

  if (form.step === 'token') {
    return (
      <Card title="Add a Connection" description="A sentry.io personal token">
        <Stack gap="sm">
          <Field label="Token" error={form.error}>
            <Input
              label="Token"
              labelHidden
              type="password"
              value={form.token}
              invalid={form.error !== undefined}
              onChange={(token) => set(addForm, { step: 'token', token })}
              onSubmit={() => void listOrgs()}
            />
          </Field>
          <Button variant="solid" disabled={waiting || form.token.trim() === ''} onPress={() => void listOrgs()}>
            Continue
          </Button>
        </Stack>
      </Card>
    )
  }

  const pick = (slug: string) =>
    set(addForm, { ...form, org: slug, name: form.orgs.find((org) => org.slug === slug)?.name ?? form.name, error: undefined })
  return (
    <Card title="Add a Connection">
      <Stack gap="sm">
        <Select
          label="Organization"
          value={form.org}
          placeholder="Pick an organization"
          options={form.orgs.map(({ slug, name }) => ({ value: slug, label: name }))}
          onChange={pick}
        />
        <Field label="Name" error={form.error}>
          <Input
            label="Name"
            labelHidden
            value={form.name}
            invalid={form.error !== undefined}
            onChange={(name) => set(addForm, { ...form, name, error: undefined })}
          />
        </Field>
        <Grid columns={2} gap="sm">
          <Button variant="solid" disabled={waiting || form.org === ''} onPress={() => void add()}>
            Add Connection
          </Button>
          <Button variant="outline" disabled={waiting} onPress={() => set(addForm, EMPTY_ADD_FORM)}>
            Cancel
          </Button>
        </Grid>
      </Stack>
    </Card>
  )
}

// Settings → Repos (spec §5.3): every Orca repo with its Repo mapping status, and its actions:
// confirm a suggestion, map by hand, edit projects, Detect again, mark / unmark Not using Sentry, and
// a mapped repo's On-merge action (§9.1).
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  EmptyState,
  Grid,
  IconButton,
  plugin,
  read,
  Row,
  Select,
  set,
  Skeleton,
  Stack,
  Text,
  update,
  type ConnectionView,
  type OnMergeAction,
  type RepoCandidate,
  type RepoRow,
  type RepoStatus,
  type SentryProjectView
} from 'orca'
import './protocol'

/** The repos, as the worker last listed them; undefined until it answers. */
const repos = atom<RepoRow[] | undefined>(undefined)

/** The one repo being mapped or edited by hand (§5.2), with the Connection's projects to tick. */
type MapForm = {
  projectId: string
  connectionId: string
  projects: SentryProjectView[] | undefined
  ticked: string[]
  error?: string
}
const mapForm = atom<MapForm | null>(null)

const busy = atom(false)

/** A refused action shown on its repo's card when no map form is open. */
const notice = atom<{ projectId: string; message: string } | null>(null)

/** A change waiting for the unlink confirmation (§5.3): "3 Linked issues in project api will be
 *  unlinked". `run` makes the change once confirmed. */
type Confirming = { projectId: string; message: string; run: () => Promise<void> }
const confirming = atom<Confirming | null>(null)

/** Runs a Repo mapping change, first asking the worker what it would unlink; when any Linked issue
 *  would go, the card asks to confirm instead. `mapping` null is marking Not using Sentry. */
async function confirmUnlinking(
  projectId: string,
  mapping: { connectionId: string; projectIds: string[] } | null,
  run: () => Promise<void>
): Promise<void> {
  const { message } = await plugin.request('repos.unlinking', mapping ? { projectId, ...mapping } : { projectId })
  if (message) set(confirming, { projectId, message, run })
  else await run()
}

/** Asks the worker for the repos again; the panel calls it on mount and on each change. */
export function loadRepos(): void {
  void plugin.request('repos.list').then(({ repos: list }) => set(repos, list))
}

const STATUS_TONE: Record<RepoStatus, 'success' | 'neutral' | 'warning'> = {
  'Mapped (auto)': 'success',
  'Mapped (manual)': 'success',
  Suggested: 'warning',
  'Not mapped': 'neutral',
  'Not using Sentry': 'neutral'
}

/** Sends a repo action; a refusal shows on the open map form. */
async function sendRepoAction(
  projectId: string,
  work: () => Promise<{ ok: boolean; message?: string }>
): Promise<void> {
  set(busy, true)
  set(notice, null)
  try {
    const result = await work()
    if (result.ok) return
    const message = result.message ?? ''
    if (read(mapForm)?.projectId === projectId) update(mapForm, (form) => (form ? { ...form, error: message } : form))
    else set(notice, { projectId, message })
  } finally {
    set(busy, false)
  }
}

/** The On-merge action dropdown's options (§9.1). */
const ON_MERGE: { value: OnMergeAction; label: string }[] = [
  { value: 'next-release', label: 'Resolve in next release' },
  { value: 'resolve', label: 'Resolve' },
  { value: 'off', label: 'Off' }
]

const describe = (projects: SentryProjectView[]) => projects.map(({ slug }) => slug).join(', ')

/** The Repos tab; `connections` are the Connections a repo can be mapped under. */
export function Repos({ connections }: { connections: ConnectionView[] | undefined }) {
  const list = read(repos)
  if (list === undefined || connections === undefined) return <Skeleton lines={3} label="Loading the repos" />
  if (list.length === 0) return <EmptyState icon="folder" title="No repos in Orca yet" />
  return (
    <Stack gap="md">
      {connections.length === 0 ? (
        <Text muted>Add a Connection to map repos to Sentry projects.</Text>
      ) : null}
      {list.map((repo) => (
        <RepoCard key={repo.projectId} repo={repo} connections={connections} />
      ))}
    </Stack>
  )
}

function RepoCard({ repo, connections }: { repo: RepoRow; connections: ConnectionView[] }) {
  const form = read(mapForm)
  const waiting = read(busy)
  const shown = read(notice)
  const editing = form?.projectId === repo.projectId ? form : null
  const mapped = repo.status === 'Mapped (auto)' || repo.status === 'Mapped (manual)'
  const canMap = connections.length > 0

  const startMap = () => {
    const connectionId = repo.connection?.id ?? connections[0]!.id
    const ticked = repo.connection?.id === connectionId ? (repo.projects ?? []).map((p) => p.id) : []
    openForm(repo.projectId, connectionId, ticked)
  }
  const id = { projectId: repo.projectId }

  return (
    <Card>
      <Stack gap="sm">
        <Row justify="between" align="center" gap="sm">
          <Text weight="semibold">{repo.name}</Text>
          <Badge tone={STATUS_TONE[repo.status]}>{repo.status}</Badge>
        </Row>
        {mapped && repo.connection ? (
          <Text muted size="sm">{`${repo.connection.name} · ${describe(repo.projects ?? [])}`}</Text>
        ) : null}
        {mapped && repo.onMerge ? (
          <Select
            label="On merge"
            value={repo.onMerge}
            options={ON_MERGE}
            disabled={waiting}
            onChange={(action) =>
              void sendRepoAction(repo.projectId, () =>
                plugin.request('repos.setOnMerge', { ...id, action: action as OnMergeAction })
              )
            }
          />
        ) : null}
        {repo.lines.map((line) => (
          <Text key={line} muted size="sm">
            {line}
          </Text>
        ))}

        {repo.status === 'Suggested' ? (
          <Candidates
            title="Matches several Connections: confirm one"
            candidates={repo.candidates ?? []}
            onPick={(connectionId) => void sendRepoAction(repo.projectId, () => plugin.request('repos.confirm', { ...id, connectionId }))}
          />
        ) : null}
        {repo.detected?.kind === 'several' ? (
          <Candidates
            title="Matches several Connections: pick one"
            candidates={repo.detected.candidates}
            onPick={(connectionId) => {
              const projectIds = (repo.detected?.kind === 'several' ? repo.detected.candidates : [])
                .find((c) => c.connection.id === connectionId)
                ?.projects.map((p) => p.id) ?? []
              void confirmUnlinking(repo.projectId, { connectionId, projectIds }, () =>
                sendRepoAction(repo.projectId, () => plugin.request('repos.pick', { ...id, connectionId }))
              )
            }}
          />
        ) : null}
        {repo.detected?.kind === 'confirm' ? <DetectedConfirmation repo={repo} detected={repo.detected} /> : null}
        {read(confirming)?.projectId === repo.projectId ? (
          <UnlinkConfirmation
            message={read(confirming)!.message}
            confirmLabel="Unlink and save"
            onConfirm={() => {
              const run = read(confirming)?.run
              set(confirming, null)
              void run?.()
            }}
            onCancel={() => set(confirming, null)}
          />
        ) : null}
        {repo.detected?.kind === 'none' ? <Text muted size="sm">No match found</Text> : null}
        {shown?.projectId === repo.projectId ? <Text tone="danger">{shown.message}</Text> : null}

        {editing ? (
          <MapProjects repo={repo} form={editing} connections={connections} />
        ) : repo.status === 'Not using Sentry' ? (
          <Grid columns={1} gap="sm">
            <Button
              variant="outline"
              disabled={waiting}
              onPress={() => void sendRepoAction(repo.projectId, () => plugin.request('repos.unmarkNotUsingSentry', id))}
            >
              Use Sentry
            </Button>
          </Grid>
        ) : (
          // Edit projects and Detect again are icons, so the row fits a narrow panel; Not using
          // Sentry keeps its words, as it deletes the Repo mapping, often with no confirmation (#85).
          <Row gap="sm" align="center">
            <IconButton
              icon={mapped ? 'edit' : 'link'}
              label={mapped ? 'Edit projects' : 'Map'}
              variant="outline"
              disabled={waiting || !canMap}
              onPress={startMap}
            />
            {repo.remoteHost ? null : (
              <IconButton
                icon="search"
                label="Detect again"
                variant="outline"
                disabled={waiting || !canMap}
                onPress={() => void sendRepoAction(repo.projectId, () => plugin.request('repos.detectAgain', id))}
              />
            )}
            <Button
              variant="outline"
              disabled={waiting}
              onPress={() =>
                void confirmUnlinking(repo.projectId, null, () =>
                  sendRepoAction(repo.projectId, () => plugin.request('repos.markNotUsingSentry', id))
                )
              }
            >
              Not using Sentry
            </Button>
          </Row>
        )}
      </Stack>
    </Card>
  )
}

/** The §5.3 confirmation on a repo's card: what would be unlinked, with confirm and Cancel. */
function UnlinkConfirmation({
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel
}: {
  title?: string
  message: string
  confirmLabel: string
  onConfirm: () => void
  onCancel: () => void
}) {
  const waiting = read(busy)
  return (
    <Callout tone="warning" title={title ?? message}>
      <Stack gap="xs">
        {title ? <Text size="sm">{message}</Text> : null}
        <Row gap="xs">
          <Button size="sm" variant="outline" disabled={waiting} onPress={onConfirm}>
            {confirmLabel}
          </Button>
          <Button size="sm" variant="ghost" disabled={waiting} onPress={onCancel}>
            Cancel
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

/** Detect again's single match that would unlink Linked issues (§5.1): Use it, or Cancel to keep
 *  the old mapping. */
function DetectedConfirmation({ repo, detected }: { repo: RepoRow; detected: Extract<RepoRow['detected'], { kind: 'confirm' }> }) {
  const id = { projectId: repo.projectId }
  const { connection, projects } = detected.candidate
  return (
    <UnlinkConfirmation
      title={`Detect again found ${connection.name} · ${describe(projects)}`}
      message={detected.message}
      confirmLabel="Use it"
      onConfirm={() => void sendRepoAction(repo.projectId, () => plugin.request('repos.pick', { ...id, connectionId: connection.id }))}
      onCancel={() => void plugin.request('repos.dismissDetected', id)}
    />
  )
}

function Candidates({
  title,
  candidates,
  onPick
}: {
  title: string
  candidates: RepoCandidate[]
  onPick: (connectionId: string) => void
}) {
  const waiting = read(busy)
  return (
    <Stack gap="xs">
      <Text size="sm">{title}</Text>
      {candidates.map(({ connection, projects }) => (
        <Row key={connection.id} justify="between" align="center" gap="sm">
          <Text muted size="sm">{`${connection.name} · ${describe(projects)}`}</Text>
          <Button variant="outline" size="sm" disabled={waiting} onPress={() => onPick(connection.id)}>
            {`Use ${connection.name}`}
          </Button>
        </Row>
      ))}
    </Stack>
  )
}

/** Opens the map form for a repo and loads the Connection's projects into it. */
function openForm(projectId: string, connectionId: string, ticked: string[]): void {
  set(mapForm, { projectId, connectionId, projects: undefined, ticked })
  void plugin.request('repos.projects', { connectionId }).then((result) =>
    update(mapForm, (form) =>
      form?.projectId === projectId && form.connectionId === connectionId
        ? result.ok
          ? { ...form, projects: result.projects }
          : { ...form, projects: [], error: result.message }
        : form
    )
  )
}

function MapProjects({
  repo,
  form,
  connections
}: {
  repo: RepoRow
  form: MapForm
  connections: ConnectionView[]
}) {
  const waiting = read(busy)
  const toggle = (projectId: string, checked: boolean) =>
    update(mapForm, (current) =>
      current
        ? {
            ...current,
            error: undefined,
            ticked: checked ? [...current.ticked, projectId] : current.ticked.filter((id) => id !== projectId)
          }
        : current
    )
  const save = async () => {
    const mapping = { connectionId: form.connectionId, projectIds: form.ticked }
    await confirmUnlinking(repo.projectId, mapping, async () => {
      await sendRepoAction(repo.projectId, () => plugin.request('repos.map', { projectId: repo.projectId, ...mapping }))
      if (!read(mapForm)?.error) set(mapForm, null)
    })
  }
  return (
    <Stack gap="sm">
      {connections.length > 1 ? (
        <Select
          label="Connection"
          value={form.connectionId}
          options={connections.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={(connectionId) =>
            openForm(repo.projectId, connectionId, connectionId === repo.connection?.id ? form.ticked : [])
          }
        />
      ) : null}
      {form.projects === undefined ? (
        <Skeleton lines={2} label="Loading the projects" />
      ) : (
        form.projects.map((project) => (
          <Checkbox
            key={project.id}
            label={project.slug}
            checked={form.ticked.includes(project.id)}
            onChange={(checked) => toggle(project.id, checked)}
          />
        ))
      )}
      {form.error ? <Text tone="danger">{form.error}</Text> : null}
      <Grid columns={2} gap="sm">
        <Button variant="outline" disabled={waiting || form.ticked.length === 0} onPress={() => void save()}>
          Save
        </Button>
        <Button variant="outline" disabled={waiting} onPress={() => set(mapForm, null)}>
          Cancel
        </Button>
      </Grid>
    </Stack>
  )
}

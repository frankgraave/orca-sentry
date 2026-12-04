// Thin panel tests for the Inbox screen (spec §7.3) against a worker stubbed at plugin.request:
// what each state shows, and which request each control sends.
import type { InboxView, IssueRow, OnMergeBanner } from 'orca'
import { assert, mount, test } from 'orca/testing'
import { NO_SHOWN_REPO, stubWorker } from '../test/panel-stub'
import * as panel from './panel'

const row = (id: string, fields: Partial<IssueRow> = {}): IssueRow => ({
  id,
  shortId: `NODE-${id}`,
  title: `Error ${id}`,
  substatus: 'new',
  file: `src/${id}.ts`,
  events: 1,
  lastSeen: '2026-12-03T10:00:00Z',
  ...fields
})

const UPDATED_AT = Date.parse('2026-12-04T09:00:00Z')

function shown(fields: Partial<InboxView> = {}): InboxView {
  return {
    ...NO_SHOWN_REPO,
    shownRepo: { projectId: 'api', name: 'api' },
    shownWorktree: { id: 'api-1', name: 'api-1' },
    connection: { id: 'c1', name: 'OrcaSen', status: 'OK' },
    updatedAt: UPDATED_AT,
    inbox: {
      rows: [row('3', { substatus: 'regressed', events: 4 }), row('2', { substatus: 'escalating' }), row('1')],
      count: '3'
    },
    mine: { rows: [], count: '0' },
    linked: { rows: [], count: '0', note: null },
    ...fields
  }
}

test('the Inbox lists the shown repo’s issues with the reason in colour, under tabs with counts (§7.3)', async () => {
  const { host } = stubWorker({ 'inbox.get': shown() })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: 'Sentry · api' }))
  assert.ok(view.find({ text: /^Updated/ }))
  assert.ok(view.find({ role: 'tab', text: 'Inbox 3' }))
  assert.ok(view.find({ role: 'tab', text: 'Mine 0' }))
  assert.ok(view.find({ role: 'tab', text: 'All' }))

  const regression = view.find({ type: 'ListItem', label: 'Error 3' })
  assert.equal(regression?.props.icon, 'warning')
  assert.match(regression!.text, /Regression · src\/3\.ts · 4 events ·/)
  assert.equal(view.find({ type: 'Text', text: 'Regression' })?.props.tone, 'danger')
  assert.equal(view.find({ type: 'ListItem', label: 'Error 2' })?.props.icon, 'zap')
  assert.equal(view.find({ type: 'Text', text: 'Escalating' })?.props.tone, 'warning')
  assert.equal(view.find({ type: 'ListItem', label: 'Error 1' })?.props.icon, 'bell')
  assert.match(view.find({ type: 'ListItem', label: 'Error 1' })!.text, /New · src\/1\.ts · 1 event ·/)
  assert.equal(view.find({ type: 'Text', text: 'New' })?.props.tone, 'accent')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('the refresh icon polls now; the settings icon opens Settings (§6.2, §7.3)', async () => {
  const { host, sent } = stubWorker({ 'inbox.get': shown(), 'inbox.refresh': shown({ inbox: { rows: [row('5')], count: '1' } }) })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', label: 'Refresh' })
  assert.ok(sent.some(({ name }) => name === 'inbox.refresh'))
  assert.ok(view.find({ role: 'tab', text: 'Inbox 1' }))

  await view.press({ role: 'button', label: 'Settings' })
  assert.ok(view.find({ role: 'tab', text: 'Repos' }))
  await view.unmount()
})

test('"N skipped · bring back" sits under the Inbox and ends the Skips (§7.3)', async () => {
  const { host, sent } = stubWorker({ 'inbox.get': shown({ skipped: 2 }), 'inbox.bringBack': { ok: true } })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: '2 skipped · bring back' })
  assert.ok(sent.some(({ name }) => name === 'inbox.bringBack'))
  await view.unmount()
})

test('an empty Inbox, no access, a Rejected token and Unreachable each say so (§6.5, §7.3)', async () => {
  let view = await mount(panel, { host: stubWorker({ 'inbox.get': shown({ inbox: { rows: [], count: '0' } }) }).host })
  assert.ok(view.find({ type: 'EmptyState', label: 'Inbox zero' }))
  await view.unmount()

  view = await mount(panel, { host: stubWorker({ 'inbox.get': shown({ noAccess: true, inbox: { rows: [], count: '0' } }) }).host })
  assert.ok(view.find({ type: 'EmptyState', label: "No access to this repo's Sentry projects" }))
  await view.unmount()

  view = await mount(panel, {
    host: stubWorker({ 'inbox.get': shown({ connection: { id: 'c1', name: 'OrcaSen', status: 'Rejected' } }) }).host
  })
  assert.ok(view.find({ type: 'EmptyState', label: 'Token rejected – replace token' }))
  await view.press({ role: 'button', text: 'Replace token' })
  assert.ok(view.find({ role: 'tab', text: 'Connections' }))
  assert.equal(view.valueOf({ type: 'Tabs', label: 'Settings' }), 'connections')
  await view.unmount()

  // Unreachable keeps the cached list and says when it was last updated.
  view = await mount(panel, {
    host: stubWorker({ 'inbox.get': shown({ connection: { id: 'c1', name: 'OrcaSen', status: 'Unreachable' } }) }).host
  })
  assert.ok(view.find({ text: /^Sentry unreachable · last updated/ }))
  assert.ok(view.find({ type: 'ListItem', label: 'Error 3' }))
  await view.unmount()
})

test('the All tab loads when opened, with a count from Sentry, and loads more on request (§6.6, #64)', async () => {
  const { host, sent } = stubWorker({
    'inbox.get': shown(),
    'inbox.all': (input: unknown) =>
      (input as { cursor?: string }).cursor
        ? { ok: true, rows: [row('8')], count: '100+', cursor: null }
        : { ok: true, rows: [row('7', { substatus: 'ongoing' })], count: '100+', cursor: '0:100:0' }
  })
  const view = await mount(panel, { host })
  assert.ok(!sent.some(({ name }) => name === 'inbox.all'))

  await view.select({ type: 'Tabs', label: 'Queue' }, 'all')
  assert.deepEqual(sent.filter(({ name }) => name === 'inbox.all').map(({ input }) => input), [{}])
  assert.ok(view.find({ role: 'tab', text: 'All 100+' }))
  assert.ok(view.find({ type: 'ListItem', label: 'Error 7' }))
  assert.equal(view.find({ type: 'ListItem', label: 'Error 7' })?.props.icon, 'bug')

  await view.press({ role: 'button', text: 'Load more' })
  assert.deepEqual(sent.filter(({ name }) => name === 'inbox.all').map(({ input }) => input), [{}, { cursor: '0:100:0' }])
  assert.ok(view.find({ type: 'ListItem', label: 'Error 8' }))
  assert.ok(view.find({ type: 'ListItem', label: 'Error 7' }))
  assert.equal(view.find({ role: 'button', text: 'Load more' }), null)
  await view.unmount()
})

test('a new shown repo or poll from the worker shows again (§6.1)', async () => {
  let answer: InboxView = NO_SHOWN_REPO
  const { host } = stubWorker({ 'inbox.get': () => answer })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Open a worktree in a repo that uses Sentry' }))

  answer = shown()
  await view.post('inbox.changed', {})
  assert.ok(view.find({ text: 'Sentry · api' }))
  await view.unmount()
})

test("the Linked tab lists the shown worktree's Linked issues; one Sentry no longer returns says so (§7.3)", async () => {
  const { host, sent } = stubWorker({
    'inbox.get': shown({
      linked: {
        rows: [
          { ...row('5', { substatus: 'regressed' }), notFound: false },
          { ...row('6'), title: 'NODE-6', notFound: true }
        ],
        count: '2',
        note: null
      }
    }),
    'issue.get': { ok: false, message: 'not stubbed' }
  })
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs', label: 'Queue' }, 'linked')
  assert.ok(view.find({ role: 'tab', text: 'Linked 2' }))
  assert.match(view.find({ type: 'ListItem', label: 'Error 5' })!.text, /Regression/)
  assert.match(view.find({ type: 'ListItem', label: 'NODE-6' })!.text, /Not found in Sentry/)
  await view.press({ type: 'ListItem', label: 'Error 5' })
  assert.deepEqual(sent.filter(({ name }) => name === 'issue.get').map(({ input }) => input), [{ issueId: '5' }])
  await view.unmount()
})

test('with no shown worktree the Linked tab asks to open one; on a remote host it says Resolve on merge is unavailable (§7.3)', async () => {
  let { host } = stubWorker({ 'inbox.get': shown({ shownWorktree: null, linked: null }) })
  let view = await mount(panel, { host })
  await view.select({ type: 'Tabs', label: 'Queue' }, 'linked')
  assert.ok(view.find({ text: 'Open a worktree in api' }))
  await view.unmount()

  ;({ host } = stubWorker({
    'inbox.get': shown({
      linked: { rows: [{ ...row('5'), notFound: false }], count: '1', note: "Resolve on merge isn't available for remote-host worktrees in v1" }
    })
  }))
  view = await mount(panel, { host })
  await view.select({ type: 'Tabs', label: 'Queue' }, 'linked')
  assert.match(view.find({ type: 'ListItem', label: 'Error 5' })!.text, /Resolve on merge isn't available for remote-host worktrees in v1/)
  await view.unmount()
})

type Mounted = Awaited<ReturnType<typeof mount>>
const calloutOf = (view: Mounted, title: string) => view.findAll({ type: 'Callout' }).find((c) => c.props.title === title)

const banner = (worktreeId: string, fields: Partial<OnMergeBanner> = {}): OnMergeBanner => ({
  worktreeId,
  repoId: 'api',
  title: `${worktreeId} in api merged at 1a2b3c4`,
  state: 'done',
  lines: ['Resolved in next release: NODE-1', 'Skipped NODE-2: already resolved'],
  undo: true,
  change: true,
  dismiss: true,
  ...fields
})

test('an On-merge banner sits above the tabs, with Undo, Change and Dismiss (§7.3, §9.5)', async () => {
  const { host, sent } = stubWorker({ 'inbox.get': shown({ banners: [banner('api-1')] }), 'onMerge.undo': { ok: true }, 'onMerge.dismiss': { ok: true } })
  const view = await mount(panel, { host })

  const callout = calloutOf(view, 'api-1 in api merged at 1a2b3c4')
  assert.equal(callout?.props.tone, 'success')
  assert.ok(view.find({ text: 'Resolved in next release: NODE-1' }))
  assert.ok(view.find({ text: 'Skipped NODE-2: already resolved' }))
  await view.press({ role: 'button', text: 'Undo' })
  await view.press({ role: 'button', text: 'Dismiss' })
  assert.deepEqual(
    sent.filter(({ name }) => name.startsWith('onMerge.')),
    [
      { name: 'onMerge.undo', input: { worktreeId: 'api-1' } },
      { name: 'onMerge.dismiss', input: { worktreeId: 'api-1' } }
    ]
  )
  // Change opens Settings → Repos, where the On-merge dropdown is.
  await view.press({ role: 'button', text: 'Change' })
  assert.ok(view.find({ role: 'button', text: 'Back' }))
  await view.unmount()
})

test('a pending banner offers Undo and Change; an Undo pending one no buttons (§9.5)', async () => {
  const { host } = stubWorker({
    'inbox.get': shown({
      banners: [
        banner('api-1', { state: 'pending', lines: ['On merge pending'], dismiss: false }),
        banner('api-2', { state: 'undo pending', lines: ['Undo pending'], undo: false, change: false, dismiss: false })
      ]
    })
  })
  const view = await mount(panel, { host })
  assert.equal(calloutOf(view, 'api-1 in api merged at 1a2b3c4')?.props.tone, 'warning')
  assert.deepEqual(view.findAll({ role: 'button', text: /^(Undo|Change|Dismiss)$/ }).map((b) => b.text), ['Undo', 'Change'])
  assert.ok(view.find({ text: 'Undo pending' }))
  await view.unmount()
})

test('with three or more banners, the newest shows plus "N more on-merge results"; banners show without a shown repo (§7.3)', async () => {
  const { host } = stubWorker({ 'inbox.get': { ...NO_SHOWN_REPO, banners: [banner('a'), banner('b'), banner('c')] } })
  const view = await mount(panel, { host })
  assert.equal(view.findAll({ type: 'Callout' }).length, 1)
  assert.ok(calloutOf(view, 'a in api merged at 1a2b3c4'))
  await view.press({ role: 'button', text: '2 more on-merge results' })
  assert.equal(view.findAll({ type: 'Callout' }).length, 3)
  await view.unmount()
})

test('a refused Undo shows under its On-merge banner (§9.5)', async () => {
  const { host } = stubWorker({ 'inbox.get': shown({ banners: [banner('api-1')] }), 'onMerge.undo': { ok: false, message: 'There is nothing to undo' } })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: 'Undo' })
  assert.equal(view.find({ text: 'There is nothing to undo' })?.props.tone, 'danger')
  await view.unmount()
})

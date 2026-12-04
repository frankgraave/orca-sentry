// Thin panel tests for the Issue screen (spec §7.4) against a worker stubbed at plugin.request:
// arriving from a tab, walking the frozen list, triage with Undo, the tabs and the source states.
import type { InboxView, IssueRow, IssueView } from 'orca'
import { assert, mount, test } from 'orca/testing'
import { NO_SHOWN_REPO, stubWorker } from '../test/panel-stub'
import * as panel from './panel'

const row = (id: string): IssueRow => ({
  id,
  shortId: `NODE-${id}`,
  title: `Error ${id}`,
  substatus: 'new',
  file: `src/${id}.ts`,
  events: 1,
  lastSeen: '2026-12-03T10:00:00Z'
})

const INBOX: InboxView = {
  ...NO_SHOWN_REPO,
  shownRepo: { projectId: 'api', name: 'api' },
  shownWorktree: { id: 'api-1', name: 'api-1' },
  connection: { id: 'c1', name: 'OrcaSen', status: 'OK' },
  updatedAt: Date.parse('2026-12-04T09:00:00Z'),
  inbox: { rows: [row('1'), row('2'), row('3')], count: '3' },
  mine: { rows: [], count: '0' },
  linked: { rows: [], count: '0', note: null }
}

function issueView(id: string, fields: Partial<IssueView> = {}): IssueView {
  return {
    id,
    shortId: `NODE-${id}`,
    title: `Error ${id}`,
    status: 'unresolved',
    substatus: 'regressed',
    priority: 'high',
    permalink: `https://orcasen.sentry.io/issues/${id}/`,
    location: { file: 'src/checkout/pay.ts', line: 88 },
    events: 4,
    users: 2,
    lastSeen: '2026-12-03T22:12:34Z',
    release: 'verify@0.1.1',
    regression: { cameBackIn: 'verify@0.1.2', resolvedIn: 'verify@0.1.1' },
    frames: [
      { file: 'src/checkout/pay.ts', line: 88, function: 'charge', inApp: true },
      { file: 'src/server.ts', line: 120, function: 'handle', inApp: true },
      { file: 'node:internal/process/task_queues', line: 95, function: 'processTicksAndRejections', inApp: false }
    ],
    steps: [
      { time: '2026-12-03T22:12:29.508Z', type: 'http', what: 'GET /api/charge' },
      { time: '2026-12-03T22:12:34.508Z', type: 'error', what: 'Error: Payment provider timeout' }
    ],
    info: [
      { title: 'History', items: [{ label: 'First seen', value: '2026-12-03 22:12 UTC' }] },
      { title: 'Where', items: [{ label: 'Culprit', value: 'charge(src/checkout/pay.ts)' }] },
      { title: 'Tags', items: [{ label: 'release', value: 'verify@0.1.1' }] },
      { title: 'Ownership', items: [{ label: 'Assigned to', value: 'Unassigned' }] }
    ],
    activity: [{ id: '5', kind: 'first seen', text: 'First seen', at: '2026-12-03T22:12:34Z', by: null }],
    source: { kind: 'worktree', worktree: { id: 'api-1', name: 'api-1' } },
    link: { worktree: { id: 'api-1', name: 'api-1' }, linked: false },
    linkedHere: false,
    openWorktree: null,
    canFix: true,
    ...fields
  }
}

const SOURCE = {
  ok: true,
  lines: [87, 88, 89].map((number) => ({ number, text: `line ${number}` }))
}

/** A panel with the Inbox above, opened on the Issue screen of the Inbox's first row. */
async function openFirst(answers: Record<string, unknown> = {}) {
  const stub = stubWorker({
    'inbox.get': INBOX,
    'issue.get': (input: unknown) => ({ ok: true, issue: issueView((input as { issueId: string }).issueId) }),
    'issue.source': SOURCE,
    ...answers
  })
  const view = await mount(panel, { host: stub.host })
  await view.press({ type: 'ListItem', label: 'Error 1' })
  return { view, ...stub }
}

const requestsOf = (sent: { name: string; input: unknown }[], name: string) =>
  sent.filter((s) => s.name === name).map((s) => s.input)

test('a row opens the Issue screen: x of y, pills, title, the file button alone, stat tiles and the Regression Callout (§7.4)', async () => {
  const { view, sent } = await openFirst()
  assert.deepEqual(requestsOf(sent, 'issue.get'), [{ issueId: '1' }])

  assert.ok(view.find({ text: '1 of 3' }))
  assert.equal(view.find({ type: 'Badge', text: 'Regression' })?.props.tone, 'danger')
  assert.equal(view.find({ type: 'Badge', text: 'high priority' })?.props.tone, 'warning')
  assert.ok(view.find({ type: 'Badge', text: 'NODE-1' }))
  assert.equal(view.find({ role: 'heading', text: 'Error 1' })?.props.level, 1)
  assert.equal(view.find({ role: 'button', text: 'src/checkout/pay.ts:88' })?.props.icon, 'file')
  // No muted "in" beside the file button: a long path squeezed it to "i/n".
  assert.equal(view.find({ type: 'Text', text: 'in' }), null)
  for (const [label, value] of [['Events', '4'], ['Users', '2'], ['Release', 'verify@0.1.1']]) {
    assert.ok(view.find({ text: label }), label)
    assert.ok(view.find({ text: value }), value)
  }
  assert.ok(view.find({ type: 'Callout', label: 'Came back in verify@0.1.2, after it was resolved in verify@0.1.1.' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('the arrows walk the frozen list; Back returns to the Inbox (§7.4 item 1)', async () => {
  const { view, sent } = await openFirst()
  assert.equal(view.find({ role: 'button', label: 'Previous Sentry issue' })?.disabled, true)
  await view.press({ role: 'button', label: 'Next Sentry issue' })
  assert.ok(view.find({ text: '2 of 3' }))
  assert.deepEqual(requestsOf(sent, 'issue.get'), [{ issueId: '1' }, { issueId: '2' }])

  await view.press({ role: 'button', text: '‹ Inbox' })
  assert.ok(view.find({ role: 'tab', text: 'Inbox 3' }))
  await view.unmount()
})

test('Resolve shows the feedback Callout and opens the next issue; the arrows skip acted-on ones (§7.4 item 6)', async () => {
  const { view, sent } = await openFirst({ 'issue.act': { ok: true, feedback: { id: 'f1', message: 'Resolved NODE-1' } } })
  await view.press({ role: 'button', text: 'Resolve' })
  assert.deepEqual(requestsOf(sent, 'issue.act'), [{ issueId: '1', action: 'resolve' }])
  assert.ok(view.find({ type: 'Callout', label: 'Resolved NODE-1' }))
  assert.ok(view.find({ text: '2 of 3' }))
  // x / y doesn't jump, but the arrow skips NODE-1.
  assert.equal(view.find({ role: 'button', label: 'Previous Sentry issue' })?.disabled, true)
  await view.unmount()
})

test('Undo sends issue.undo; a failed Undo offers Retry and Dismiss (§7.4 item 6)', async () => {
  let undos = 0
  const { view, sent } = await openFirst({
    'issue.act': { ok: true, feedback: { id: 'f1', message: 'Archived NODE-1' } },
    'issue.undo': () => (++undos === 1 ? { ok: false, message: "Couldn't undo: Sentry answered 502" } : { ok: true })
  })
  await view.press({ role: 'button', text: 'Archive' })
  await view.press({ role: 'button', text: 'Undo' })
  assert.deepEqual(requestsOf(sent, 'issue.undo'), [{ feedbackId: 'f1' }])
  assert.equal(view.find({ type: 'Callout', label: "Couldn't undo: Sentry answered 502" })?.props.tone, 'danger')
  assert.ok(view.find({ role: 'button', text: 'Dismiss' }))

  await view.press({ role: 'button', text: 'Retry' })
  assert.equal(undos, 2)
  assert.equal(view.find({ type: 'Callout', label: /undo|Archived/ }), null)
  await view.unmount()
})

test('a refused action shows its message in the Callout, with no Undo (§6.5)', async () => {
  const { view } = await openFirst({ 'issue.act': { ok: false, message: 'Sentry refused this: no access to this project' } })
  await view.press({ role: 'button', text: 'Take' })
  assert.ok(view.find({ type: 'Callout', label: 'Sentry refused this: no access to this project' }))
  assert.equal(view.find({ role: 'button', text: 'Undo' }), null)
  assert.ok(view.find({ text: '1 of 3' }))
  await view.unmount()
})

test('Trace lists frames crash first, framework frames behind "Show framework", and the source with ▶ (§7.4 Trace)', async () => {
  const { view, sent } = await openFirst({ 'issue.openFile': { ok: true } })
  assert.ok(view.find({ type: 'ListItem', label: 'charge()' }))
  assert.equal(view.find({ type: 'ListItem', label: 'processTicksAndRejections()' }), null)
  await view.toggle({ label: 'Show framework' })
  assert.ok(view.find({ type: 'ListItem', label: 'processTicksAndRejections()' }))

  assert.deepEqual(requestsOf(sent, 'issue.source'), [{ issueId: '1', file: 'src/checkout/pay.ts', line: 88 }])
  const code = String(view.find({ type: 'CodeView' })?.props.code)
  assert.match(code, /88 ▶ line 88/)
  assert.match(code, /87 {3}line 87/)

  await view.press({ type: 'ListItem', label: 'handle()' })
  assert.deepEqual(requestsOf(sent, 'issue.openFile'), [{ issueId: '1', file: 'src/server.ts' }])
  assert.deepEqual(requestsOf(sent, 'issue.source').at(-1), { issueId: '1', file: 'src/server.ts', line: 120 })
  await view.unmount()
})

test('with no shown worktree or a remote one, the source view and file button say why (§7.4)', async () => {
  let { view } = await openFirst({ 'issue.get': { ok: true, issue: issueView('1', { source: { kind: 'no worktree', repo: 'api' } }) } })
  assert.ok(view.find({ text: 'Open a worktree in api to see the source' }))
  assert.equal(view.find({ role: 'button', text: 'src/checkout/pay.ts:88' })?.disabled, true)
  await view.unmount()

  ;({ view } = await openFirst({
    'issue.get': { ok: true, issue: issueView('1', { source: { kind: 'remote host', worktree: { id: 'x', name: 'x' } } }) }
  }))
  assert.ok(view.find({ text: "Source isn't available for remote-host worktrees in v1" }))
  assert.equal(view.find({ role: 'button', text: 'src/checkout/pay.ts:88' })?.disabled, true)
  await view.unmount()
})

test('a long path is shortened in the middle on the file button; its tooltip has the whole path', async () => {
  const file = 'packages/checkout/src/providers/payments/stripe-connect-adapter.ts'
  const { view } = await openFirst({ 'issue.get': { ok: true, issue: issueView('1', { location: { file, line: 1288 } }) } })
  const button = view.find({ role: 'button', text: 'packages/…/payments/stripe-connect-adapter.ts:1288' })
  assert.equal(button?.props.tooltip, `Open ${file}`)
  await view.unmount()
})

test("a file that isn't in the worktree disables the file button; a frame's refusal stays in the source view (§7.4)", async () => {
  const missing = { ok: false, message: "src/checkout/pay.ts isn't in this worktree" }
  const { view } = await openFirst({ 'issue.source': missing, 'issue.openFile': missing })
  assert.ok(view.find({ text: "src/checkout/pay.ts isn't in this worktree" }))
  assert.equal(view.find({ role: 'button', text: 'src/checkout/pay.ts:88' })?.disabled, true)

  await view.press({ type: 'ListItem', label: 'charge()' })
  assert.equal(view.find({ type: 'Callout', label: "src/checkout/pay.ts isn't in this worktree" }), null)
  await view.unmount()
})

test('Steps, Info and Activity; a comment is posted and its text kept until it goes through (§7.4)', async () => {
  let posts = 0
  const { view, sent } = await openFirst({
    'issue.comment': () =>
      ++posts === 1 ? { ok: false, message: "Couldn't post the comment: Sentry answered 502" } : { ok: true, feedback: { id: 'f2', message: 'Comment posted' } }
  })
  await view.select({ type: 'Tabs', label: 'Details' }, 'steps')
  assert.deepEqual(view.rowsOf({ type: 'Table', label: 'Steps' }), ['0', '1'])
  await view.select({ type: 'Tabs', label: 'Details' }, 'info')
  for (const title of ['History', 'Where', 'Tags', 'Ownership']) assert.ok(view.find({ type: 'Table', label: title }), title)

  await view.select({ type: 'Tabs', label: 'Details' }, 'activity')
  assert.ok(view.find({ type: 'ListItem', label: 'First seen' }))
  await view.type({ label: 'Comment' }, 'Looking into it')
  await view.press({ role: 'button', text: 'Comment' })
  assert.equal(view.valueOf({ label: 'Comment' }), 'Looking into it')
  await view.press({ role: 'button', text: 'Comment' })
  assert.deepEqual(requestsOf(sent, 'issue.comment').at(-1), { issueId: '1', text: 'Looking into it' })
  assert.equal(view.valueOf({ label: 'Comment' }), '')
  assert.ok(view.find({ type: 'Callout', label: 'Comment posted' }))
  await view.unmount()
})

test("the status bar's click target opens the Issue screen with no list; an action returns to the Inbox (§7.4 item 1)", async () => {
  const { host, sent } = stubWorker({
    'inbox.get': INBOX,
    'panel.takeTarget': { target: { screen: 'issue', issueId: '7' } },
    'issue.get': { ok: true, issue: issueView('7') },
    'issue.source': SOURCE,
    'issue.act': { ok: true, feedback: { id: 'f1', message: 'Resolved NODE-7' } }
  })
  const view = await mount(panel, { host })
  assert.deepEqual(requestsOf(sent, 'issue.get'), [{ issueId: '7' }])
  assert.ok(view.find({ role: 'heading', text: 'Error 7' }))
  assert.equal(view.find({ text: /of/ }), null)
  assert.equal(view.find({ role: 'button', label: 'Next Sentry issue' }), null)

  await view.press({ role: 'button', text: 'Resolve' })
  assert.ok(view.find({ role: 'tab', text: 'Inbox 3' }))
  assert.ok(view.find({ type: 'Callout', label: 'Resolved NODE-7' }))
  await view.unmount()
})

test('Link to the shown worktree sends issue.link; once linked, the pill, Open <worktree> and Unlink with Undo show (§7.4)', async () => {
  let linked = false
  const linkedView = () =>
    linked
      ? { link: { worktree: { id: 'api-1', name: 'api-1' }, linked: true }, linkedHere: true, openWorktree: { id: 'api-1', name: 'api-1' } }
      : {}
  const { view, sent } = await openFirst({
    'issue.get': (input: unknown) => ({ ok: true, issue: issueView((input as { issueId: string }).issueId, linkedView()) }),
    'issue.link': () => {
      linked = true
      return { ok: true }
    },
    'issue.unlink': () => {
      linked = false
      return { ok: true, feedback: { id: 'f9', message: 'Unlinked from api-1' } }
    },
    'issue.openWorktree': { ok: true }
  })
  assert.equal(view.find({ type: 'Badge', text: 'Linked here' }), null)
  assert.equal(view.find({ role: 'button', text: 'Open api-1' }), null)
  await view.select({ type: 'Tabs', label: 'Details' }, 'info')
  await view.press({ role: 'button', text: 'Link to api-1' })
  assert.deepEqual(requestsOf(sent, 'issue.link'), [{ issueId: '1' }])

  assert.equal(view.find({ type: 'Badge', text: 'Linked here' })?.props.tone, 'success')
  await view.press({ role: 'button', text: 'Open api-1' })
  assert.deepEqual(requestsOf(sent, 'issue.openWorktree'), [{ worktreeId: 'api-1' }])

  await view.press({ role: 'button', text: 'Unlink from api-1' })
  assert.ok(view.find({ type: 'Callout', label: 'Unlinked from api-1' }))
  assert.ok(view.find({ role: 'button', text: 'Undo' }))
  assert.ok(view.find({ role: 'button', text: 'Link to api-1' }))
  await view.unmount()
})

test('on a target repo other than the shown repo, Link is hidden and the solid button opens the linked worktree (§7.4)', async () => {
  const { view } = await openFirst({
    'issue.get': {
      ok: true,
      issue: issueView('1', { link: null, linkedHere: true, openWorktree: { id: 'web-1', name: 'web-1' } })
    }
  })
  await view.select({ type: 'Tabs', label: 'Details' }, 'info')
  assert.equal(view.find({ role: 'button', text: /^Link to/ }), null)
  assert.ok(view.find({ role: 'button', text: 'Open web-1' }))
  assert.ok(view.find({ type: 'Badge', text: 'Linked here' }))
  await view.unmount()
})

test('Fix in worktree opens prefilled: the slug name, the default agent and the rendered template; Create sends them and returns to the Sentry issue (§7.5)', async () => {
  let gets = 0
  const { view, sent } = await openFirst({
    'issue.get': (input: unknown) => (++gets, { ok: true, issue: issueView((input as { issueId: string }).issueId) }),
    'fix.settings': { template: 'Fix {{shortId}} ({{reason}})\nRelease {{release}}\n{{foo}}', templateChanged: true, agent: 'codex', agentChanged: true },
    'issue.fix': { ok: true, worktree: { id: 'api-9', name: 'api-9' } }
  })
  await view.press({ role: 'button', text: 'Fix in worktree' })
  assert.equal(view.valueOf({ label: 'Worktree name' }), 'sentry/node-1-error-1')
  assert.equal(view.valueOf({ label: 'Agent' }), 'codex')
  assert.equal(view.valueOf({ label: 'Prompt' }), 'Fix NODE-1 (Regression)\nRelease verify@0.1.1\n{{foo}}')

  await view.type({ label: 'Prompt' }, 'Just this once', { replace: true })
  await view.press({ role: 'button', text: 'Create worktree' })
  assert.deepEqual(requestsOf(sent, 'issue.fix'), [{ issueId: '1', name: 'sentry/node-1-error-1', agent: 'codex', prompt: 'Just this once' }])
  // Back on the Issue screen, fetched again.
  assert.ok(view.find({ role: 'button', text: 'Fix in worktree' }))
  assert.equal(gets, 2)
  await view.unmount()
})

test("with no agent the prompt is hidden; Orca's error shows in the Callout and the screen stays (§7.5)", async () => {
  const { view, sent } = await openFirst({ 'issue.fix': { ok: false, message: "Couldn't create the worktree: Orca could not complete this action" } })
  await view.press({ role: 'button', text: 'Fix in worktree' })
  await view.select({ label: 'Agent' }, 'none')
  assert.equal(view.find({ label: 'Prompt' }), null)
  await view.press({ role: 'button', text: 'Create worktree' })
  assert.equal((requestsOf(sent, 'issue.fix')[0] as { agent: string }).agent, 'none')
  assert.ok(view.find({ type: 'Callout', label: "Couldn't create the worktree: Orca could not complete this action" }))
  assert.ok(view.find({ role: 'button', text: 'Create worktree' }))
  await view.unmount()
})

test('a repo on a remote host offers no Fix in worktree (§7.5)', async () => {
  const { view } = await openFirst({ 'issue.get': { ok: true, issue: issueView('1', { canFix: false }) } })
  assert.equal(view.find({ role: 'button', text: 'Fix in worktree' }), null)
  await view.unmount()
})

// `orca plugin check` renders the panel once per scenario, with the real worker on a fresh host
// (spec §12.3). Smoke tests and visual review, not logic tests.
import type { InboxView, IssueRow, IssueView } from 'orca'
import { defineCheck } from 'orca/testing'
import { promptValues } from './fix-screen'
import { LISTING_SCENARIOS } from './listing-scenarios'
import { DEFAULT_TEMPLATE, renderPrompt, worktreeName } from './prompt'

const HOUR = 60 * 60_000
const row = (id: string, title: string, substatus: string, file: string, events: number, hoursAgo: number): IssueRow => ({
  id,
  shortId: `NODE-${id}`,
  title,
  substatus,
  file,
  events,
  lastSeen: new Date(Date.now() - hoursAgo * HOUR).toISOString()
})

/** The shown repo `api` with a filled Inbox. */
const SHOWN: InboxView = {
  shownRepo: { projectId: 'api', name: 'api' },
  shownWorktree: { id: 'api-1', name: 'api-1' },
  connection: { id: 'c1', name: 'OrcaSen', status: 'OK' },
  updatedAt: Date.now() - 2 * 60_000,
  inbox: {
    rows: [
      row('3', "TypeError: Cannot read properties of undefined (reading 'id')", 'regressed', 'src/orders.ts', 4, 1),
      row('2', 'Error: payment provider timed out', 'escalating', 'src/pay.ts', 120, 3),
      row('1', 'RangeError: Invalid time value', 'new', 'src/dates.ts', 8, 26)
    ],
    count: '3'
  },
  mine: { rows: [row('9', 'Error: session expired', 'ongoing', 'src/auth.ts', 2, 50)], count: '1' },
  linked: { rows: [], count: '0', note: null },
  skipped: 1,
  noAccess: false,
  banners: []
}

/** The recorded regressed Sentry issue NODE-3, as the Issue screen shows it. */
const NODE_3: IssueView = {
  id: '165637815',
  shortId: 'NODE-3',
  title: 'Error: Payment provider timeout',
  status: 'unresolved',
  substatus: 'regressed',
  priority: 'high',
  permalink: 'https://orcasen.sentry.io/issues/165637815/',
  location: { file: 'src/checkout/pay.ts', line: 88 },
  events: 4,
  users: 2,
  lastSeen: new Date(Date.now() - 3 * HOUR).toISOString(),
  release: 'verify@0.1.1',
  regression: { cameBackIn: 'verify@0.1.2', resolvedIn: 'verify@0.1.1' },
  frames: [
    { file: 'src/checkout/pay.ts', line: 88, function: 'charge', inApp: true },
    { file: 'src/server.ts', line: 120, function: 'handle', inApp: true },
    { file: 'node:internal/process/task_queues', line: 95, function: 'processTicksAndRejections', inApp: false }
  ],
  steps: [
    { time: new Date(Date.now() - 3 * HOUR - 5000).toISOString(), type: 'http', what: 'GET /api/charge' },
    { time: new Date(Date.now() - 3 * HOUR).toISOString(), type: 'error', what: 'Error: Payment provider timeout' }
  ],
  info: [
    {
      title: 'History',
      items: [
        { label: 'First seen', value: '2026-12-03 22:12 UTC' },
        { label: 'First release', value: 'verify@0.1.1' },
        { label: 'Events', value: '4' }
      ]
    },
    { title: 'Where', items: [{ label: 'Culprit', value: 'charge(src/checkout/pay.ts)' }] },
    { title: 'Tags', items: [{ label: 'environment', value: 'verify' }, { label: 'release', value: 'verify@0.1.1' }] },
    { title: 'Ownership', items: [{ label: 'Assigned to', value: 'Unassigned' }] }
  ],
  activity: [
    { id: '3', kind: 'comment', text: 'Looking into the timeout', at: new Date(Date.now() - HOUR).toISOString(), by: 'Test User' },
    { id: '2', kind: 'resolved', text: 'Resolved in verify@0.1.1', at: new Date(Date.now() - 20 * HOUR).toISOString(), by: 'Test User' },
    { id: '1', kind: 'first seen', text: 'First seen', at: new Date(Date.now() - 26 * HOUR).toISOString(), by: null }
  ],
  source: { kind: 'worktree', worktree: { id: 'api-1', name: 'api-1' } },
  link: { worktree: { id: 'api-1', name: 'api-1' }, linked: false },
  linkedHere: false,
  openWorktree: null,
  canFix: true
}
const PAY_TS = [
  "import { provider } from './provider'",
  '',
  'export async function charge(order: Order) {',
  '  const reply = await provider.charge(order.total, { timeoutMs: 5000 })',
  "  if (reply.timedOut) throw new Error('Payment provider timeout')",
  '  return reply.receipt',
  '}'
]

export default defineCheck({
  'inbox-no-shown-repo': {},
  // The status bar's click target opens NODE-3 with no list (§7.4 item 1).
  'issue-screen': {
    requests: {
      'inbox.get': SHOWN,
      'panel.takeTarget': { target: { screen: 'issue', issueId: NODE_3.id } },
      'issue.get': { ok: true, issue: NODE_3 },
      'issue.source': { ok: true, lines: PAY_TS.map((text, at) => ({ number: 84 + at, text })) }
    }
  },
  // A long file path: the file button keeps the row to itself.
  'issue-screen-long-path': {
    requests: {
      'inbox.get': SHOWN,
      'panel.takeTarget': { target: { screen: 'issue', issueId: NODE_3.id } },
      'issue.get': {
        ok: true,
        issue: { ...NODE_3, location: { file: 'packages/checkout/src/providers/payments/stripe-connect-adapter.ts', line: 1288 } }
      },
      'issue.source': { ok: true, lines: PAY_TS.map((text, at) => ({ number: 84 + at, text })) }
    }
  },
  // No worktree of the repo is open: the source view and file button ask for one (§7.4).
  'issue-screen-no-worktree': {
    requests: {
      'inbox.get': { ...SHOWN, shownWorktree: null },
      'panel.takeTarget': { target: { screen: 'issue', issueId: NODE_3.id } },
      'issue.get': { ok: true, issue: { ...NODE_3, source: { kind: 'no worktree', repo: 'api' }, link: null } }
    }
  },
  // NODE-3 linked to the shown worktree: the "Linked here" pill and Open api-1 (§7.4).
  'issue-screen-linked': {
    requests: {
      'inbox.get': SHOWN,
      'panel.takeTarget': { target: { screen: 'issue', issueId: NODE_3.id } },
      'issue.get': {
        ok: true,
        issue: {
          ...NODE_3,
          link: { worktree: { id: 'api-1', name: 'api-1' }, linked: true },
          linkedHere: true,
          openWorktree: { id: 'api-1', name: 'api-1' }
        }
      },
      'issue.source': { ok: true, lines: PAY_TS.map((text, at) => ({ number: 84 + at, text })) }
    }
  },
  // Fix in worktree on NODE-3, prefilled from the built-in template, after Orca refused a Create (§7.5).
  'fix-screen': {
    requests: { 'inbox.get': SHOWN },
    persisted: {
      workspace: {
        fixDraft: {
          issue: NODE_3,
          name: worktreeName(NODE_3.shortId, NODE_3.title),
          agent: 'claude',
          prompt: renderPrompt(DEFAULT_TEMPLATE, promptValues(NODE_3)),
          error: "Couldn't create the worktree: a worktree named sentry/node-3-error-payment-provider-timeout already exists"
        }
      }
    }
  },
  // Detect again found one match that would unlink a Linked issue: it waits for the confirmation (§5.1, §5.3).
  'settings-repos-unlink-confirmation': {
    requests: {
      'panel.takeTarget': { target: { screen: 'settings', tab: 'repos' } },
      'connections.list': { connections: [{ id: 'c1', name: 'OrcaSen', org: 'orcasen', status: 'OK' }] },
      'repos.list': {
        repos: [
          {
            projectId: 'api',
            name: 'api',
            remoteHost: false,
            status: 'Mapped (manual)',
            connection: { id: 'c1', name: 'OrcaSen' },
            projects: [
              { id: '1', slug: 'node' },
              { id: '2', slug: 'node-m4' }
            ],
            detected: {
              kind: 'confirm',
              candidate: { connection: { id: 'c1', name: 'OrcaSen' }, projects: [{ id: '1', slug: 'node' }] },
              message: '1 Linked issue in project node-m4 will be unlinked'
            },
            lines: []
          }
        ]
      }
    }
  },
  'inbox-filled': { requests: { 'inbox.get': SHOWN } },
  // A merge resolved two Linked issues, skipped one and fell back for another (§9.5).
  'on-merge-banner': {
    requests: {
      'inbox.get': {
        ...SHOWN,
        banners: [
          {
            worktreeId: 'api-1',
            repoId: 'api',
            title: 'api-1 in api merged at 1a2b3c4',
            state: 'done',
            lines: [
              'Resolved in next release: NODE-3, NODE-2',
              'No release yet, resolved directly: NODE-1',
              'Skipped NODE-9: already resolved'
            ],
            undo: true,
            change: true,
            dismiss: true
          }
        ]
      }
    }
  },
  'inbox-empty': { requests: { 'inbox.get': { ...SHOWN, inbox: { rows: [], count: '0' }, skipped: 0 } } },
  // Unreachable keeps the cached list and says when it was last updated (§7.3).
  'inbox-unreachable': {
    requests: { 'inbox.get': { ...SHOWN, connection: { id: 'c1', name: 'OrcaSen', status: 'Unreachable' }, updatedAt: Date.now() - 12 * 60_000 } }
  },
  // A stored Rejected Connection; the stubbed click target opens the panel on Settings → Connections.
  'settings-rejected-connection': {
    storage: {
      connections: [
        {
          id: 'c1',
          name: 'OrcaSen',
          apiBaseUrl: 'https://de.sentry.io',
          orgSlug: 'orcasen',
          orgId: '4512539974631424',
          userId: '5244445',
          status: 'Rejected'
        }
      ]
    },
    secrets: { 'connection:c1:token': 'sntryu_check' },
    requests: { 'panel.takeTarget': { target: { screen: 'settings', tab: 'connections' } } }
  },
  // Demo data for the directory's screenshots (#82).
  ...LISTING_SCENARIOS
})

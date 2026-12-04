// The `listing-*` scenarios of panel.check.ts: made-up demo data for the orca.dev directory's
// screenshots (#82), drawn by `npm run shots`. No real Sentry data, org or person.
import type { InboxView, IssueRow, IssueView, RepoRow } from 'orca'
import type { defineCheck } from 'orca/testing'
import { promptValues } from './fix-screen'
import { DEFAULT_TEMPLATE, renderPrompt, worktreeName } from './prompt'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const row = (id: string, title: string, substatus: string, file: string, events: number, lastSeen: number): IssueRow => ({
  id,
  shortId: `SHOP-${id}`,
  title,
  substatus,
  file,
  events,
  lastSeen: ago(lastSeen)
})

const CONNECTION = { id: 'acme', name: 'Acme', status: 'OK' as const }
const WORKTREE = { id: 'shop-1', name: 'checkout-retry' }

const INBOX: InboxView = {
  shownRepo: { projectId: 'shop', name: 'shop' },
  shownWorktree: WORKTREE,
  connection: CONNECTION,
  updatedAt: Date.now() - MINUTE,
  inbox: {
    rows: [
      row('4K2', 'Error: Payment provider timed out after 5000 ms', 'regressed', 'src/checkout/pay.ts', 214, 4 * MINUTE),
      row('4J9', "TypeError: Cannot read properties of undefined (reading 'sku')", 'escalating', 'src/cart/line-item.ts', 1873, 12 * MINUTE),
      row('4JF', 'RangeError: Invalid time value', 'new', 'src/orders/delivery-date.ts', 37, 2 * HOUR),
      row('4H1', 'Error: Coupon SPRING25 is not valid for this cart', 'new', 'src/cart/coupons.ts', 9, 5 * HOUR),
      row('4GZ', 'Error: Stock reservation expired before payment', 'regressed', 'src/inventory/reserve.ts', 58, 9 * HOUR)
    ],
    count: '5'
  },
  mine: { rows: [row('4C3', 'Error: Session expired during checkout', 'ongoing', 'src/auth/session.ts', 26, 3 * HOUR)], count: '1' },
  linked: { rows: [], count: '1', note: null },
  skipped: 0,
  noAccess: false,
  banners: []
}

/** After the merge of checkout-retry, which had SHOP-4K2, SHOP-4GZ and SHOP-3Y8 linked: the two it
 *  resolved have left the Inbox, and its links stay while the worktree exists (§9.8). */
const AFTER_MERGE: InboxView = {
  ...INBOX,
  inbox: { rows: INBOX.inbox!.rows.filter((issue) => issue.shortId !== 'SHOP-4K2' && issue.shortId !== 'SHOP-4GZ'), count: '3' },
  linked: { rows: [], count: '3', note: null },
  banners: [
    {
      worktreeId: WORKTREE.id,
      repoId: 'shop',
      title: 'checkout-retry in shop merged at 9f3c2e1',
      state: 'done',
      lines: ['Resolved in next release: SHOP-4K2, SHOP-4GZ', 'Skipped SHOP-3Y8: already resolved'],
      undo: true,
      change: true,
      dismiss: true
    }
  ]
}

const ISSUE: IssueView = {
  id: '6114201',
  shortId: 'SHOP-4K2',
  title: 'Error: Payment provider timed out after 5000 ms',
  status: 'unresolved',
  substatus: 'regressed',
  priority: 'high',
  permalink: 'https://acme.sentry.io/issues/6114201/',
  location: { file: 'src/checkout/pay.ts', line: 41 },
  events: 214,
  users: 96,
  lastSeen: ago(4 * MINUTE),
  release: 'shop@2.4.1',
  regression: { cameBackIn: 'shop@2.4.1', resolvedIn: 'shop@2.3.0' },
  frames: [
    { file: 'src/checkout/pay.ts', line: 41, function: 'charge', inApp: true },
    { file: 'src/checkout/submit.ts', line: 18, function: 'submitOrder', inApp: true },
    { file: 'src/server/routes.ts', line: 73, function: 'handle', inApp: true },
    { file: 'node:internal/process/task_queues', line: 95, function: 'processTicksAndRejections', inApp: false }
  ],
  steps: [
    { time: ago(4 * MINUTE + 9000), type: 'navigation', what: '/cart → /checkout' },
    { time: ago(4 * MINUTE + 6000), type: 'http', what: 'POST /api/checkout 202' },
    { time: ago(4 * MINUTE), type: 'error', what: 'Error: Payment provider timed out after 5000 ms' }
  ],
  info: [
    {
      title: 'History',
      items: [
        { label: 'First seen', value: '2026-11-18 09:41 UTC' },
        { label: 'First release', value: 'shop@2.2.0' },
        { label: 'Events', value: '214' }
      ]
    },
    { title: 'Where', items: [{ label: 'Culprit', value: 'charge(src/checkout/pay.ts)' }] },
    { title: 'Tags', items: [{ label: 'environment', value: 'production' }, { label: 'release', value: 'shop@2.4.1' }] },
    { title: 'Ownership', items: [{ label: 'Assigned to', value: 'Unassigned' }] }
  ],
  activity: [
    { id: '3', kind: 'regressed', text: 'Regressed in shop@2.4.1', at: ago(2 * HOUR), by: null },
    { id: '2', kind: 'resolved', text: 'Resolved in shop@2.3.0', at: ago(9 * 24 * HOUR), by: 'Sam Rivera' },
    { id: '1', kind: 'first seen', text: 'First seen', at: ago(16 * 24 * HOUR), by: null }
  ],
  source: { kind: 'worktree', worktree: WORKTREE },
  link: { worktree: WORKTREE, linked: false },
  linkedHere: false,
  openWorktree: null,
  canFix: true
}
const PAY_TS = [
  'export async function charge(order: Order): Promise<Receipt> {',
  '  const reply = await provider.charge(order.total, {',
  '    idempotencyKey: order.id,',
  '    timeoutMs: 5000',
  '  })',
  "  if (reply.timedOut) throw new Error('Payment provider timed out after 5000 ms')",
  '  return reply.receipt',
  '}'
]

const REPOS: RepoRow[] = [
  {
    projectId: 'shop',
    name: 'shop',
    remoteHost: false,
    status: 'Mapped (auto)',
    connection: { id: 'acme', name: 'Acme' },
    projects: [
      { id: '11', slug: 'shop-api' },
      { id: '12', slug: 'shop-web' }
    ],
    lines: [],
    onMerge: 'next-release'
  },
  {
    projectId: 'billing',
    name: 'billing',
    remoteHost: false,
    status: 'Mapped (manual)',
    connection: { id: 'acme', name: 'Acme' },
    projects: [{ id: '21', slug: 'billing-worker' }],
    lines: [],
    onMerge: 'resolve'
  },
  { projectId: 'docs', name: 'docs', remoteHost: false, status: 'Not using Sentry', lines: [] }
]

/** Keyed by scenario name, as `defineCheck` takes them. */
export const LISTING_SCENARIOS: Parameters<typeof defineCheck>[0] = {
  'listing-inbox': { requests: { 'inbox.get': INBOX } },
  'listing-issue': {
    requests: {
      'inbox.get': INBOX,
      'panel.takeTarget': { target: { screen: 'issue', issueId: ISSUE.id } },
      'issue.get': { ok: true, issue: ISSUE },
      'issue.source': { ok: true, lines: PAY_TS.map((text, at) => ({ number: 36 + at, text })) }
    }
  },
  'listing-fix': {
    requests: { 'inbox.get': INBOX },
    persisted: {
      workspace: {
        fixDraft: {
          issue: ISSUE,
          name: worktreeName(ISSUE.shortId, ISSUE.title),
          agent: 'claude',
          prompt: renderPrompt(DEFAULT_TEMPLATE, promptValues(ISSUE))
        }
      }
    }
  },
  'listing-on-merge': { requests: { 'inbox.get': AFTER_MERGE } },
  'listing-repos': {
    requests: {
      'panel.takeTarget': { target: { screen: 'settings', tab: 'repos' } },
      'connections.list': { connections: [{ id: 'acme', name: 'Acme', org: 'acme', status: 'OK' }] },
      'repos.list': { repos: REPOS }
    }
  }
}

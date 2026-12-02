// PROTOTYPE, throw away. Mock data for the Sentry panel prototype (Panel and triage UX, issue #6).
// Nothing here talks to Sentry; every mutation only changes in-memory state.

export type ConnectionStatus = 'ok' | 'rejected' | 'unreachable'
export type Connection = { id: string; name: string; host: string; org: string; status: ConnectionStatus; lastSync: number }

export type MappingStatus = 'auto' | 'manual' | 'suggested' | 'none' | 'not-using'
export type Repo = { id: string; name: string; status: MappingStatus; connectionId?: string; projects: string[]; suggestion?: string }

export type IssueStatus = 'unresolved' | 'regressed' | 'resolved' | 'resolved-next' | 'ignored'
export type Frame = { fn: string; file: string; line: number; inApp: boolean; context?: string }
export type Issue = {
  id: string
  shortId: string
  title: string
  culprit: string
  project: string
  repoId: string
  level: 'error' | 'fatal' | 'warning'
  status: IssueStatus
  events: number
  users: number
  firstSeen: number
  lastSeen: number
  firstRelease: string
  lastRelease: string
  assignee: string | null
  isNew: boolean
  trend: string
  tags: { key: string; value: string }[]
  frames: Frame[]
  breadcrumbs: string[]
  linkedWorktrees: string[]
  comments: { who: string; text: string; at: number }[]
  priority?: 'high' | 'medium' | 'low'
  escalating?: boolean
  /** For a Regression: the release it was resolved in. */
  resolvedIn?: string
}

/** Projects without any release can't use "Resolve in next release". */
export const PROJECTS_WITH_RELEASES = ['web-frontend', 'web-api']

const now = Date.now()
const min = 60_000
const hour = 60 * min
const day = 24 * hour

export const CURRENT_WORKTREE = 'fix/cart-total-nan'
export const CURRENT_REPO = 'webshop'
export const ME = 'Frank Graave'

export const connections: Connection[] = [
  { id: 'c1', name: 'Acme (sentry.io)', host: 'de.sentry.io', org: 'acme', status: 'ok', lastSync: now - 40_000 },
  { id: 'c2', name: 'Acme internal', host: 'sentry.acme.dev', org: 'acme-internal', status: 'unreachable', lastSync: now - 17 * min }
]

export const repos: Repo[] = [
  { id: 'webshop', name: 'webshop', status: 'auto', connectionId: 'c1', projects: ['web-frontend', 'web-api'] },
  { id: 'billing-service', name: 'billing-service', status: 'manual', connectionId: 'c2', projects: ['billing'] },
  { id: 'docs-site', name: 'docs-site', status: 'suggested', projects: [], suggestion: 'Matches "docs" in Acme (sentry.io) and "docs" in Acme internal' },
  { id: 'design-tokens', name: 'design-tokens', status: 'none', projects: [] },
  { id: 'infra-scripts', name: 'infra-scripts', status: 'not-using', projects: [] }
]

const cartFrames: Frame[] = [
  { fn: 'formatPrice', file: 'src/lib/money.ts', line: 42, inApp: true, context: 'return new Intl.NumberFormat(locale, { style: "currency", currency }).format(cents / 100)' },
  { fn: 'CartTotal', file: 'src/components/cart/CartTotal.tsx', line: 18, inApp: true, context: 'const total = formatPrice(sum(items.map((i) => i.price * i.qty)), currency)' },
  { fn: 'renderWithHooks', file: 'node_modules/react-dom/cjs/react-dom.development.js', line: 14985, inApp: false },
  { fn: 'mountIndeterminateComponent', file: 'node_modules/react-dom/cjs/react-dom.development.js', line: 17811, inApp: false },
  { fn: 'beginWork', file: 'node_modules/react-dom/cjs/react-dom.development.js', line: 19049, inApp: false }
]

export const initialIssues: Issue[] = [
  {
    id: '4812332190', shortId: 'WEB-FRONTEND-1E0', title: 'SyntaxError: Unexpected token < in JSON at position 0', culprit: 'useCheckoutSession (src/hooks/useCheckoutSession.ts)', project: 'web-frontend', repoId: 'webshop',
    level: 'error', status: 'regressed', resolvedIn: 'webshop@2.16.0', priority: 'high', events: 147, users: 88, firstSeen: now - 12 * day, lastSeen: now - 6 * min, firstRelease: 'webshop@2.13.0', lastRelease: 'webshop@2.16.1',
    assignee: null, isNew: false, trend: '▁▁▁▁▁▄█', tags: [{ key: 'url', value: '/checkout' }, { key: 'release', value: 'webshop@2.16.1 (100%)' }],
    frames: [
      { fn: 'JSON.parse', file: '<anonymous>', line: 0, inApp: false },
      { fn: 'parseSession', file: 'src/hooks/useCheckoutSession.ts', line: 23, inApp: true, context: 'return JSON.parse(await res.text())' },
      { fn: 'useCheckoutSession', file: 'src/hooks/useCheckoutSession.ts', line: 41, inApp: true, context: 'const session = await parseSession(res)' },
      { fn: 'CheckoutPage', file: 'src/pages/checkout.tsx', line: 12, inApp: true },
      { fn: 'renderWithHooks', file: 'node_modules/react-dom/cjs/react-dom.development.js', line: 14985, inApp: false }
    ],
    breadcrumbs: ['12:03:40 navigation /cart → /checkout', '12:03:41 fetch GET /api/checkout/session 502', '12:03:41 error SyntaxError'], linkedWorktrees: [], comments: []
  },
  {
    id: '4812332201', shortId: 'WEB-FRONTEND-1E4', title: 'RangeError: Invalid time value', culprit: 'DeliveryDate (src/components/checkout/DeliveryDate.tsx)', project: 'web-frontend', repoId: 'webshop',
    level: 'error', status: 'unresolved', priority: 'medium', events: 23, users: 19, firstSeen: now - 3 * hour, lastSeen: now - 25 * min, firstRelease: 'webshop@2.16.1', lastRelease: 'webshop@2.16.1',
    assignee: null, isNew: true, trend: '▁▁▁▁▁▂▅', tags: [{ key: 'locale', value: 'nl-NL (70%)' }],
    frames: [
      { fn: 'format', file: 'node_modules/date-fns/format.js', line: 361, inApp: false },
      { fn: 'DeliveryDate', file: 'src/components/checkout/DeliveryDate.tsx', line: 9, inApp: true, context: 'format(new Date(slot.date), "EEEE d MMMM", { locale })' }
    ],
    breadcrumbs: ['11:40:12 fetch GET /api/delivery-slots 200'], linkedWorktrees: [], comments: []
  },
  {
    id: '4812331907', shortId: 'WEB-FRONTEND-1A3', title: "TypeError: Cannot read properties of undefined (reading 'price')",
    culprit: 'CartTotal (src/components/cart/CartTotal.tsx)', project: 'web-frontend', repoId: 'webshop', level: 'error', status: 'regressed', resolvedIn: 'webshop@2.15.0', priority: 'high',
    events: 1843, users: 412, firstSeen: now - 9 * day, lastSeen: now - 2 * min, firstRelease: 'webshop@2.14.0', lastRelease: 'webshop@2.16.1',
    assignee: ME, isNew: false, trend: '▁▂▂▃▅▇█', tags: [{ key: 'browser', value: 'Chrome 131 (64%)' }, { key: 'release', value: 'webshop@2.16.1 (88%)' }, { key: 'environment', value: 'production' }],
    frames: cartFrames,
    breadcrumbs: ['12:01:03 navigation /products/42 → /cart', '12:01:04 fetch GET /api/cart 200', '12:01:04 ui.click button#apply-coupon', '12:01:05 fetch POST /api/cart/coupon 200', '12:01:05 error TypeError: Cannot read properties of undefined'],
    linkedWorktrees: [CURRENT_WORKTREE], comments: [{ who: 'Sanne de Vries', text: 'Started after the coupon refactor, I think.', at: now - 2 * day }]
  },
  {
    id: '4812331950', shortId: 'WEB-API-7K', title: 'ValueError: price must be a finite number', culprit: 'cart.service.apply_coupon', project: 'web-api', repoId: 'webshop',
    level: 'error', status: 'unresolved', events: 211, users: 97, firstSeen: now - 3 * day, lastSeen: now - 12 * min, firstRelease: 'api@5.2.0', lastRelease: 'api@5.2.3',
    assignee: null, isNew: false, trend: '▁▁▃▄▃▅▄', tags: [{ key: 'endpoint', value: 'POST /cart/coupon' }, { key: 'environment', value: 'production' }],
    frames: [
      { fn: 'apply_coupon', file: 'api/cart/service.py', line: 88, inApp: true, context: 'raise ValueError("price must be a finite number")' },
      { fn: 'post_coupon', file: 'api/cart/views.py', line: 31, inApp: true, context: 'cart = service.apply_coupon(cart, code)' },
      { fn: 'dispatch', file: 'django/views/generic/base.py', line: 143, inApp: false }
    ],
    breadcrumbs: ['12:01:05 http POST /cart/coupon', '12:01:05 query SELECT … FROM coupons', '12:01:05 error ValueError'],
    linkedWorktrees: [CURRENT_WORKTREE], comments: []
  },
  {
    id: '4812332001', shortId: 'WEB-FRONTEND-1C9', title: 'ChunkLoadError: Loading chunk 812 failed', culprit: 'webpack/runtime/jsonp', project: 'web-frontend', repoId: 'webshop',
    level: 'error', status: 'unresolved', events: 5320, users: 2210, firstSeen: now - 40 * day, lastSeen: now - 30_000, firstRelease: 'webshop@2.9.0', lastRelease: 'webshop@2.16.1',
    assignee: 'Team Frontend', isNew: false, trend: '▅▅▆▅▅▆▅', tags: [{ key: 'browser', value: 'Safari 18 (51%)' }],
    frames: [{ fn: 'jsonpScriptSrc', file: 'webpack/runtime/jsonp chunk loading', line: 27, inApp: false }],
    breadcrumbs: ['11:58:10 navigation / → /checkout'], linkedWorktrees: [], comments: []
  },
  {
    id: '4812332077', shortId: 'WEB-API-80', title: 'TimeoutError: payment provider did not respond in 10s', culprit: 'payments.client.charge', project: 'web-api', repoId: 'webshop',
    level: 'fatal', status: 'unresolved', priority: 'high', events: 38, users: 31, firstSeen: now - 5 * hour, lastSeen: now - 40 * min, firstRelease: 'api@5.2.3', lastRelease: 'api@5.2.3',
    assignee: null, isNew: true, trend: '▁▁▁▁▁▃█', tags: [{ key: 'provider', value: 'mollie' }],
    frames: [{ fn: 'charge', file: 'api/payments/client.py', line: 120, inApp: true, context: 'resp = self.session.post(url, json=body, timeout=10)' }],
    breadcrumbs: ['11:20:00 http POST https://api.mollie.com/v2/payments'], linkedWorktrees: ['feat/payment-retry'], comments: []
  },
  {
    id: '4812332100', shortId: 'WEB-FRONTEND-1D2', title: 'Warning: Each child in a list should have a unique "key" prop', culprit: 'ProductGrid', project: 'web-frontend', repoId: 'webshop',
    level: 'warning', status: 'unresolved', escalating: true, priority: 'low', events: 902, users: 380, firstSeen: now - 15 * day, lastSeen: now - 3 * hour, firstRelease: 'webshop@2.12.0', lastRelease: 'webshop@2.16.0',
    assignee: null, isNew: false, trend: '▃▃▂▃▂▂▂', tags: [], frames: [{ fn: 'ProductGrid', file: 'src/components/catalog/ProductGrid.tsx', line: 55, inApp: true }],
    breadcrumbs: [], linkedWorktrees: [], comments: []
  },
  {
    id: '4812332155', shortId: 'WEB-API-6Z', title: 'IntegrityError: duplicate key value violates unique constraint "orders_ref_key"', culprit: 'orders.repository.save', project: 'web-api', repoId: 'webshop',
    level: 'error', status: 'resolved-next', events: 12, users: 9, firstSeen: now - 20 * day, lastSeen: now - 6 * day, firstRelease: 'api@5.0.0', lastRelease: 'api@5.1.2',
    assignee: ME, isNew: false, trend: '▂▁▁▁▁▁▁', tags: [], frames: [{ fn: 'save', file: 'api/orders/repository.py', line: 64, inApp: true }], breadcrumbs: [], linkedWorktrees: [], comments: []
  },
  {
    id: '7781200014', shortId: 'BILLING-2F', title: 'KeyError: vat_rate', culprit: 'invoices.render', project: 'billing', repoId: 'billing-service',
    level: 'error', status: 'unresolved', priority: 'medium', events: 64, users: 0, firstSeen: now - 2 * day, lastSeen: now - 4 * hour, firstRelease: 'billing@1.8.0', lastRelease: 'billing@1.8.0',
    assignee: null, isNew: true, trend: '▁▂▅▃▂▁▁', tags: [], frames: [{ fn: 'render', file: 'billing/invoices.py', line: 210, inApp: true }], breadcrumbs: [], linkedWorktrees: [], comments: []
  }
]

export const AGENTS = [
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'none', label: 'No agent (worktree only)' }
]

export const DEFAULT_PROMPT_TEMPLATE = `Fix Sentry issue {{shortId}}: {{title}}

Use the Sentry tools (get_issue "{{shortId}}") to read the stack trace, breadcrumbs and tags.
Find the root cause, fix it, and add a test that reproduces it.
When done, add a short comment to the Sentry issue with add_comment.`

export function renderPrompt(issue: Issue) {
  return DEFAULT_PROMPT_TEMPLATE.replaceAll('{{shortId}}', issue.shortId).replaceAll('{{title}}', issue.title)
}

export function worktreeName(issue: Issue) {
  const slug = issue.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32).replace(/-$/, '')
  return `sentry/${issue.shortId.toLowerCase()}-${slug}`
}

export const STATUS_LABEL: Record<IssueStatus, string> = {
  unresolved: 'Unresolved',
  regressed: 'Regression',
  resolved: 'Resolved',
  'resolved-next': 'Resolved in next release',
  ignored: 'Archived'
}

export const STATUS_TONE = {
  unresolved: 'neutral',
  regressed: 'danger',
  resolved: 'success',
  'resolved-next': 'success',
  ignored: 'neutral'
} as const

export const MAPPING_LABEL: Record<MappingStatus, string> = {
  auto: 'Mapped (auto)',
  manual: 'Mapped (manual)',
  suggested: 'Suggested',
  none: 'Not mapped',
  'not-using': 'Not using Sentry'
}

export function compact(n: number) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

export function stackText(frames: Frame[], showSystem: boolean) {
  const lines: string[] = []
  let hidden = 0
  for (const f of frames) {
    if (!f.inApp && !showSystem) { hidden++; continue }
    lines.push(`${f.inApp ? '▶' : ' '} ${f.fn}  ${f.file}:${f.line}`)
    if (f.context) lines.push(`      ${f.context}`)
  }
  if (hidden) lines.push(`… ${hidden} system frames hidden`)
  return lines.join('\n')
}

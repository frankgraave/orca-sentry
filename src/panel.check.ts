// `orca plugin check` renders the panel once per scenario, with the real worker on a fresh host
// (spec §12.3). Smoke tests and visual review, not logic tests.
import type { InboxView, IssueRow } from 'orca'
import { defineCheck } from 'orca/testing'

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
  skipped: 1,
  noAccess: false
}

export default defineCheck({
  'inbox-no-shown-repo': {},
  'inbox-filled': { requests: { 'inbox.get': SHOWN } },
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
  }
})

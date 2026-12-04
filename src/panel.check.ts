// `orca plugin check` renders the panel once per scenario, with the real worker on a fresh host
// (spec §12.3). Smoke tests and visual review, not logic tests.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  'inbox-no-shown-repo': {},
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

// `orca plugin check` renders the panel once per scenario, with the real worker on a fresh host
// (spec §12.3). Smoke tests and visual review, not logic tests.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  'inbox-no-shown-repo': {}
})

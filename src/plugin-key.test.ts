// How the worker learns its own plugin key (spec §6.7 Click target, §14 item 18).
import { assert, test } from 'orca/testing'
import { pluginKeyFor } from './plugin-key'

const PROFILE = '/Users/someone/Library/Application Support/orca'

test('an installed plugin is named by its folder under the Orca profile', () => {
  const worker = `${PROFILE}/plugins/frankgraave.sentry/ea21a88b93/src/worker.ts`
  assert.equal(pluginKeyFor(worker, PROFILE), 'frankgraave.sentry')
})

test('a development folder is local.sentry', () => {
  assert.equal(pluginKeyFor('/Users/someone/orca-sentry/src/worker.ts', PROFILE), 'local.sentry')
  assert.equal(pluginKeyFor('/Users/someone/orca-sentry/src/worker.ts', undefined), 'local.sentry')
})

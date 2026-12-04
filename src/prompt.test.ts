// The Fix in worktree name and prompt (spec §7.5, §8.2): pure functions, tested on fixtures.
import { assert, test } from 'orca/testing'
import { DEFAULT_TEMPLATE, renderPrompt, worktreeName } from './prompt'

test('the worktree name is sentry/<shortid>-<slug>, with the shortid lowercased (§7.5)', () => {
  assert.equal(worktreeName('NODE-3', 'Error: Payment provider timeout'), 'sentry/node-3-error-payment-provider-timeout')
})

test('the slug turns accented letters into ASCII and every run of other characters into one dash (§7.5)', () => {
  assert.equal(worktreeName('WEB-1A2', 'Ça a échoué: naïve café… (ünïcode)!'), 'sentry/web-1a2-ca-a-echoue-naive-cafe-unicode')
  assert.equal(worktreeName('WEB-1A2', 'Straße Łódź Ærø'), 'sentry/web-1a2-strasse-lodz-aero')
  assert.equal(worktreeName('WEB-1A2', "TypeError: Cannot read properties of undefined (reading 'id')"), 'sentry/web-1a2-typeerror-cannot-read-properties-of')
})

test('the slug is cut to at most 40 characters at the last dash before the limit (§7.5)', () => {
  const name = worktreeName('P-1', 'aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeeee')
  assert.equal(name, 'sentry/p-1-aaaaaaaaaa-bbbbbbbbbb-cccccccccc')
  // A dash right at the limit keeps the whole 40.
  assert.equal(worktreeName('P-1', `${'a'.repeat(19)} ${'b'.repeat(20)} c`), `sentry/p-1-${'a'.repeat(19)}-${'b'.repeat(20)}`)
  // One word longer than the limit is cut at 40.
  assert.equal(worktreeName('P-1', 'x'.repeat(50)), `sentry/p-1-${'x'.repeat(40)}`)
})

test('an empty slug is dropped with its dash (§7.5)', () => {
  assert.equal(worktreeName('PROJ-1A2', '!!! … ???'), 'sentry/proj-1a2')
  assert.equal(worktreeName('PROJ-1A2', ''), 'sentry/proj-1a2')
})

const VALUES = {
  shortId: 'NODE-3',
  title: 'Error: Payment provider timeout',
  url: 'https://orcasen.sentry.io/issues/165637815/',
  location: 'src/checkout/pay.ts:88',
  reason: 'Regression',
  events: '4',
  release: 'verify@0.1.1'
}

test('placeholders are filled; a line whose placeholder has no value is dropped (§8.2, §12.5 item 8)', () => {
  const template = 'Fix {{shortId}}: {{title}}\n{{reason}}\nLast seen in {{release}}\nTop frame: {{location}}\nDone'
  assert.equal(
    renderPrompt(template, { ...VALUES, reason: '', release: undefined }),
    'Fix NODE-3: Error: Payment provider timeout\nTop frame: src/checkout/pay.ts:88\nDone'
  )
})

test('an unknown placeholder is left unchanged, and does not drop its line (§8.2)', () => {
  assert.equal(renderPrompt('{{foo}} for {{shortId}}', VALUES), '{{foo}} for NODE-3')
})

test('the default template renders the Sentry issue in full (§8.2)', () => {
  const rendered = renderPrompt(DEFAULT_TEMPLATE, VALUES)
  assert.ok(rendered.startsWith('Fix Sentry issue NODE-3: Error: Payment provider timeout\nhttps://orcasen.sentry.io/issues/165637815/\n\nRegression\n4 events\nLast seen in verify@0.1.1\nTop in-app frame: src/checkout/pay.ts:88\n'))
  assert.ok(rendered.includes("Don't change the issue's status in Sentry: merging this branch takes\ncare of that."))
  assert.ok(!rendered.includes('{{'))
})

test("the default template sends the agent to this plugin's sentry-for-orca MCP server, not another Sentry connector", () => {
  assert.ok(DEFAULT_TEMPLATE.includes('get_issue tool of the sentry-for-orca MCP server'))
})

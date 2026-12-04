// The result caps (spec §10.4, §12.4): 30 frames in-app first with the rest counted, 20
// breadcrumbs, and about 8K tokens a result, each saying what was left out.
import { assert, test } from 'orca/testing'
import { breadcrumbs, capped, compact, RESULT_CAP, stackTrace, summary } from './agent-markdown'

const frame = (n: number, inApp: boolean) => ({ frame: { filename: `src/f${n}.ts`, lineNo: n, function: `f${n}`, inApp }, path: `src/f${n}.ts` })

test('the stack trace keeps 30 in-app frames, crash first, and says how many were cut and hidden (§10.4)', () => {
  // Sentry lists frames oldest first.
  const frames = [frame(0, false), ...Array.from({ length: 35 }, (_, i) => frame(i + 1, true))]
  const { lines, note } = stackTrace(frames, false)
  assert.equal(lines.length, 30)
  assert.equal(lines[0], '- `src/f35.ts:35` in f35')
  assert.equal(note, '1 system frames hidden; 5 more frames cut; pass `full_stacktrace: true` for all frames.')
  const full = stackTrace(frames, true)
  assert.equal(full.lines.length, 36)
  assert.equal(full.note, null)
})

test('breadcrumbs keep the newest 20 and say how many older ones were left out (§10.3, §10.4)', () => {
  const values = Array.from({ length: 23 }, (_, i) => ({ timestamp: `2026-12-03T10:00:${String(i).padStart(2, '0')}Z`, category: 'http', message: `GET /${i}` }))
  const lines = breadcrumbs({ dateCreated: '', entries: [{ type: 'breadcrumbs', data: { values } }] })
  assert.equal(lines.length, 21)
  assert.equal(lines[0], '(3 older breadcrumbs left out)')
  assert.equal(lines[1], '- 10:00:03 http: GET /3')
})

test('a result over about 8K tokens is cut, saying how to get less (§10.4)', () => {
  const text = 'x'.repeat(RESULT_CAP + 10)
  const cut = capped(text, 'leave out `full_stacktrace`')
  assert.ok(cut.startsWith('x'.repeat(RESULT_CAP)))
  assert.ok(cut.endsWith('(Cut at about 8K tokens; leave out `full_stacktrace`.)'))
  assert.equal(capped('short', 'n/a'), 'short')
})

test('a summary leaves out fields without a value, and counts read 1.2k (§10.4)', () => {
  assert.equal(compact(1234), '1.2k')
  assert.equal(compact(340), '340')
  assert.equal(summary({ id: '4567', shortId: 'PROJ-123', title: 'TypeError: x is undefined', status: 'unresolved', count: '1234' }), '- **PROJ-123** (4567) TypeError: x is undefined\n  unresolved · 1.2k events')
})

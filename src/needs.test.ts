// Run with `orca plugin test .` (Node). Pure logic of the "needs you" list.
import { assert, test } from 'orca/testing'
import { formatWait, needsLabel, needsYou } from './needs'
import type { NeedSource } from './needs'

const NOW = 10_000_000

function src(over: Partial<NeedSource>): NeedSource {
  return { key: 'k', name: 'ALEX', kind: 'claude', raw: 'working', since: NOW - 1000, terminalId: 't1', ...over }
}

test('only waiting and blocked agents need the person, longest wait first', () => {
  const rows = needsYou(
    [
      src({ key: 'a', name: 'ALEX', raw: 'working' }),
      src({ key: 'b', name: 'BEA', raw: 'waiting', since: NOW - 5 * 60_000 }),
      src({ key: 'c', name: 'CODY', raw: 'blocked', since: NOW - 12 * 60_000 }),
      src({ key: 'd', name: 'DANA', raw: 'done' }),
      src({ key: 'e', name: 'ECHO', raw: 'waiting', since: NOW - 30_000, terminalId: null })
    ],
    NOW
  )
  assert.deepEqual(
    rows.map((r) => [r.id, r.state, r.waited, r.label]),
    [
      ['c', 'blocked', '12m', 'blocked'],
      ['b', 'waiting', '5m', 'waiting for you'],
      ['e', 'waiting', '<1m', 'waiting for you']
    ]
  )
  assert.equal(rows[2].terminalId, null)
  assert.deepEqual(needsYou([], NOW), [])
})

test('the wait is shown by the minute so a row does not redraw every second', () => {
  assert.equal(formatWait(0), '<1m')
  assert.equal(formatWait(59_999), '<1m')
  assert.equal(formatWait(60_000), '1m')
  assert.equal(formatWait(59 * 60_000), '59m')
  assert.equal(formatWait(65 * 60_000), '1h 5m')
  assert.equal(formatWait(-5), '<1m')
})

test('the chip says "1 needs you" and "2 need you"', () => {
  assert.equal(needsLabel(1), '1 needs you')
  assert.equal(needsLabel(2), '2 need you')
})

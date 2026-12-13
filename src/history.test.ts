// Run with `orca plugin test .` (Node). Pure logic of the history shown in the profile card and the day's summary.
import { assert, test } from 'orca/testing'
import { countable, demoHistory, describeRun, loadHistory, recentFor, startOfDay, summarize, summaryText } from './history'
import type { HistoryRecord } from './history'

const NOW = new Date(2026, 10, 30, 15, 0, 0).getTime() // 30 Nov 2026, 15:00 local
const MIN = 60_000

function rec(over: Partial<HistoryRecord>): HistoryRecord {
  return { k: 'term-1', s: NOW - 10 * MIN, d: NOW - 9 * MIN, f: 0, r: 0, n: 3, t: '', o: 'success', ...over }
}

test('a run counts when it changed or read files or took a few seconds; cancelled ones never do', () => {
  assert.equal(countable(rec({ f: 2 })), true)
  assert.equal(countable(rec({ r: 4 })), true)
  assert.equal(countable(rec({ s: NOW - 5000, d: NOW })), true)
  assert.equal(countable(rec({ s: NOW - 1000, d: NOW })), false) // a one-line reply
  assert.equal(countable(rec({ s: 0, d: NOW })), false)
  assert.equal(countable(rec({ f: 5, o: 'cancellation' })), false)
  assert.equal(countable(rec({ f: 5, o: 'interruption' })), false)
})

test("the day's summary adds up only today's runs", () => {
  const records = [
    rec({ k: 'a', d: startOfDay(NOW) - 5 * MIN, f: 9 }), // yesterday
    rec({ k: 'a', d: NOW - 3 * 60 * MIN, f: 5, t: 'pass' }),
    rec({ k: 'b', d: NOW - 2 * 60 * MIN, f: 3, t: 'fail' }),
    rec({ k: 'b', d: NOW - 1 * 60 * MIN, f: 2, o: 'failure' }),
    rec({ k: 'c', d: NOW - 30 * MIN, r: 6 }),
    rec({ k: 'c', d: NOW - 20 * MIN, f: 7, o: 'cancellation' })
  ]
  assert.deepEqual(summarize(records, NOW), { runs: 4, files: 10, pass: 1, fail: 1, failed: 1 })
  assert.equal(summaryText(summarize(records, NOW)), '4 runs · 10 files · ✓ 1 ✗ 1 · 1 failed')
  assert.equal(summaryText(summarize([], NOW)), '')
  assert.equal(summaryText({ runs: 1, files: 1, pass: 0, fail: 0, failed: 0 }), '1 run · 1 file')
})

test('a run line says what is really known: files or reads, tests, duration', () => {
  assert.deepEqual(describeRun(rec({ d: NOW - 90 * MIN, s: NOW - 91 * MIN, f: 5, t: 'pass' }), NOW), { at: '13:30', tone: 'pass', text: 'Done · 5 files · ✓ tests · 1m' })
  assert.deepEqual(describeRun(rec({ d: NOW - 60 * MIN, s: 0, f: 1, t: 'fail' }), NOW), { at: '14:00', tone: 'fail', text: 'Done · 1 file · ✗ tests' })
  assert.deepEqual(describeRun(rec({ d: NOW - 30 * MIN, s: NOW - 30 * MIN - 21_000, r: 6 }), NOW), { at: '14:30', tone: 'quiet', text: 'Done · read 6 · 21s' })
  assert.equal(describeRun(rec({ f: 2, o: 'failure' }), NOW).text.startsWith('Failed'), true)
  // an earlier day names the weekday
  assert.equal(/^[A-Z][a-z]{2} \d\d:\d\d$/.test(describeRun(rec({ d: NOW - 30 * 60 * 60_000, f: 1 }), NOW).at), true)
})

test("an agent's recent runs are its own, newest first, countable only, and capped", () => {
  const records = [
    rec({ k: 'a', d: 1, f: 1 }),
    rec({ k: 'b', d: 2, f: 1 }),
    rec({ k: 'a', d: 3, f: 2 }),
    rec({ k: 'a', d: 4, f: 3, o: 'cancellation' }),
    rec({ k: 'a', d: 5, f: 4 })
  ]
  assert.deepEqual(
    recentFor(records, 'a', 5).map((r) => r.d),
    [5, 3, 1]
  )
  assert.equal(recentFor(records, 'a', 2).length, 2)
  assert.deepEqual(recentFor(records, 'zzz'), [])
})

test('the history answer is validated and trimmed', async () => {
  const data = await loadHistory(async () => ({
    persisted: true,
    records: [
      { k: 'a', s: 1, d: 2, f: 3, r: 4, n: 5, t: 'pass', o: 'success', extra: 'ignored' },
      { k: '', d: 1 },
      { d: 1 },
      { k: 'b', s: -4, d: 'x', f: 1.5, t: 'weird', o: 7 }
    ]
  }))
  assert.equal(data.persisted, true)
  assert.deepEqual(data.records, [
    { k: 'a', s: 1, d: 2, f: 3, r: 4, n: 5, t: 'pass', o: 'success' },
    { k: 'b', s: 0, d: 0, f: 1.5, r: 0, n: 0, t: '', o: '' }
  ])
  let code = ''
  try {
    await loadHistory(async () => ({ nope: true }))
  } catch (error) {
    code = (error as { code?: string }).code ?? ''
  }
  assert.equal(code, 'invalid_response')
})

test('the demo history is simulated, belongs to the six demo agents and is all from today', () => {
  const d = demoHistory(NOW)
  assert.equal(d.persisted, false)
  assert.equal(d.records.length, 18)
  assert.equal(
    d.records.every((r) => /^demo-[1-6]$/.test(r.k) && r.d >= startOfDay(NOW) && r.d <= NOW),
    true
  )
  assert.equal(summarize(d.records, NOW).runs > 0, true)
})

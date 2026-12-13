// Run with `orca plugin test .` (Node). Pure logic of the plan-limit warning.
import { assert, test } from 'orca/testing'
import { HOT_AT, WARN_AT, alertLevel, demoLimits, limitAlerts } from './usage'
import type { LimitsData } from './usage'

const NOW = 50_000_000
const HOUR = 3600_000

function limits(session: number | null, weekly: number | null, over: { sessionReset?: number; weeklyReset?: number } = {}): LimitsData {
  return {
    at: NOW,
    providers: [
      {
        provider: 'claude',
        planType: 'team',
        session: session === null ? null : { usedPercent: session, windowMinutes: 300, resetsAt: over.sessionReset ?? NOW + 80 * 60_000 },
        weekly: weekly === null ? null : { usedPercent: weekly, windowMinutes: 10080, resetsAt: over.weeklyReset ?? NOW + 30 * HOUR },
        updatedAt: NOW
      }
    ]
  }
}

test('nothing is flagged below 70%, amber from 70%, red from 90%', () => {
  assert.equal(WARN_AT, 70)
  assert.equal(HOT_AT, 90)
  assert.deepEqual(limitAlerts(limits(16, 18), NOW), [])
  assert.deepEqual(limitAlerts(limits(69.4, null), NOW), [])
  const warn = limitAlerts(limits(70, null), NOW)
  assert.deepEqual(
    warn.map((a) => [a.level, a.window, a.percent]),
    [['warn', '5h', 70]]
  )
  const hot = limitAlerts(limits(93, 40), NOW)
  assert.deepEqual(
    hot.map((a) => [a.level, a.window, a.percent]),
    [['hot', '5h', 93]]
  )
  assert.equal(hot[0].text, 'Claude 5h window: 93% used · resets in 1h 20m')
})

test('the worst window comes first and the level is the worst one', () => {
  const a = limitAlerts(limits(75, 96), NOW)
  assert.deepEqual(
    a.map((x) => [x.window, x.level]),
    [
      ['Weekly', 'hot'],
      ['5h', 'warn']
    ]
  )
  assert.equal(alertLevel(a), 'hot')
  assert.equal(alertLevel(limitAlerts(limits(75, 10), NOW)), 'warn')
  assert.equal(alertLevel([]), '')
})

test('a full window says the limit is reached', () => {
  assert.equal(limitAlerts(limits(100, null), NOW)[0].text, 'Claude 5h window: limit reached · resets in 1h 20m')
})

test('a window that has already reset is not a warning', () => {
  assert.deepEqual(limitAlerts(limits(95, null, { sessionReset: NOW - 1 }), NOW), [])
  // an unknown reset time (0) still warns, just without the reset text
  const unknown = limitAlerts(limits(95, null, { sessionReset: 0 }), NOW)
  assert.equal(unknown.length, 1)
  assert.equal(unknown[0].text, 'Claude 5h window: 95% used')
  assert.deepEqual(limitAlerts(null, NOW), [])
})

test('the demo shows one nearly used up window so the warning can be seen', () => {
  const a = limitAlerts(demoLimits(NOW), NOW)
  assert.deepEqual(
    a.map((x) => [x.provider, x.window, x.level]),
    [['Codex', '5h', 'hot']]
  )
})

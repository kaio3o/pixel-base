// What finished agent runs did, kept by the plugin worker: the day's summary and an agent's recent runs.
//
// Real data only: counts and times from the worker's run tracker (files changed, a recognised test
// result, start and end). Nothing here says what an agent said or did beyond those counts.

import { formatDuration } from './notes'

export interface HistoryRecord {
  /** Orca's terminal or session id for the agent (the same key as the character's id). */
  k: string
  s: number
  d: number
  f: number
  r: number
  n: number
  t: 'pass' | 'fail' | ''
  o: string
}

export interface HistoryData {
  records: HistoryRecord[]
  /** The worker keeps them in storage, so they survive its restart. */
  persisted: boolean
}

const SILENT = new Set(['cancellation', 'interruption', 'superseded'])
/** A run shorter than this that changed and read nothing is a short reply, not work. */
const MIN_RUN_MS = 3000

/** Does this run count as work done (not a cancelled run, not a one-line reply)? */
export function countable(r: HistoryRecord): boolean {
  if (SILENT.has(r.o)) return false
  return r.f > 0 || r.r > 0 || (r.s > 0 && r.d - r.s >= MIN_RUN_MS)
}

export interface DaySummary {
  runs: number
  /** Files changed, summed over the runs (a file changed in two runs counts twice). */
  files: number
  pass: number
  fail: number
  failed: number
}

export function startOfDay(now: number): number {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** What the finished runs since local midnight add up to. */
export function summarize(records: HistoryRecord[], now: number): DaySummary {
  const from = startOfDay(now)
  const out: DaySummary = { runs: 0, files: 0, pass: 0, fail: 0, failed: 0 }
  for (const r of records) {
    if (r.d < from || r.d > now + 60_000 || !countable(r)) continue
    out.runs += 1
    out.files += r.f
    if (r.t === 'pass') out.pass += 1
    else if (r.t === 'fail') out.fail += 1
    if (r.o === 'failure') out.failed += 1
  }
  return out
}

/** "9 runs · 31 files · ✓ 7 ✗ 1", or '' when nothing finished today. */
export function summaryText(s: DaySummary): string {
  if (s.runs === 0) return ''
  const parts = [`${s.runs} run${s.runs === 1 ? '' : 's'}`]
  if (s.files > 0) parts.push(`${s.files} file${s.files === 1 ? '' : 's'}`)
  const tests = [s.pass ? `✓ ${s.pass}` : '', s.fail ? `✗ ${s.fail}` : ''].filter(Boolean).join(' ')
  if (tests) parts.push(tests)
  if (s.failed) parts.push(`${s.failed} failed`)
  return parts.join(' · ')
}

export interface RunLine {
  /** "14:32", or "Mon 14:32" when it was not today. */
  at: string
  tone: 'pass' | 'fail' | 'files' | 'quiet'
  text: string
}

function clock(t: number): string {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** One line for a finished run, e.g. "Done · 5 files · ✓ tests · 1m 4s". */
export function describeRun(r: HistoryRecord, now: number): RunLine {
  const failed = r.o === 'failure'
  const parts = [failed ? 'Failed' : 'Done']
  if (r.f > 0) parts.push(`${r.f} file${r.f === 1 ? '' : 's'}`)
  else if (r.r > 0) parts.push(`read ${r.r}`)
  if (r.t === 'pass') parts.push('✓ tests')
  else if (r.t === 'fail') parts.push('✗ tests')
  if (r.s > 0 && r.d > r.s) parts.push(formatDuration(r.d - r.s))
  const today = startOfDay(now)
  const day = r.d >= today ? '' : `${new Date(r.d).toLocaleDateString('en-US', { weekday: 'short' })} `
  return {
    at: `${day}${clock(r.d)}`,
    tone: failed || r.t === 'fail' ? 'fail' : r.t === 'pass' ? 'pass' : r.f > 0 ? 'files' : 'quiet',
    text: parts.join(' · ')
  }
}

/** An agent's most recent countable runs, newest first. */
export function recentFor(records: HistoryRecord[], key: string, limit = 5): HistoryRecord[] {
  const out: HistoryRecord[] = []
  for (let i = records.length - 1; i >= 0 && out.length < limit; i--) {
    if (records[i].k === key && countable(records[i])) out.push(records[i])
  }
  return out
}

/** Ask the plugin worker for the history (the panel cannot see Orca's tool hook itself). */
export async function loadHistory(request: (name: string, input?: unknown) => Promise<unknown>): Promise<HistoryData> {
  const raw = (await request('pixel.history', {})) as { records?: unknown; persisted?: unknown } | null
  if (!raw || !Array.isArray(raw.records)) throw Object.assign(new Error('unexpected answer'), { code: 'invalid_response' })
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
  const records: HistoryRecord[] = []
  for (const item of raw.records.slice(-200) as Array<Partial<HistoryRecord>>) {
    if (typeof item.k !== 'string' || !item.k) continue
    records.push({
      k: item.k,
      s: num(item.s),
      d: num(item.d),
      f: num(item.f),
      r: num(item.r),
      n: num(item.n),
      t: item.t === 'pass' || item.t === 'fail' ? item.t : '',
      o: typeof item.o === 'string' ? item.o : ''
    })
  }
  return { records, persisted: raw.persisted === true }
}

/** Simulated runs for the demo agents (demo-1 ... demo-6): a few earlier today, always labelled as a demo. */
export function demoHistory(now: number): HistoryData {
  const records: HistoryRecord[] = []
  const MIN = 60_000
  const plan: Array<{ files: number; reads: number; test: 'pass' | 'fail' | ''; minutes: number; ago: number; outcome?: string }> = [
    { files: 5, reads: 0, test: '', minutes: 2, ago: 95 },
    { files: 14, reads: 0, test: 'pass', minutes: 4, ago: 60 },
    { files: 3, reads: 0, test: 'fail', minutes: 1, ago: 42 },
    { files: 0, reads: 6, test: '', minutes: 1, ago: 30 },
    { files: 7, reads: 0, test: 'pass', minutes: 3, ago: 18 },
    { files: 2, reads: 0, test: '', minutes: 1, ago: 9, outcome: 'failure' }
  ]
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 3; j++) {
      const p = plan[(i + j * 2) % plan.length]
      const done = Math.max(startOfDay(now) + MIN, now - (p.ago + j * 70) * MIN)
      // One failed run in the whole demo (the last agent's most recent), so the summary stays believable.
      const outcome = p.outcome === 'failure' && !(i === 5 && j === 0) ? 'success' : (p.outcome ?? 'success')
      records.push({ k: `demo-${i + 1}`, s: done - p.minutes * MIN, d: done, f: p.files, r: p.reads, n: p.files + p.reads + 2, t: p.test, o: outcome })
    }
  }
  return { records: records.sort((a, b) => a.d - b.d), persisted: false }
}

// Pixel Base's own worker (Phase 5: agent actions).
//
// Orca only lets a *worker* call `terminal.focus` and `workspace.open`, so the panel asks this file
// with `plugin.request(name, input)`. Orca transpiles it as it loads: no build step, and it is
// kept self-contained on purpose (local types, only Node built-ins as imports).
//
// Safety rules (from the Pixel Base plan):
//  - Every action goes through Orca's host API; nothing clicks, types or sends terminal input.
//  - Only the two view-only actions below plus five read-only lists (workspaces, token usage, plan
//    limits, what each agent's last run did, the history of finished runs) exist. Nothing here starts,
//    stops or writes to an agent.
//  - With storage:own the worker keeps the run counts and the history in its own private storage so a
//    restart does not lose them: counts and times per run, never a name, path, command or output.
//  - Plan limits come from Orca's own command-line tool (`orca account list --json`): no network
//    request, no credentials read by this plugin. Its output also lists account emails, which are
//    dropped here: only percentages, reset times and the plan name leave this file.
//  - Inputs are validated; failures are thrown with a host error code so the panel can explain them.

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

interface WorkerHost {
  call(method: string, params?: unknown): Promise<unknown>
}

interface WorkerApi {
  host: WorkerHost
  /** The capability kinds the person approved (fixed when the worker starts). */
  grantedCapabilities?: readonly string[]
  panels: { handle(name: string, handler: (input: Json | undefined) => unknown): unknown }
  hooks: { on(hook: string, handler: (event: unknown) => unknown): unknown }
  events: { on(event: string, handler: (payload: unknown) => void): unknown }
  log(message: string): void
}

interface CodedError extends Error {
  code?: string
}

function fail(code: string, message: string): never {
  const error = new Error(message) as CodedError
  error.code = code
  throw error
}

function text(input: Json | undefined, key: string): string {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const v = input[key]
    if (typeof v === 'string') return v
  }
  return ''
}

interface LimitWindow {
  usedPercent: number
  windowMinutes: number
  resetsAt: number
}

interface ProviderLimits {
  provider: string
  planType: string
  session: LimitWindow | null
  weekly: LimitWindow | null
  updatedAt: number
}

/** Where Orca's command-line tool lives, best guess first; the bare name relies on PATH. */
function orcaCliCandidates(): string[] {
  const win = process.platform === 'win32'
  const exe = win ? 'orca.exe' : 'orca'
  const here = dirname(process.execPath)
  const guesses = [join(here, 'resources', 'bin', exe), join(here, '..', 'Resources', 'bin', exe)]
  if (win && process.env.LOCALAPPDATA) guesses.push(join(process.env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', exe))
  return [...guesses.filter((p) => existsSync(p)), exe]
}

/**
 * The environment for Orca's CLI. Orca keeps APPDATA out of a worker's environment on Windows, but the CLI
 * needs it to find the file that says where the running Orca listens (the same file it reads from a terminal).
 */
function cliEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env }
  if (process.platform === 'win32' && !env.APPDATA) {
    if (env.LOCALAPPDATA) env.APPDATA = join(env.LOCALAPPDATA, '..', 'Roaming')
    else if (env.USERPROFILE) env.APPDATA = join(env.USERPROFILE, 'AppData', 'Roaming')
  }
  return env
}

/** Runs Orca's CLI (replaceable in tests). Fixed arguments, no shell, a timeout, a size cap. */
export const cli = {
  async run(args: string[], timeoutMs = 8000): Promise<string> {
    let lastError: unknown = null
    for (const bin of orcaCliCandidates()) {
      try {
        return await new Promise<string>((resolve, reject) => {
          execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true, env: cliEnv() }, (error, stdout, stderr) => {
            if (!error) return resolve(String(stdout))
            // With --json the CLI explains a failure on stdout as {error:{code,message}}; also keep stderr.
            const combined = String(stdout ?? '').trim() || String(stderr ?? '').trim()
            ;(error as CodedError & { detail?: string }).detail = combined.slice(0, 4000)
            reject(error)
          })
        })
      } catch (error) {
        lastError = error
        if ((error as CodedError).code !== 'ENOENT') break // found it but it failed: do not try another copy
      }
    }
    throw lastError ?? new Error('orca CLI not found')
  }
}

function windowOf(v: unknown): LimitWindow | null {
  if (!v || typeof v !== 'object') return null
  const w = v as { usedPercent?: unknown; windowMinutes?: unknown; resetsAt?: unknown }
  if (typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) return null
  const finite = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0)
  return { usedPercent: Math.max(0, Math.min(100, w.usedPercent)), windowMinutes: finite(w.windowMinutes), resetsAt: finite(w.resetsAt) }
}

/** Orca marks a reading `error` (with a note such as "updates the next time Claude runs") yet keeps its numbers. */
const STALE_MS = 6 * 3600 * 1000

/**
 * Keeps only the numbers the panel shows, for providers Orca could read (never emails or account ids).
 * A provider Orca flags `error` is still used when it carries numbers that are recent and whose window
 * has not reset: the numbers are Orca's own, and the card shows how old they are.
 */
export function limitsFrom(parsed: unknown, now: number = Date.now()): ProviderLimits[] | null {
  const rl = (parsed as { result?: { rateLimits?: Record<string, unknown> } } | null)?.result?.rateLimits
  if (!rl || typeof rl !== 'object') return null
  const out: ProviderLimits[] = []
  for (const [key, value] of Object.entries(rl)) {
    if (!value || typeof value !== 'object') continue
    const p = value as { status?: unknown; session?: unknown; weekly?: unknown; planType?: unknown; updatedAt?: unknown }
    let session = windowOf(p.session)
    let weekly = windowOf(p.weekly)
    if (p.status === 'error') {
      const fresh = typeof p.updatedAt === 'number' && Number.isFinite(p.updatedAt) && now - p.updatedAt <= STALE_MS
      const live = (w: LimitWindow | null): LimitWindow | null => (w && fresh && (w.resetsAt === 0 || w.resetsAt > now) ? w : null)
      session = live(session)
      weekly = live(weekly)
    } else if (p.status !== 'ok') continue
    if (!session && !weekly) continue
    out.push({
      provider: key,
      planType: typeof p.planType === 'string' ? p.planType.slice(0, 24) : '',
      session,
      weekly,
      updatedAt: typeof p.updatedAt === 'number' && Number.isFinite(p.updatedAt) ? p.updatedAt : 0
    })
  }
  const rank = (name: string): number => (name === 'claude' ? 0 : name === 'codex' ? 1 : 2)
  return out.sort((a, b) => rank(a.provider) - rank(b.provider) || a.provider.localeCompare(b.provider)).slice(0, 4)
}

// --- runs: what an agent did between starting work and finishing ----------------------------------
//
// Fed by Orca's `agent.tool.after` hook (only agents running in an Orca terminal are hooked) and the
// `agent.status.changed` event (all agents). It keeps counts and one pass/fail flag per agent run and
// nothing else: file paths are reduced to a hash to count distinct files, and no command, output or
// path is stored, logged or sent to the panel.

export type TestResult = 'pass' | 'fail' | null

/** Commands that run a test suite. Anything else never produces a test result. */
const TEST_COMMAND =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\b(?:vitest|jest|mocha|pytest|phpunit|rspec)\b|\bpython\d?\s+-m\s+(?:pytest|unittest)\b|\bcargo\s+test\b|\bgo\s+test\b|\bdotnet\s+test\b|\bnode\s+--test\b|\bplugin\s+test\b/i

/**
 * Reads a test runner's own summary line (Node's TAP, Jest/Vitest, pytest, cargo, go, dotnet).
 * Returns null unless the command is a test run AND a known summary line is present: Orca's hook gives
 * no exit code, and scanning for words like "fail" is not reliable, so an unknown format means "unknown".
 */
export function testResult(command: string, stdout: string): TestResult {
  if (!TEST_COMMAND.test(command)) return null
  const out = stdout.replace(/\u001b\[[0-9;]*m/g, '').slice(-60000) // colour codes off; summaries come last
  let pass = false
  let fail = false
  const tapPass = /^# pass (\d+)/m.exec(out)
  const tapFail = /^# fail (\d+)/m.exec(out)
  if (tapPass || tapFail) {
    if (tapFail && Number(tapFail[1]) > 0) fail = true
    else if (tapPass && Number(tapPass[1]) > 0) pass = true
  }
  const js = /^\s*Tests:?\s+(.*)$/m.exec(out) // Jest "Tests:  1 failed, 13 passed" / Vitest "Tests  1 failed | 13 passed"
  if (js) {
    if (/\b[1-9]\d* failed\b/.test(js[1])) fail = true
    else if (/\b[1-9]\d* passed\b/.test(js[1])) pass = true
  }
  if (/\b[1-9]\d* (?:failed|errors?)\b[^\n]* in [\d.]+s/.test(out)) fail = true // pytest
  else if (/\b[1-9]\d* passed\b[^\n]* in [\d.]+s/.test(out)) pass = true
  for (const m of out.matchAll(/^test result: (ok|FAILED)\./gm)) {
    if (m[1] === 'FAILED') fail = true
    else pass = true
  } // cargo
  if (/^(?:FAIL\b|--- FAIL)/m.test(out)) fail = true // go
  else if (/^ok\s+\S+/m.test(out)) pass = true
  const dn = /^(Passed|Failed)!\s+-\s+Failed:\s+(\d+),\s+Passed:\s+(\d+)/m.exec(out) // dotnet
  if (dn) {
    if (dn[1] === 'Failed' || Number(dn[2]) > 0) fail = true
    else if (Number(dn[3]) > 0) pass = true
  }
  return fail ? 'fail' : pass ? 'pass' : null
}

function fnv(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16)
}

function pathOf(v: unknown): string {
  let p: unknown = v
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    p = o.path ?? o.filePath ?? o.file_path ?? o.file ?? o.name
  }
  return typeof p === 'string' ? p.replace(/\\/g, '/').toLowerCase() : ''
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

export type TaskDispatchedStatus = 'queued' | 'working' | 'review' | 'done' | 'blocked'
export type TaskCreatorKind = 'bot' | 'user' | 'system' | 'unknown'

export interface TaskDispatchedPayload {
  taskId: string
  title: string
  creatorId: string
  assigneeId: string
  creatorKind: TaskCreatorKind
  creatorLabel?: string
  creatorColor?: string
  agent?: string
  status: TaskDispatchedStatus
  dependsOn?: string[]
  updatedAt: string
}

export type TaskDispatchedParse =
  | { ok: true; value: TaskDispatchedPayload }
  | { ok: false; error: string }

/** Parse only the approved task.dispatched contract; no title-only or guessed matching. */
export function parseTaskDispatched(payload: unknown): TaskDispatchedParse {
  const e = asRecord(payload)
  const required = ['taskId', 'title', 'creatorId', 'assigneeId', 'creatorKind', 'status', 'updatedAt'] as const
  for (const key of required) {
    if (typeof e[key] !== 'string' || !e[key].trim()) return { ok: false, error: `missing field: ${key}` }
  }
  const creatorKind = e.creatorKind as string
  if (!['bot', 'user', 'system', 'unknown'].includes(creatorKind)) return { ok: false, error: 'invalid field: creatorKind' }
  const status = e.status as string
  if (!['queued', 'working', 'review', 'done', 'blocked'].includes(status)) return { ok: false, error: 'invalid field: status' }
  if (Number.isNaN(Date.parse(e.updatedAt as string))) return { ok: false, error: 'invalid field: updatedAt' }
  if (e.dependsOn !== undefined && (!Array.isArray(e.dependsOn) || e.dependsOn.some((v) => typeof v !== 'string'))) {
    return { ok: false, error: 'invalid field: dependsOn' }
  }
  if (e.creatorLabel !== undefined && typeof e.creatorLabel !== 'string') return { ok: false, error: 'invalid field: creatorLabel' }
  if (e.creatorColor !== undefined && typeof e.creatorColor !== 'string') return { ok: false, error: 'invalid field: creatorColor' }
  if (e.agent !== undefined && typeof e.agent !== 'string') return { ok: false, error: 'invalid field: agent' }
  return {
    ok: true,
    value: {
      taskId: (e.taskId as string).trim(),
      title: (e.title as string).trim(),
      creatorId: (e.creatorId as string).trim(),
      assigneeId: (e.assigneeId as string).trim(),
      creatorKind: creatorKind as TaskCreatorKind,
      creatorLabel: typeof e.creatorLabel === 'string' && e.creatorLabel.trim() ? e.creatorLabel.trim() : undefined,
      creatorColor: typeof e.creatorColor === 'string' && e.creatorColor.trim() ? e.creatorColor.trim() : undefined,
      agent: typeof e.agent === 'string' && e.agent.trim() ? e.agent.trim() : undefined,
      status: status as TaskDispatchedStatus,
      dependsOn: Array.isArray(e.dependsOn) ? e.dependsOn as string[] : undefined,
      updatedAt: (e.updatedAt as string).trim()
    }
  }
}

/** Worker-side board upsert, intentionally keyed only by taskId. */
export function upsertTaskDispatchedState(
  raw: unknown,
  value: TaskDispatchedPayload,
  now = Date.now()
): { ok: true; state: Record<string, unknown> } {
    const state = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
    const cards = Array.isArray(state.cards) ? state.cards.filter((c) => c && typeof c === 'object') as Record<string, unknown>[] : []
    const index = cards.findIndex((card) => card.taskId === value.taskId || card.id === value.taskId)
    const column = value.status === 'working' ? 'working' : value.status === 'review' ? 'review' : value.status === 'done' ? 'done' : 'backlog'
    const reviewStatus = value.status === 'blocked' ? 'blocked' : value.status === 'review' ? 'waiting' : value.status === 'done' ? 'done' : null
    const base = index >= 0 ? cards[index] : {}
    const card: Record<string, unknown> = {
      ...base,
      id: value.taskId,
      taskId: value.taskId,
      title: value.title,
      prompt: typeof base.prompt === 'string' ? base.prompt : value.title,
      agent: value.agent?.trim() || (typeof base.agent === 'string' ? base.agent : ''),
      model: typeof base.model === 'string' ? base.model : '',
      effort: typeof base.effort === 'string' ? base.effort : '',
      parallel: base.parallel !== false,
      dependsOn: value.dependsOn ?? (Array.isArray(base.dependsOn) ? base.dependsOn : []),
      targetFiles: Array.isArray(base.targetFiles) ? base.targetFiles : [],
      column,
      pickupState: typeof base.pickupState === 'string' ? base.pickupState : 'idle',
      reviewStatus,
      creatorId: value.creatorId,
      assigneeId: value.assigneeId,
      creatorKind: value.creatorKind,
      creatorLabel: value.creatorLabel ?? null,
      creatorColor: value.creatorColor ?? null,
      taskStatus: value.status,
      dispatchedUpdatedAt: value.updatedAt,
      createdAt: typeof base.createdAt === 'number' ? base.createdAt : now,
      updatedAt: now
    }
    if (index >= 0) cards[index] = card
    else cards.push(card)
    return { ok: true, state: { version: 1, cards, updatedAt: now } }
  }

/** Claude Code's file-writing and file-reading tools (the names Orca's hook reports for it). */
const EDIT_TOOLS = new Set(['edit', 'write', 'multiedit', 'notebookedit'])
const READ_TOOLS = new Set(['read', 'notebookread'])
const SHELL_TOOLS = new Set(['bash', 'powershell'])

interface RunState {
  edited: Set<string>
  read: Set<string>
  tools: number
  test: TestResult
  /** Epoch ms the run began (0 when only its end was seen) and ended (0 while it is still going). */
  startedAt: number
  doneAt: number
  touchedAt: number
  outcome: string
}

/**
 * One finished run, as kept in the history (and, with `storage:own`, on disk): counts and times only.
 * `k` is Orca's own terminal or session id for the agent; no name, path, command or output is in here.
 */
export interface HistoryRecord {
  k: string
  /** Epoch ms the run began and ended. */
  s: number
  d: number
  /** Distinct files changed, distinct files read, tool calls. */
  f: number
  r: number
  n: number
  /** The last recognised test result of the run, or ''. */
  t: 'pass' | 'fail' | ''
  /** Orca's outcome for the run ('success', 'failure', ...), or ''. */
  o: string
}

interface SavedRun {
  key: string
  edited: string[]
  read: string[]
  tools: number
  test: TestResult
  startedAt: number
  doneAt: number
  touchedAt: number
  outcome: string
}

/** What is written to the plugin's own storage so a restarted worker can carry on. */
export interface SavedState {
  v: 1
  history: HistoryRecord[]
  runs: SavedRun[]
}

const HISTORY_MAX = 300
const HISTORY_KEEP_MS = 14 * 24 * 3600 * 1000
/** A saved set of file hashes is cut here so one huge run cannot make the saved state huge. */
const SAVED_SET_MAX = 1000

export interface RunSummary {
  key: string
  files: number
  reads: number
  tools: number
  test: TestResult
  startedAt: number
  doneAt: number
  outcome: string
}

const RUN_KEEP_MS = 20 * 60 * 1000
const RUN_MAX = 60

const SILENT = new Set(['cancellation', 'interruption', 'superseded'])

function finiteNum(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

function hashes(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 80).slice(0, SAVED_SET_MAX) : []
}

export class RunTracker {
  private readonly runs = new Map<string, RunState>()
  /** Finished runs, oldest first (capped, and dropped after 14 days). */
  private history: HistoryRecord[] = []

  /** The finished runs worth listing, newest last. */
  records(limit = 200): HistoryRecord[] {
    return this.history.slice(-limit)
  }

  private log(key: string, run: RunState): void {
    // A run seen only by its end (no start, nothing counted) says nothing; neither does a cancelled one.
    if ((run.startedAt === 0 && run.tools === 0) || SILENT.has(run.outcome)) return
    this.history.push({
      k: key,
      s: run.startedAt,
      d: run.doneAt,
      f: run.edited.size,
      r: run.read.size,
      n: run.tools,
      t: run.test ?? '',
      o: run.outcome
    })
    if (this.history.length > HISTORY_MAX) this.history.splice(0, this.history.length - HISTORY_MAX)
  }

  /** Everything needed to carry on after the worker restarts. */
  exportState(now: number): SavedState {
    this.history = this.history.filter((h) => now - h.d <= HISTORY_KEEP_MS)
    const runs: SavedRun[] = []
    for (const [key, r] of this.runs) {
      if (now - r.touchedAt > RUN_KEEP_MS) continue
      runs.push({
        key,
        edited: [...r.edited].slice(0, SAVED_SET_MAX),
        read: [...r.read].slice(0, SAVED_SET_MAX),
        tools: r.tools,
        test: r.test,
        startedAt: r.startedAt,
        doneAt: r.doneAt,
        touchedAt: r.touchedAt,
        outcome: r.outcome
      })
    }
    return { v: 1, history: this.history.slice(), runs }
  }

  /**
   * Merges a saved state into this one (memory wins). Anything malformed is skipped, and runs that were
   * last touched long ago are dropped: their agent is surely not in the same run any more.
   */
  restore(saved: unknown, now: number): void {
    const s = asRecord(saved)
    if (s.v !== 1) return
    const seen = new Set(this.history.map((h) => `${h.k}|${h.d}`))
    const merged = this.history.slice()
    for (const item of Array.isArray(s.history) ? s.history.slice(-HISTORY_MAX) : []) {
      const h = asRecord(item)
      const rec: HistoryRecord = {
        k: typeof h.k === 'string' ? h.k.slice(0, 80) : '',
        s: finiteNum(h.s),
        d: finiteNum(h.d),
        f: finiteNum(h.f),
        r: finiteNum(h.r),
        n: finiteNum(h.n),
        t: h.t === 'pass' || h.t === 'fail' ? h.t : '',
        o: typeof h.o === 'string' ? h.o.slice(0, 24) : ''
      }
      if (!rec.k || rec.d === 0 || now - rec.d > HISTORY_KEEP_MS || seen.has(`${rec.k}|${rec.d}`)) continue
      seen.add(`${rec.k}|${rec.d}`)
      merged.push(rec)
    }
    merged.sort((a, b) => a.d - b.d)
    this.history = merged.slice(-HISTORY_MAX)

    const existing = [...this.runs.entries()]
    const restored: Array<[string, RunState]> = []
    for (const item of Array.isArray(s.runs) ? s.runs.slice(0, RUN_MAX) : []) {
      const r = asRecord(item)
      const key = typeof r.key === 'string' ? r.key.slice(0, 80) : ''
      const touchedAt = finiteNum(r.touchedAt)
      if (!key || this.runs.has(key) || touchedAt === 0 || now - touchedAt > RUN_KEEP_MS) continue
      restored.push([
        key,
        {
          edited: new Set(hashes(r.edited)),
          read: new Set(hashes(r.read)),
          tools: finiteNum(r.tools),
          test: r.test === 'pass' || r.test === 'fail' ? r.test : null,
          startedAt: finiteNum(r.startedAt),
          doneAt: finiteNum(r.doneAt),
          touchedAt,
          outcome: typeof r.outcome === 'string' ? r.outcome.slice(0, 24) : ''
        }
      ])
    }
    restored.sort((a, b) => a[1].touchedAt - b[1].touchedAt)
    this.runs.clear()
    for (const [k, v] of [...restored, ...existing]) this.runs.set(k, v)
  }

  private blank(now: number, startedAt: number): RunState {
    return { edited: new Set(), read: new Set(), tools: 0, test: null, startedAt, doneAt: 0, touchedAt: now, outcome: '' }
  }

  /** The agent's running run; a finished one is replaced (its agent started working again). */
  private begin(key: string, now: number): RunState {
    const old = this.runs.get(key)
    if (old && old.doneAt === 0) return old
    const run = this.blank(now, now)
    this.runs.delete(key)
    this.runs.set(key, run)
    if (this.runs.size > RUN_MAX) this.runs.delete(this.runs.keys().next().value as string)
    return run
  }

  /** One finished tool call (`agent.tool.after`). */
  tool(key: string, tool: string, input: unknown, output: unknown, callId: string, now: number): void {
    const run = this.begin(key, now)
    run.tools += 1
    run.touchedAt = now
    const name = tool.toLowerCase()
    const inp = asRecord(input)
    const out = asRecord(output)
    if (EDIT_TOOLS.has(name)) {
      const p = pathOf(inp.file_path ?? inp.notebook_path ?? inp.path ?? inp.filePath)
      if (p) run.edited.add(fnv(p))
    } else if (READ_TOOLS.has(name)) {
      const p = pathOf(inp.file_path ?? inp.notebook_path ?? inp.path ?? inp.filePath)
      if (p) run.read.add(fnv(p))
    }
    // Orca itself lists the files a shell command changed (e.g. sed, a formatter) in `bashEditDiff`.
    const diff = asRecord(out.bashEditDiff)
    const changed = Array.isArray(diff.changedFiles) ? diff.changedFiles : Array.isArray(diff.files) ? diff.files : []
    changed.slice(0, 200).forEach((f) => {
      // A path when Orca gives one; otherwise the entry's own content, so the same file is not counted twice.
      const p = pathOf(f)
      let same = p
      if (!same) {
        try {
          same = JSON.stringify(f) ?? ''
        } catch {
          same = ''
        }
      }
      run.edited.add(same ? fnv(same) : `${callId || run.tools}:${run.edited.size}`)
    })
    const more = typeof diff.moreFiles === 'number' && diff.moreFiles > 0 ? Math.min(diff.moreFiles, 1000) : 0
    for (let i = 0; i < more; i++) run.edited.add(`${callId || run.tools}:more:${i}`)
    // Claude Code's shell tools answer with `stdout`, `stderr` and `interrupted` (checked on a real run).
    if (SHELL_TOOLS.has(name) && typeof inp.command === 'string' && typeof out.stdout === 'string' && out.interrupted !== true) {
      const t = testResult(inp.command, out.stdout)
      if (t) run.test = t // the last test run of the run is the one that counts
    }
  }

  /** An agent's state changed (`agent.status.changed`). */
  status(key: string, state: string, outcome: string, now: number): void {
    if (state === 'working') {
      this.begin(key, now)
    } else if (state === 'done') {
      let run = this.runs.get(key)
      if (!run) {
        run = this.blank(now, 0) // only the end was seen: no start time, no counts
        this.runs.set(key, run)
      }
      if (run.doneAt === 0) {
        run.doneAt = now
        run.touchedAt = now
        run.outcome = outcome
        this.log(key, run)
      }
    }
  }

  snapshot(now: number): RunSummary[] {
    for (const [key, run] of this.runs) if (now - run.touchedAt > RUN_KEEP_MS) this.runs.delete(key)
    return [...this.runs.entries()].slice(-40).map(([key, r]) => ({
      key,
      files: r.edited.size,
      reads: r.read.size,
      tools: r.tools,
      test: r.test,
      startedAt: r.startedAt,
      doneAt: r.doneAt,
      outcome: r.outcome
    }))
  }
}

const STATE_KEY = 'state.v1'
const BOARD_KEY = 'board.v1'
const SAVE_EVERY_MS = 2000

export interface InstalledAgentInfo {
  id: string
  label: string
  isDefault: boolean
}

/** 從 `orca agent installed --json` 解析本機可用的真實 --agent ID 清單。 */
export function installedAgentsFrom(parsed: unknown): InstalledAgentInfo[] {
  const root = asRecord(parsed)
  const container = asRecord(root.result ?? root)
  const raw = Array.isArray(parsed)
    ? parsed
    : Array.isArray(container.agents)
      ? container.agents
      : Array.isArray(root.agents)
        ? root.agents
        : []
  const out: InstalledAgentInfo[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      const id = item.trim()
      if (seen.has(id)) continue
      seen.add(id)
      out.push({ id, label: id, isDefault: false })
    } else if (item && typeof item === 'object') {
      const a = item as Record<string, unknown>
      const id =
        typeof a.id === 'string' && a.id.trim()
          ? a.id.trim()
          : typeof a.agent === 'string' && a.agent.trim()
            ? a.agent.trim()
            : ''
      if (!id || seen.has(id)) continue
      seen.add(id)
      const label =
        typeof a.label === 'string' && a.label.trim()
          ? a.label.trim()
          : typeof a.displayName === 'string' && a.displayName.trim()
            ? a.displayName.trim()
            : typeof a.name === 'string' && a.name.trim()
              ? a.name.trim()
              : id
      out.push({ id, label, isDefault: a.default === true || a.isDefault === true })
    }
  }
  return out.slice(0, 30)
}

export interface ProjectInfo {
  id: string
  name: string
}

export interface AgentSessionInfo {
  sessionId: string
  terminalId: string | null
  title: string
  agent: string
  workspaceId: string | null
  workspaceName: string | null
  state: string
  kind: 'chat' | 'terminal'
}

/** 從 `orca agent list --json` 解析既有對話與終端機清單（供標題下拉選單續聊用）。 */
export function agentSessionsFrom(parsed: unknown): AgentSessionInfo[] {
  const root = asRecord(parsed)
  const container = asRecord(root.result ?? root)
  const raw = Array.isArray(parsed)
    ? parsed
    : Array.isArray(container.agents)
      ? container.agents
      : Array.isArray(root.agents)
        ? root.agents
        : Array.isArray(container.sessions)
          ? container.sessions
          : []
  const out: AgentSessionInfo[] = []
  const seen = new Set<string>()
  const str = (obj: Record<string, unknown>, ...keys: string[]): string => {
    for (const k of keys) {
      if (typeof obj[k] === 'string' && (obj[k] as string).trim()) return (obj[k] as string).trim()
    }
    return ''
  }
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    const sessionId = str(a, 'sessionId', 'orcaSessionId', 'id')
    const terminalId = str(a, 'terminalId', 'terminalHandle') || null
    const key = sessionId || terminalId
    if (!key || seen.has(key)) continue
    seen.add(key)
    const ws = asRecord(a.workspace ?? a.worktree)
    const title = str(a, 'title', 'name') || str(asRecord(a.task), 'title') || str(a, 'agent') || key
    const kindRaw = str(a, 'surface', 'kind', 'type').toLowerCase()
    const kind: 'chat' | 'terminal' = kindRaw === 'terminal' || (!sessionId && !!terminalId) ? 'terminal' : 'chat'
    out.push({
      sessionId,
      terminalId,
      title: title.slice(0, 120),
      agent: str(a, 'agent', 'agentId') || 'agent',
      workspaceId: str(a, 'workspaceId') || str(ws, 'id', 'workspaceId') || null,
      workspaceName: str(a, 'workspaceName') || str(ws, 'name', 'displayName') || null,
      state: str(a, 'state') || 'done',
      kind
    })
  }
  return out.slice(0, 60)
}

/** 從 `orca project list --json` 解析專案清單。 */
export function projectsFrom(parsed: unknown): ProjectInfo[] {
  const root = asRecord(parsed)
  const container = asRecord(root.result ?? root)
  const raw = Array.isArray(parsed)
    ? parsed
    : Array.isArray(container.projects)
      ? container.projects
      : Array.isArray(root.projects)
        ? root.projects
        : []
  const out: ProjectInfo[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      const name = item.trim()
      if (seen.has(name)) continue
      seen.add(name)
      out.push({ id: name, name })
    } else if (item && typeof item === 'object') {
      const p = item as Record<string, unknown>
      const id =
        typeof p.id === 'string' && p.id.trim()
          ? p.id.trim()
          : typeof p.projectId === 'string' && p.projectId.trim()
            ? p.projectId.trim()
            : ''
      const name =
        typeof p.name === 'string' && p.name.trim()
          ? p.name.trim()
          : typeof p.displayName === 'string' && p.displayName.trim()
            ? p.displayName.trim()
            : id
      const key = id || name
      if (!key || seen.has(key)) continue
      seen.add(key)
      out.push({ id: key, name: name || key })
    }
  }
  return out.slice(0, 60)
}

/** 過濾控制字元並拒絕以 `-` 開頭的字串，防止 CLI 旗標注入 (Flag Injection)。 */
function safeCliValue(raw: string, field: string): string {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (cleaned.startsWith('-')) fail('invalid_params', `${field} cannot start with '-'`)
  return cleaned
}

/** 驗證 Worktree selector 安全性：禁止空值、current/active 別名或含路徑遍歷 (`..`)。 */
function isSafeWorktreeSelector(selector: string): boolean {
  const s = selector.trim()
  if (!s || s.startsWith('-')) return false
  const lower = s.toLowerCase()
  if (lower === 'current' || lower === 'active') return false
  if (lower.startsWith('path:') && /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(s.slice(5))) return false
  return true
}

/** 將常見簡稱正規化為 Orca CLI 接受的 agent ID（例如 agy -> antigravity）。 */
function normalizeCliAgentId(agent: string): string {
  const s = agent.trim().toLowerCase()
  if (s === 'agy') return 'antigravity'
  return s || 'claude'
}

/** 從 `orca agent models --agent <id> --json` 輸出解析可用模型與 effort 清單。 */
export function modelsFrom(parsed: unknown): { models: string[]; efforts: string[] } {
  const root = asRecord(parsed)
  const container = asRecord(root.result ?? root)
  const rawModels = Array.isArray(parsed)
    ? parsed
    : Array.isArray(container.models)
      ? container.models
      : Array.isArray(root.models)
        ? root.models
        : []
  const models: string[] = []
  const efforts = new Set<string>()
  for (const item of rawModels) {
    if (typeof item === 'string' && item.trim()) {
      if (!models.includes(item.trim())) models.push(item.trim())
    } else if (item && typeof item === 'object') {
      const m = item as Record<string, unknown>
      const id =
        typeof m.id === 'string' && m.id.trim()
          ? m.id.trim()
          : typeof m.model === 'string' && m.model.trim()
            ? m.model.trim()
            : typeof m.name === 'string' && m.name.trim()
              ? m.name.trim()
              : ''
      if (id && !models.includes(id)) models.push(id)
      const ef = m.efforts ?? m.reasoningEfforts
      if (Array.isArray(ef)) {
        for (const e of ef) if (typeof e === 'string' && e.trim()) efforts.add(e.trim().toLowerCase())
      }
    }
  }
  const topEfforts = container.efforts ?? root.efforts
  if (Array.isArray(topEfforts)) {
    for (const e of topEfforts) if (typeof e === 'string' && e.trim()) efforts.add(e.trim().toLowerCase())
  }
  return { models: models.slice(0, 40), efforts: [...efforts].slice(0, 12) }
}

/** 從 CLI 或 Host 回傳擷取 workspaceId / branch / terminalId / sessionId。 */
function extractDispatchResult(raw: unknown): {
  workspaceId: string | null
  workspaceName: string | null
  branch: string | null
  terminalId: string | null
  sessionId: string | null
} {
  const root = asRecord(raw)
  const res = asRecord(root.result ?? root)
  const ws = asRecord(res.workspace ?? res.worktree ?? res)
  const agent = asRecord(res.agent ?? res.terminal ?? res)
  const launch = asRecord(res.launch)
  const outcome = asRecord(launch.outcome ?? res.outcome)
  const str = (obj: Record<string, unknown>, ...keys: string[]): string | null => {
    for (const k of keys) {
      if (typeof obj[k] === 'string' && (obj[k] as string).trim()) return (obj[k] as string).trim()
    }
    return null
  }
  const outcomeKind = str(outcome, 'kind')
  const outcomeHandle = str(outcome, 'handle')
  return {
    workspaceId: str(res, 'workspaceId') ?? str(ws, 'workspaceId', 'id'),
    workspaceName: str(ws, 'name', 'displayName') ?? str(res, 'name'),
    branch: str(ws, 'branch') ?? str(res, 'branch'),
    terminalId:
      str(res, 'terminalId', 'agentTerminalHandle') ??
      str(agent, 'terminalId', 'id') ??
      (outcomeKind === 'terminal' ? outcomeHandle : null),
    sessionId:
      str(res, 'sessionId') ??
      str(agent, 'sessionId') ??
      (outcomeKind === 'chat' ? outcomeHandle : null)
  }
}

/** 將 workspaceId / workspaceName / workspaceKind 組成 `orca agent launch --worktree` 可接受的 selector 清單。 */
export function buildWorktreeSelectors(workspaceId: string, workspaceName: string, workspaceKind: string, branch: string): string[] {
  const out: string[] = []
  const add = (s: string): void => {
    if (s && !out.includes(s)) out.push(s)
  }
  if (workspaceId) {
    if (workspaceId.startsWith('id:') || workspaceId.startsWith('folder:') || workspaceId.startsWith('name:') || workspaceId.startsWith('branch:')) {
      add(workspaceId)
    } else if (workspaceKind === 'folder') {
      add(`folder:${workspaceId}`)
    } else if (workspaceId.includes('::')) {
      add(`id:${workspaceId}`)
    } else {
      add(`id:${workspaceId}`)
      add(`folder:${workspaceId}`)
    }
  }
  if (workspaceName) add(`name:${workspaceName}`)
  if (branch) add(`branch:${branch}`)
  return out
}

function describeCliError(error: unknown): string {
  const detail = (error as { detail?: string } | null)?.detail
  if (detail) {
    try {
      const parsed = JSON.parse(detail) as { error?: { code?: string; message?: string } }
      if (parsed?.error?.message) {
        return `${parsed.error.code ? `${parsed.error.code}: ` : ''}${parsed.error.message}`.slice(0, 220)
      }
    } catch {
      // ignore
    }
  }
  return String((error as Error)?.message ?? error).split('\n')[0].slice(0, 220)
}

/** Writes the pending state to storage right now (set by `activate`, used by `deactivate`). */
let flushNow: (() => Promise<void>) | null = null

export async function deactivate(): Promise<void> {
  await flushNow?.()
  flushNow = null
}

export default function activate(orca: WorkerApi): void {
  const tracker = new RunTracker()

  // --- keeping the runs across a worker restart (needs storage:own) ---------------------------------
  // Orca may stop an idle worker and reload it when a file in a development folder changes; without
  // this, the counts of a run in progress and the history would be lost each time. Only the counts
  // described at RunTracker are written (never a path, command or output), and nothing leaves the machine.
  let storage: 'loading' | 'ok' | 'off' = 'loading'
  let dirty = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const flush = async (): Promise<void> => {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (storage !== 'ok' || !dirty) return
    dirty = false
    try {
      await orca.host.call('storage.set', { key: STATE_KEY, value: tracker.exportState(Date.now()) as unknown as Json })
    } catch (error) {
      storage = 'off' // keep going from memory: the history just will not survive a restart
      orca.log(`history: could not save (${(error as CodedError).code ?? 'error'})`)
    }
  }
  flushNow = flush

  const changed = (): void => {
    dirty = true
    if (storage === 'off' || timer) return
    if (storage === 'ok') {
      timer = setTimeout(() => void flush(), SAVE_EVERY_MS)
      ;(timer as unknown as { unref?: () => void }).unref?.() // Node only: a pending save must not keep the process alive
    }
  }

  void (async () => {
    if (orca.grantedCapabilities && !orca.grantedCapabilities.includes('storage:own')) {
      storage = 'off'
      return
    }
    try {
      const res = (await orca.host.call('storage.get', { key: STATE_KEY })) as { value?: unknown } | null
      if (res && res.value != null) tracker.restore(res.value, Date.now())
      storage = 'ok'
      if (dirty) changed() // events that arrived while loading
    } catch (error) {
      storage = 'off'
      orca.log(`history: storage is not available (${(error as CodedError).code ?? 'error'})`)
    }
  })()

  // Every finished tool call of an agent running in an Orca terminal. Observe only; it never throws.
  orca.hooks.on('agent.tool.after', (event) => {
    try {
      const e = asRecord(event)
      if (typeof e.terminalId !== 'string' || !e.terminalId) return
      tracker.tool(e.terminalId, String(e.tool ?? ''), e.input, e.output, typeof e.callId === 'string' ? e.callId : '', Date.now())
      changed()
    } catch {
      // a surprise in the payload must never disturb the agent
    }
  })

  // Start and end of each agent run (all agents, chats included).
  orca.events.on('agent.status.changed', (payload) => {
    try {
      const e = asRecord(payload)
      const key = typeof e.terminalId === 'string' && e.terminalId ? e.terminalId : typeof e.sessionId === 'string' ? e.sessionId : ''
      if (!key) return
      const main = asRecord(e.mainAgent)
      const state = typeof main.state === 'string' ? main.state : String(e.state ?? '')
      tracker.status(key, state, typeof main.outcome === 'string' ? main.outcome : '', Date.now())
      changed()
    } catch {
      // ignore
    }
  })

  // Approved task dispatches update exactly one card by taskId. No title matching or fallback status.
  orca.events.on('task.dispatched', (payload) => {
    void (async () => {
      try {
        if (orca.grantedCapabilities && !orca.grantedCapabilities.includes('storage:own')) {
          orca.log('task.dispatched: missing capability: storage:own')
          return
        }
        const parsed = parseTaskDispatched(payload)
        if (!parsed.ok) {
          orca.log(`task.dispatched: ${parsed.error}`)
          return
        }
        const res = (await orca.host.call('storage.get', { key: BOARD_KEY })) as { value?: unknown } | null
        const updated = upsertTaskDispatchedState(res?.value ?? null, parsed.value)
        await orca.host.call('storage.set', { key: BOARD_KEY, value: updated.state as Json })
      } catch (error) {
        orca.log(`task.dispatched failed: ${(error as CodedError).code ?? 'error'}: ${(error as Error).message ?? ''}`)
      }
    })()
  })

  // What each agent's latest run did, for the message above its character. Counts only.
  orca.panels.handle('pixel.runs', () => ({ runs: tracker.snapshot(Date.now()), now: Date.now() }))

  // The finished runs (counts and times, newest last) for the profile card and the day's summary.
  // `persisted` says whether they survive a restart of this worker (they need storage:own).
  orca.panels.handle('pixel.history', () => ({ records: tracker.records(200), persisted: storage === 'ok', now: Date.now() }))

  // Plan limits (percent used and reset time of the 5-hour and weekly windows), as Orca's own
  // Usage panel shows them. Reported in-band as `available: false` + a reason when they cannot be read.
  orca.panels.handle('pixel.limits', async () => {
    let raw: string
    try {
      raw = await cli.run(['account', 'list', '--json'])
    } catch (error) {
      // Log why, never what: the CLI's own error code and message, and nothing from a successful answer.
      let why = String((error as Error).message ?? error).split('\n')[0].slice(0, 160)
      try {
        const e = (JSON.parse((error as { detail?: string }).detail ?? '') as { error?: { code?: unknown; message?: unknown } }).error
        if (e && typeof e.message === 'string') why = `${typeof e.code === 'string' ? e.code : 'error'}: ${e.message.slice(0, 200)}`
      } catch {
        // not JSON: keep the first line above
      }
      orca.log(`limits: ${why}`)
      return { available: false, reason: (error as CodedError).code === 'ENOENT' ? 'cli_not_found' : 'cli_failed' }
    }
    let providers: ProviderLimits[] | null = null
    try {
      providers = limitsFrom(JSON.parse(raw))
    } catch {
      providers = null
    }
    if (providers === null) return { available: false, reason: 'unreadable' }
    return { available: true, providers, at: Date.now() }
  })

  // List the workspaces (including bot folders) so the panel can read each one's agents.
  // `workspace.list` is worker-only. Only what the panel needs is returned: no paths.
  orca.panels.handle('pixel.listWorkspaces', async () => {
    const list = (await orca.host.call('workspace.list', {})) as {
      workspaces: Array<{ id: string; name: string; kind: string; branch: string | null; project?: string | null }>
    }
    return {
      workspaces: list.workspaces.slice(0, 40).map((w) => ({ id: w.id, name: w.name, kind: w.kind, branch: w.branch, project: w.project ?? null }))
    }
  })

  // Tokens used, from Orca's Agent Session History (`agent.listSessions`, worker-only, needs
  // history:read). Only sums leave this worker: no titles, no workspaces, no paths. A session's
  // whole token count is counted in the period of its last activity, and Orca does not expose
  // plan limits, remaining quota or reset times, so none of those are reported.
  orca.panels.handle('pixel.usage', async () => {
    type Session = { agent: string | null; updatedAt: number; totalTokens: number; running: boolean }
    // 200 is the most Orca returns per call (a bigger limit is refused as invalid_params).
    const res = (await orca.host.call('agent.listSessions', { limit: 200 })) as { sessions: Session[]; truncated: boolean }
    const now = Date.now()
    const midnight = new Date(now)
    midnight.setHours(0, 0, 0, 0)
    const startOfToday = midnight.getTime()
    const weekAgo = now - 7 * 24 * 3600 * 1000
    const kinds = new Map<string, { agent: string; today: number; week: number; sessions: number; running: number }>()
    let today = 0
    let week = 0
    let sessions = 0
    let oldest = now
    for (const s of res.sessions) {
      // Orca reports epoch milliseconds; tolerate seconds.
      const at = s.updatedAt < 1e11 ? s.updatedAt * 1000 : s.updatedAt
      oldest = Math.min(oldest, at)
      const inToday = s.running || at >= startOfToday
      const inWeek = inToday || at >= weekAgo
      if (!inWeek) continue
      const tokens = Number.isFinite(s.totalTokens) && s.totalTokens > 0 ? s.totalTokens : 0
      const name = (s.agent ?? '').trim().toLowerCase() || 'agent'
      const k = kinds.get(name) ?? { agent: name, today: 0, week: 0, sessions: 0, running: 0 }
      k.week += tokens
      k.sessions += 1
      week += tokens
      sessions += 1
      if (inToday) {
        k.today += tokens
        today += tokens
      }
      if (s.running) k.running += 1
      kinds.set(name, k)
    }
    return {
      today,
      week,
      sessions,
      kinds: [...kinds.values()].sort((a, b) => b.week - a.week).slice(0, 8),
      // Sessions come newest first: if the list was cut inside the 7-day window the sums are incomplete.
      partial: res.truncated && oldest >= weekAgo,
      at: now
    }
  })

  // Show the terminal an agent runs in (also brings its workspace forward).
  orca.panels.handle('pixel.focusTerminal', async (input) => {
    const terminalId = text(input, 'terminalId')
    if (!terminalId) fail('invalid_params', 'terminalId is required')
    const res = (await orca.host.call('terminal.focus', { terminalId })) as { focused: boolean }
    orca.log(`focus terminal ${terminalId}: ${res.focused ? 'ok' : 'not moved'}`)
    return { focused: res.focused }
  })

  // Show a workspace, as clicking it in the sidebar does. The panel passes the id Orca gave for
  // the focused workspace; if Orca does not know that id for `workspace.open`, fall back to
  // matching the workspace list by name/branch rather than guessing.
  orca.panels.handle('pixel.openWorkspace', async (input) => {
    const workspaceId = text(input, 'workspaceId')
    const name = text(input, 'name')
    const branch = text(input, 'branch')
    if (!workspaceId && !name) fail('invalid_params', 'workspaceId or name is required')

    if (workspaceId) {
      try {
        await orca.host.call('workspace.open', { workspaceId })
        return { opened: true }
      } catch (error) {
        const code = (error as CodedError).code
        if (code !== 'invalid_params' && code !== 'action_failed') throw error
      }
    }
    const list = (await orca.host.call('workspace.list', {})) as {
      workspaces: Array<{ id: string; name: string; branch: string | null }>
    }
    const match = list.workspaces.find((w) => w.id === workspaceId) ?? list.workspaces.find((w) => w.name === name && (!branch || w.branch === branch))
    if (!match) fail('action_failed', 'Orca could not find that workspace')
    await orca.host.call('workspace.open', { workspaceId: match.id })
    return { opened: true }
  })

  // --- 任務白板：持久化 (board.v1)、模型讀取、Worktree 預建與雙軌派工 ---

  orca.panels.handle('pixel.board.get', async () => {
    if (orca.grantedCapabilities && !orca.grantedCapabilities.includes('storage:own')) {
      return { state: null, persisted: false }
    }
    try {
      const res = (await orca.host.call('storage.get', { key: BOARD_KEY })) as { value?: unknown } | null
      return { state: res?.value ?? null, persisted: true }
    } catch (error) {
      orca.log(`board.get failed (${(error as CodedError).code ?? 'error'})`)
      return { state: null, persisted: false }
    }
  })

  orca.panels.handle('pixel.board.set', async (input) => {
    if (orca.grantedCapabilities && !orca.grantedCapabilities.includes('storage:own')) {
      return { saved: false }
    }
    const payload = asRecord(input)
    if (!payload.state || typeof payload.state !== 'object') fail('invalid_params', 'state is required')
    try {
      await orca.host.call('storage.set', { key: BOARD_KEY, value: payload.state as Json })
      return { saved: true }
    } catch (error) {
      orca.log(`board.set failed (${(error as CodedError).code ?? 'error'})`)
      return { saved: false }
    }
  })

  orca.panels.handle('pixel.listSessions', async (input) => {
    const workspaceId = text(input, 'workspaceId').trim()
    const workspaceName = text(input, 'workspaceName').trim()
    const workspaceKind = text(input, 'workspaceKind').trim()
    const branch = text(input, 'branch').trim()
    const selectors = buildWorktreeSelectors(workspaceId, workspaceName, workspaceKind, branch)
    if (selectors.length > 0) {
      for (const selector of selectors) {
        try {
          const raw = await cli.run(['agent', 'list', '--worktree', selector, '--json'], 10000)
          return { available: true, sessions: agentSessionsFrom(JSON.parse(raw)) }
        } catch {
          // 試下一個 selector
        }
      }
    }
    try {
      const raw = await cli.run(['agent', 'list', '--json'], 10000)
      return { available: true, sessions: agentSessionsFrom(JSON.parse(raw)) }
    } catch (error) {
      orca.log(`listSessions failed: ${describeCliError(error)}`)
      return { available: false, sessions: [] }
    }
  })

  orca.panels.handle('pixel.listProjects', async () => {
    try {
      const raw = await cli.run(['project', 'list', '--json'], 10000)
      const projects = projectsFrom(JSON.parse(raw))
      if (projects.length > 0) return { available: true, projects }
    } catch (error) {
      orca.log(`listProjects CLI fallback: ${describeCliError(error)}`)
    }
    try {
      const list = (await orca.host.call('workspace.list', {})) as {
        workspaces: Array<{ project?: string | null }>
      }
      const seen = new Set<string>()
      const projects: ProjectInfo[] = []
      for (const w of list.workspaces) {
        const p = typeof w.project === 'string' ? w.project.trim() : ''
        if (!p || seen.has(p)) continue
        seen.add(p)
        projects.push({ id: p, name: p })
      }
      return { available: projects.length > 0, projects }
    } catch {
      return { available: false, projects: [] }
    }
  })

  orca.panels.handle('pixel.listAgents', async () => {
    try {
      const raw = await cli.run(['agent', 'installed', '--json'], 10000)
      const agents = installedAgentsFrom(JSON.parse(raw))
      return { available: agents.length > 0, agents }
    } catch (error) {
      const reason = describeCliError(error)
      orca.log(`listAgents failed: ${reason}`)
      return { available: false, agents: [], reason }
    }
  })

  orca.panels.handle('pixel.listModels', async (input) => {
    const agent = safeCliValue(normalizeCliAgentId(text(input, 'agent')), 'agent')
    if (!agent) fail('invalid_params', 'agent is required')
    try {
      // 首次查詢模型時 Orca 可能會等 provider 回報目錄，逾時設為 20 秒
      const raw = await cli.run(['agent', 'models', '--agent', agent, '--json'], 20000)
      const parsed = JSON.parse(raw)
      const { models, efforts } = modelsFrom(parsed)
      return { available: models.length > 0, models, efforts }
    } catch (error) {
      const reason = describeCliError(error)
      orca.log(`listModels(${agent}) failed: ${reason}`)
      return { available: false, models: [], efforts: [], reason }
    }
  })

  async function resolveProject(preferred: string): Promise<string> {
    if (preferred) return preferred
    try {
      const list = (await orca.host.call('workspace.list', {})) as {
        workspaces: Array<{ project?: string | null; kind?: string }>
      }
      const withProject = list.workspaces.find((w) => typeof w.project === 'string' && w.project.trim().length > 0)
      return withProject?.project?.trim() ?? ''
    } catch {
      return ''
    }
  }

  // 步驟 A：卡片拖入 ready 後，在背景預先建立獨立 git worktree 與分支
  orca.panels.handle('pixel.board.prepareWorktree', async (input) => {
    const name = safeCliValue(text(input, 'name'), 'name')
    if (!name) fail('invalid_params', 'name is required')
    const project = safeCliValue(await resolveProject(text(input, 'project').trim()), 'project')

    // 先嘗試透過 Orca CLI 建立 worktree，失敗則 fallback 至 host workspace.create
    try {
      const args = ['worktree', 'create', '--name', name]
      if (project) args.push('--project', project)
      args.push('--json')
      const raw = await cli.run(args, 20000)
      const parsed = JSON.parse(raw)
      const info = extractDispatchResult(parsed)
      return { ...info, workspaceName: info.workspaceName ?? name, method: 'cli' }
    } catch (cliErr) {
      orca.log(`prepareWorktree CLI fallback: ${String((cliErr as Error).message ?? cliErr).slice(0, 160)}`)
      const params: Record<string, unknown> = { name }
      if (project) params.project = project
      const res = await orca.host.call('workspace.create', params)
      const info = extractDispatchResult(res)
      return { ...info, workspaceName: info.workspaceName ?? name, method: 'host' }
    }
  })

  // 步驟 B：小人走回座位後啟動 CLI Agent（優先使用 Orca CLI 正確語法，失敗自動 Fallback 至 Host API）
  orca.panels.handle('pixel.board.launchAgent', async (input) => {
    const agent = safeCliValue(normalizeCliAgentId(text(input, 'agent')), 'agent')
    const prompt = text(input, 'prompt').replace(/\u0000/g, '').trim()
    const model = safeCliValue(text(input, 'model'), 'model')
    // Orca CLI 規定 --effort 必須搭配 --model
    const effort = model ? safeCliValue(text(input, 'effort'), 'effort') : ''
    const name = safeCliValue(text(input, 'name'), 'name')
    let workspaceId = safeCliValue(text(input, 'workspaceId'), 'workspaceId')
    const workspaceName = safeCliValue(text(input, 'workspaceName'), 'workspaceName')
    const workspaceKind = safeCliValue(text(input, 'workspaceKind'), 'workspaceKind')
    const branch = safeCliValue(text(input, 'branch'), 'branch')
    const project = safeCliValue(await resolveProject(text(input, 'project').trim()), 'project')
    const targetSessionId = safeCliValue(text(input, 'targetSessionId'), 'targetSessionId')
    const surfaceRaw = text(input, 'surface').trim().toLowerCase()
    const surface = surfaceRaw === 'chat' || surfaceRaw === 'terminal' ? surfaceRaw : ''

    // 情境 0：指定延續既有對話（標題下拉框選取既有 Chat Session）→ 使用 `orca agent send`
    if (targetSessionId && prompt) {
      try {
        const raw = await cli.run(['agent', 'send', '--id', targetSessionId, '--text', prompt, '--json'], 25000)
        const info = extractDispatchResult(JSON.parse(raw))
        return {
          workspaceId: info.workspaceId ?? (workspaceId || null),
          workspaceName: info.workspaceName ?? (workspaceName || null),
          branch: info.branch ?? (branch || null),
          terminalId: info.terminalId,
          sessionId: info.sessionId ?? targetSessionId,
          method: 'cli:send'
        }
      } catch (sendErr) {
        orca.log(`launchAgent agent send (${targetSessionId}) failed: ${describeCliError(sendErr)}`)
        // 若不是 chat session（例如 terminal）或已失效，繼續嘗試在該 worktree 開新對話
      }
    }

    // 情境 1：尚未建立 Worktree（一次建立並啟動 Agent）
    if (!workspaceId && !workspaceName) {
      const wtName = name || `task-${Date.now().toString(36)}`
      try {
        const args = ['worktree', 'create', '--name', wtName]
        if (project) args.push('--project', project)
        args.push('--agent', agent)
        if (model) args.push('--model', model)
        if (effort) args.push('--effort', effort)
        if (surface) args.push('--surface', surface)
        if (prompt) args.push('--prompt', prompt)
        args.push('--activate', '--json')
        const raw = await cli.run(args, 28000)
        const info = extractDispatchResult(JSON.parse(raw))
        return { ...info, workspaceName: info.workspaceName ?? wtName, method: 'cli:worktree' }
      } catch (cliErr) {
        orca.log(`launchAgent cli worktree fallback: ${describeCliError(cliErr)}`)
      }
      // Fallback：透過 host workspace.create + agent.launch
      const wsParams: Record<string, unknown> = { name: wtName }
      if (project) wsParams.project = project
      const wsRes = await orca.host.call('workspace.create', wsParams)
      const wsInfo = extractDispatchResult(wsRes)
      workspaceId = wsInfo.workspaceId ?? ''
      if (!workspaceId) fail('action_failed', 'Could not create workspace for task')
      const launchParams: Record<string, unknown> = { workspaceId, agent, prompt }
      if (model) launchParams.model = model
      if (effort) launchParams.effort = effort
      const launchRes = await orca.host.call('agent.launch', launchParams)
      const launchInfo = extractDispatchResult(launchRes)
      return {
        workspaceId,
        workspaceName: wsInfo.workspaceName ?? wtName,
        branch: wsInfo.branch ?? launchInfo.branch,
        terminalId: launchInfo.terminalId,
        sessionId: launchInfo.sessionId,
        method: 'host:fallback'
      }
    }

    // 情境 2：已有 Worktree（步驟 A 預建或指定延續既有工作樹）
    // 正確 CLI 參數為 `orca agent launch --agent <id> --worktree <selector> --prompt <text> --json`
    const selectors = buildWorktreeSelectors(workspaceId, workspaceName, workspaceKind, branch)
    let lastCliErr: unknown = null
    for (const selector of selectors) {
      try {
        const args = ['agent', 'launch', '--agent', agent, '--worktree', selector]
        if (model) args.push('--model', model)
        if (effort) args.push('--effort', effort)
        if (surface) args.push('--surface', surface)
        if (prompt) args.push('--prompt', prompt)
        args.push('--focus', '--json')
        const raw = await cli.run(args, 25000)
        const info = extractDispatchResult(JSON.parse(raw))
        return {
          ...info,
          workspaceId: info.workspaceId ?? (workspaceId || null),
          workspaceName: info.workspaceName ?? (workspaceName || null),
          branch: info.branch ?? (branch || null),
          method: 'cli:agent'
        }
      } catch (cliErr) {
        lastCliErr = cliErr
        orca.log(`launchAgent cli (${selector}) failed: ${describeCliError(cliErr)}`)
      }
    }

    // Fallback：改走 host agent.launch
    try {
      const launchParams: Record<string, unknown> = { workspaceId, agent, prompt }
      if (model) launchParams.model = model
      if (effort) launchParams.effort = effort
      const launchRes = await orca.host.call('agent.launch', launchParams)
      const info = extractDispatchResult(launchRes)
      return {
        ...info,
        workspaceId: info.workspaceId ?? (workspaceId || null),
        workspaceName: info.workspaceName ?? (workspaceName || null),
        branch: info.branch ?? (branch || null),
        method: 'host:agent'
      }
    } catch (hostErr) {
      const why = lastCliErr ? `${describeCliError(lastCliErr)} / host: ${describeCliError(hostErr)}` : describeCliError(hostErr)
      fail('action_failed', why)
    }
  })

  // 執行中追加補充指令：`orca agent send --id <sessionId> --text <text> --now --json`
  orca.panels.handle('pixel.board.sendInstruction', async (input) => {
    const sessionId = safeCliValue(text(input, 'sessionId'), 'sessionId')
    const instruction = text(input, 'text').replace(/\u0000/g, '').trim()
    if (!sessionId) fail('invalid_params', '此任務尚無可傳送的 Chat Session ID（終端機 Agent 請直接聚焦終端機輸入）')
    if (!instruction) fail('invalid_params', '補充指令不可為空')
    try {
      const raw = await cli.run(['agent', 'send', '--id', sessionId, '--text', instruction, '--now', '--json'], 25000)
      const info = extractDispatchResult(JSON.parse(raw))
      return { sent: true, sessionId: info.sessionId ?? sessionId }
    } catch (error) {
      fail('action_failed', describeCliError(error))
    }
  })

  // 取消 / 終止任務：可選擇清理或保留 Orca 管理的 Worktree（絕不直接操作檔案系統路徑）
  orca.panels.handle('pixel.board.cancelTask', async (input) => {
    const payload = asRecord(input)
    const removeWorktree = payload.removeWorktree === true
    if (!removeWorktree) return { cancelled: true, worktreeRemoved: false }

    const workspaceId = safeCliValue(text(input, 'workspaceId'), 'workspaceId')
    const workspaceName = safeCliValue(text(input, 'workspaceName'), 'workspaceName')
    const workspaceKind = safeCliValue(text(input, 'workspaceKind'), 'workspaceKind')
    const branch = safeCliValue(text(input, 'branch'), 'branch')
    const selectors = buildWorktreeSelectors(workspaceId, workspaceName, workspaceKind, branch).filter(isSafeWorktreeSelector)
    if (selectors.length === 0) return { cancelled: true, worktreeRemoved: false }

    let lastErr: unknown = null
    for (const selector of selectors) {
      try {
        await cli.run(['worktree', 'rm', '--worktree', selector, '--force', '--json'], 20000)
        return { cancelled: true, worktreeRemoved: true, selector }
      } catch (err) {
        lastErr = err
      }
    }
    fail('action_failed', `無法移除 Worktree：${describeCliError(lastErr)}`)
  })
}

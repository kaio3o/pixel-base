// Pixel Base - panel entry point.
// Phase 3: isometric office + animated characters driven by simulated (demo) agents.

import { NeedsChip } from './attention'
import {
  agentLabel,
  buildFinalPrompt,
  emptyBoard,
  getBlockingDeps,
  parseWorkspaceCreated,
  sanitizeBoardState,
  slugifyWorktreeName,
  syncCardWithOrca,
  syncWorkspaceCardWithOrca,
  upsertWorkspaceCreatedCard
} from './board'
import type { BoardCard, BoardState, ReviewStatus } from './board'
import { BoardOverlay } from './board-ui'
import { bubbleFor, drawBubble, drawCharacter, LOOKS, STATUS_COLOR } from './character'
import { DemoDirector } from './demo'
import { Docks } from './docks'
import type { AgentRow, WorkspaceRow } from './docks'
import { AgentFeed, pushActivity } from './feed'
import type { HostLike, WorkspaceInfo } from './feed'
import { demoHistory, describeRun, loadHistory, recentFor, summarize, summaryText } from './history'
import type { HistoryData } from './history'
import { needsYou } from './needs'
import type { NeedRow, NeedSource } from './needs'
import { loadRuns, noteFor } from './notes'
import type { RunInfo } from './notes'
import { DEMO_USAGE, demoLimits, loadLimits, loadUsage } from './usage'
import type { LimitsData, LimitsState, UsageData, UsageState } from './usage'
import { NavGrid } from './nav'
import { DESKS, HANGOUTS, roomAt } from './rooms'
import { buildOffice } from './scene'
import { Sim } from './sim'
import { Viewport } from './viewport'
import { World } from './world'

const BG = '#141821'

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id)
  if (!node) throw new Error(`missing #${id}`)
  return node as T
}

const stage = el<HTMLDivElement>('stage')
const canvas = el<HTMLCanvasElement>('view')
const zoomLabel = el<HTMLSpanElement>('zoom')
const statusText = el<HTMLSpanElement>('statusText')
const statusDot = el<HTMLElement>('statusDot')
const ctx = canvas.getContext('2d')
if (!ctx) throw new Error('2D canvas is not available')

const office = buildOffice()
const nav = new NavGrid(office.solids)
const sim = new Sim(nav, DESKS, HANGOUTS)
const world = new World(office, sim)
const demo = new DemoDirector(sim)
const view = new Viewport(office.width, office.height)

// --- drawing ---------------------------------------------------------------------------------

let drawQueued = false
function requestDraw(): void {
  if (drawQueued) return
  drawQueued = true
  requestAnimationFrame(() => {
    drawQueued = false
    draw()
  })
}

function draw(): void {
  const c = ctx as CanvasRenderingContext2D
  const dpr = window.devicePixelRatio || 1
  const w = Math.max(1, Math.round(view.vw * dpr))
  const h = Math.max(1, Math.round(view.vh * dpr))
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  c.setTransform(dpr, 0, 0, dpr, 0, 0)
  c.fillStyle = BG
  c.fillRect(0, 0, view.vw, view.vh)
  // Hard pixels when magnified, smooth resampling when shrunk below 1x.
  c.imageSmoothingEnabled = view.zoom < 1
  c.imageSmoothingQuality = 'high'
  c.drawImage(world.canvas, view.originX(), view.originY(), office.width * view.zoom, office.height * view.zoom)
  zoomLabel.textContent = `${Math.round(view.zoom * 100)}%`
  placeNotes()
}

// --- animation loop (runs only while there are characters and the panel is visible) -----------

const FRAME_MS = 50 // 20 fps is plenty for pixel art
const SYNC_MS = 250 // how often live statuses are re-derived (done -> completed -> celebrating -> idle)
let rafId = 0
let lastNow = 0
let lastCompose = 0
let lastSync = 0
let dirty = true

function loop(now: number): void {
  rafId = 0
  const dt = Math.min(0.1, Math.max(0, (now - lastNow) / 1000))
  lastNow = now
  const active = sim.chars.size > 0 && !document.hidden
  if (active) {
    if (demoOn) demo.update(dt)
    else if (now - lastSync >= SYNC_MS) {
      lastSync = now
      syncLive()
    }
    sim.update(dt)
  }
  if (dirty || (active && now - lastCompose >= FRAME_MS)) {
    const forced = dirty
    dirty = false
    lastCompose = now
    world.compose()
    refreshCard()
    refreshDocks(forced)
    refreshNotes()
    draw()
  }
  if (active) rafId = requestAnimationFrame(loop)
}

function kick(): void {
  dirty = true
  if (!rafId) {
    lastNow = performance.now()
    rafId = requestAnimationFrame(loop)
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) kick()
})

/** True until the user pans or zooms: then resizing and folding docks re-fit the office. */
let autoFit = true
let docksReady = false

function resize(): void {
  const rect = stage.getBoundingClientRect()
  // A hidden or not yet laid out panel has no size: wait for a real one instead of fitting to nothing.
  if (rect.width < 8 || rect.height < 8) return
  const first = view.vw === 1 && view.vh === 1
  view.resize(rect.width, rect.height)
  if (first) view.fit()
  else if (autoFit && docksReady) applyInsets()
  requestDraw()
}
new ResizeObserver(resize).observe(stage)
resize()

// --- camera interaction ----------------------------------------------------------------------

let drag: { id: number; x: number; y: number; startX: number; startY: number; moved: boolean } | null = null

canvas.addEventListener('pointerdown', (e) => {
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false }
  canvas.setPointerCapture(e.pointerId)
})
canvas.addEventListener('pointermove', (e) => {
  if (!drag || drag.id !== e.pointerId) {
    // 滑鼠懸停在牆面白板時顯示指標與高光
    const rect = canvas.getBoundingClientRect()
    const wx = (e.clientX - rect.left - view.originX()) / view.zoom
    const wy = (e.clientY - rect.top - view.originY()) / view.zoom
    const overWb = !world.hitTest(wx, wy) && world.hitTestWhiteboard(wx, wy)
    if (overWb !== world.whiteboardHover) {
      world.whiteboardHover = overWb
      canvas.classList.toggle('pointer', overWb)
      kick()
    }
    return
  }
  if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) {
    drag.moved = true
    canvas.classList.add('drag')
  }
  if (!drag.moved) return
  autoFit = false
  view.panBy(e.clientX - drag.x, e.clientY - drag.y)
  drag.x = e.clientX
  drag.y = e.clientY
  requestDraw()
})
canvas.addEventListener('pointerup', (e) => {
  if (!drag || drag.id !== e.pointerId) return
  const wasClick = !drag.moved
  drag = null
  canvas.classList.remove('drag')
  if (wasClick) {
    const rect = canvas.getBoundingClientRect()
    const wx = (e.clientX - rect.left - view.originX()) / view.zoom
    const wy = (e.clientY - rect.top - view.originY()) / view.zoom
    const hitChar = world.hitTest(wx, wy)
    if (hitChar) {
      select(hitChar)
    } else if (world.hitTestWhiteboard(wx, wy)) {
      select(null)
      boardUi.open()
    } else {
      select(null)
    }
  }
})
canvas.addEventListener('pointercancel', () => {
  drag = null
  canvas.classList.remove('drag')
})

canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault()
    autoFit = false
    const rect = canvas.getBoundingClientRect()
    view.zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - rect.left, e.clientY - rect.top)
    requestDraw()
  },
  { passive: false }
)
/** Fit the office between the docks and keep it fitted while docks fold and the panel resizes. */
function fitView(): void {
  autoFit = true
  if (docksReady) applyInsets()
  else view.fit()
}
canvas.addEventListener('dblclick', () => {
  fitView()
  requestDraw()
})

function bind(id: string, action: () => void): void {
  el<HTMLButtonElement>(id).addEventListener('click', () => {
    action()
    requestDraw()
  })
}
bind('zin', () => {
  autoFit = false
  view.step(1)
})
bind('zout', () => {
  autoFit = false
  view.step(-1)
})
bind('fit', fitView)
bind('one', () => {
  autoFit = false
  view.actualSize()
})

window.addEventListener('keydown', (e) => {
  if (!logModal.hidden) {
    if (e.key === 'Escape') logModal.hidden = true
    return
  }
  if (boardUi.isOpen) {
    if (e.key === 'Escape') boardUi.handleEscape()
    return
  }
  if (e.key === '+' || e.key === '=') {
    autoFit = false
    view.step(1)
  } else if (e.key === '-') {
    autoFit = false
    view.step(-1)
  } else if (e.key === '0') fitView()
  else if (e.key === 'Escape') {
    if (needsChip.open) needsChip.close()
    else select(null)
  } else return
  requestDraw()
})

// --- selection & profile card ----------------------------------------------------------------

const card = el<HTMLDivElement>('card')
const avatar = el<HTMLCanvasElement>('avatar')
const cName = el<HTMLDivElement>('cname')
const cStatus = el<HTMLDivElement>('cstatus')
const cWhere = el<HTMLDivElement>('cwhere')
const cDesk = el<HTMLDivElement>('cdesk')
const cKind = el<HTMLDivElement>('ckind')
const cTask = el<HTMLDivElement>('ctask')
const cLook = el<HTMLSpanElement>('clook')
const cHistTitle = el<HTMLDivElement>('chistTitle')
const cHist = el<HTMLUListElement>('chist')
const avatarCtx = avatar.getContext('2d') as CanvasRenderingContext2D

const STATUS_LABEL = {
  idle: 'Idle',
  working: 'Working',
  thinking: 'Thinking',
  waiting: 'Waiting',
  blocked: 'Blocked',
  completed: 'Completed',
  celebrating: 'Celebrating',
  failed: 'Failed'
} as const

const MODE_LABEL = {
  seated: 'at desk',
  sitting: 'sitting down',
  rising: 'getting up',
  walking: 'walking',
  standing: 'standing'
} as const

function select(id: string | null): void {
  world.selectedId = id && sim.chars.has(id) ? id : null
  card.hidden = world.selectedId === null
  kick()
}

let cardKey = ''
function refreshCard(): void {
  const ch = world.selectedId ? sim.chars.get(world.selectedId) : undefined
  if (!ch) {
    card.hidden = true
    return
  }
  card.hidden = false
  const status = ch.info.status
  const d = ch.info.details
  const ageSec = d ? Math.max(0, Math.floor((Date.now() + clockOffset - d.since) / 1000)) : 0
  const recent = history ? recentFor(history.records, ch.info.id, 5) : []
  const key = `${ch.info.name}|${status}|${ch.mode}|${roomAt(ch.gx, ch.gy).id}|${ch.lookId}|${d?.task ?? ''}|${d ? ageSec : ''}|${recent.map((r) => r.d).join(',')}`
  if (key !== cardKey) {
    cardKey = key
    // The agent's last few finished runs (counts and times the worker kept; nothing else).
    const nowMs = Date.now() + clockOffset
    cHist.replaceChildren()
    for (const r of recent) {
      const line = describeRun(r, nowMs)
      const li = document.createElement('li')
      li.className = line.tone
      const at = document.createElement('span')
      at.className = 'at'
      at.textContent = line.at
      const tx = document.createElement('span')
      tx.className = 'tx'
      tx.textContent = line.text
      li.append(at, tx)
      li.title = `${line.at} · ${line.text}`
      cHist.append(li)
    }
    cHist.hidden = recent.length === 0
    cHistTitle.hidden = recent.length === 0
    cName.textContent = ch.info.name
    cStatus.textContent = STATUS_LABEL[status]
    cStatus.style.setProperty('--dot', STATUS_COLOR[status])
    cWhere.textContent = `${roomAt(ch.gx, ch.gy).name} · ${MODE_LABEL[ch.mode]}`
    cDesk.textContent = ch.desk.id.toUpperCase()
    cLook.textContent = LOOKS[ch.lookId].name
    // Facts reported by Orca itself (live mode only).
    cKind.textContent = d ? `${d.kind || 'agent'} · Orca: ${d.orcaState} for ${formatAge(ageSec)}` : 'Simulated agent'
    cTask.textContent = d?.task ? `Task: ${d.task}` : d?.title ? d.title : ''
    cTask.hidden = !cTask.textContent
    refreshActions()
  }
  avatarCtx.setTransform(1, 0, 0, 1, 0, 0)
  avatarCtx.clearRect(0, 0, avatar.width, avatar.height)
  avatarCtx.setTransform(3, 0, 0, 3, 0, 0)
  avatarCtx.imageSmoothingEnabled = false
  drawCharacter(avatarCtx, 9, 29, LOOKS[ch.lookId], { pose: 'stand', view: 'front', flip: false, t: ch.t, mood: 'none', lift: 0 })
}

// --- agent actions (Phase 5): view-only, routed through the plugin's worker ----------------------

const cActions = el<HTMLDivElement>('cactions')
const cFocus = el<HTMLButtonElement>('cfocus')
const cOpen = el<HTMLButtonElement>('copen')
const cHide = el<HTMLButtonElement>('chide')
const cMsg = el<HTMLDivElement>('cmsg')
const restoreHiddenBtn = el<HTMLButtonElement>('restoreHidden')
let msgTimer: ReturnType<typeof setTimeout> | undefined
/** 使用者主動隱藏的 Agent ID（再次變為 working 或點「恢復已隱藏的人物」時恢復）。 */
const hiddenCharIds = new Set<string>()

function refreshHiddenBtn(): void {
  const n = hiddenCharIds.size
  restoreHiddenBtn.hidden = n === 0
  if (n > 0) restoreHiddenBtn.textContent = `恢復已隱藏的人物 (${n})`
}

restoreHiddenBtn.addEventListener('click', () => {
  hiddenCharIds.clear()
  refreshHiddenBtn()
  syncLive()
  kick()
})

function showMessage(text: string, tone: 'ok' | 'error'): void {
  cMsg.textContent = text
  cMsg.dataset.tone = tone
  cMsg.hidden = false
  if (tone === 'error') recordLog('error', '終端機/工作區', text)
  clearTimeout(msgTimer)
  msgTimer = setTimeout(() => (cMsg.hidden = true), 4500)
}

/** Ask this plugin's worker to act (Orca only lets workers focus terminals / open workspaces). */
async function callWorker(name: string, input: unknown, timeoutMs = 8000): Promise<unknown> {
  if (!host) throw Object.assign(new Error('Not running inside Orca'), { code: 'unavailable' })
  if (host.plugin?.request) return host.plugin.request(name, input, { timeoutMs })
  const res = (await host.host.call('plugin.request', { name, input, timeoutMs })) as { output: unknown }
  return res.output
}

function explain(error: unknown): string {
  const e = (error ?? {}) as { code?: string; message?: string }
  switch (e.code) {
    case 'capability_denied':
    case 'consent_required':
      return 'Pixel Base 需要相關權限（workspace:write / workspace:create / agent:launch），請在 Orca 外掛設定中核准。'
    case 'unknown_method':
      return 'The Pixel Base worker is not running yet (reload the plugin).'
    case 'not_permitted':
      return 'Orca does not allow this from here.'
    case 'timeout':
      return 'Orca did not answer in time.'
    default:
      return e.message ? `Could not do that: ${e.message}` : 'Could not do that.'
  }
}

async function runAction(button: HTMLButtonElement, action: () => Promise<string>): Promise<void> {
  button.disabled = true
  try {
    showMessage(await action(), 'ok')
  } catch (error) {
    showMessage(explain(error), 'error')
  } finally {
    button.disabled = false
    refreshActions()
  }
}

cFocus.addEventListener('click', () => {
  const ch = world.selectedId ? sim.chars.get(world.selectedId) : undefined
  const terminalId = ch?.info.details?.terminalId
  if (!terminalId) return
  void runAction(cFocus, async () => {
    const res = (await callWorker('pixel.focusTerminal', { terminalId })) as { focused?: boolean }
    return res.focused === false ? 'Orca could not move to that terminal.' : 'Showing the terminal in Orca.'
  })
})

/** The workspace to open for the selected agent: its own, else the focused one. */
function targetWorkspace(): { workspaceId: string; name: string; branch: string } | null {
  const ch = world.selectedId ? sim.chars.get(world.selectedId) : undefined
  const d = ch?.info.details
  if (d?.workspaceId) return { workspaceId: d.workspaceId, name: d.workspaceName, branch: '' }
  const ctx = feed?.context
  if (ctx && (ctx.workspaceId || ctx.displayName)) return { workspaceId: ctx.workspaceId ?? '', name: ctx.displayName, branch: ctx.branch }
  return null
}

cOpen.addEventListener('click', () => {
  const target = targetWorkspace()
  if (!target) return
  void runAction(cOpen, async () => {
    await callWorker('pixel.openWorkspace', target)
    return 'Showing the workspace in Orca.'
  })
})

cHide.addEventListener('click', () => {
  const id = world.selectedId
  if (!id) return
  if (!id.startsWith('board-')) hiddenCharIds.add(id)
  sim.remove(id)
  select(null)
  refreshHiddenBtn()
  refreshDocks(true)
  kick()
})

/** Buttons only exist for real Orca agents (臨時白板小人仍可點擊移除人物). */
function refreshActions(): void {
  const ch = world.selectedId ? sim.chars.get(world.selectedId) : undefined
  if (!ch) {
    cActions.hidden = true
    return
  }
  const live = !!ch.info.details && !!host
  cActions.hidden = false
  const hasTerminal = live && !!ch.info.details?.terminalId
  cFocus.disabled = !hasTerminal
  cFocus.title = hasTerminal ? 'Show this agent’s terminal in Orca' : 'Orca did not report a terminal for this agent'
  const canOpen = live && targetWorkspace() !== null
  cOpen.disabled = !canOpen
  cOpen.title = canOpen ? 'Show this agent’s workspace in Orca' : 'Orca has not reported the workspace yet'
}

function changeLook(delta: number): void {
  if (!world.selectedId) return
  const ch = sim.chars.get(world.selectedId)
  if (ch) sim.setLook(ch.info.id, ch.lookId + delta)
  kick()
}
el<HTMLButtonElement>('lprev').addEventListener('click', () => changeLook(-1))
el<HTMLButtonElement>('lnext').addEventListener('click', () => changeLook(1))
el<HTMLButtonElement>('cclose').addEventListener('click', () => select(null))

function formatAge(sec: number): string {
  if (sec < 60) return `${sec}s`
  if (sec < 3600) return `${Math.floor(sec / 60)}m`
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`
}

// --- data sources: live Orca agents or simulated demo agents ----------------------------------

let demoOn = false
let host: HostLike | null = null
let feed: AgentFeed | null = null
/** Test hook: lets a debug session fast-forward the clock used for live status timing. */
let clockOffset = 0

// --- docks: AGENTS, USAGE, ACTIVITY ------------------------------------------------------------

let usage: UsageData | null = null
let usageState: UsageState = 'loading'
let limits: LimitsData | null = null
let limitsState: LimitsState = 'loading'
let limitsReason = ''
let usageBusy = false
let usageTimer: ReturnType<typeof setInterval> | undefined
/** What finished runs did (kept by the worker; simulated in demo mode). */
let history: HistoryData | null = null
let historyBusy = false
let lastDoneSig = ''
/** Demo only: when each simulated agent began needing the person (live agents carry Orca's own time). */
const demoNeedSince = new Map<string, { status: string; t: number }>()

const needsChip = new NeedsChip({
  select: (id) => select(id),
  focus: (row) => void focusFromNeeds(row)
})

async function focusFromNeeds(row: NeedRow): Promise<void> {
  if (!row.terminalId) return
  try {
    const res = (await callWorker('pixel.focusTerminal', { terminalId: row.terminalId })) as { focused?: boolean }
    toast(res.focused === false ? 'Orca could not move to that terminal.' : `Showing ${row.name}’s terminal in Orca.`, res.focused === false)
  } catch (error) {
    toast(explain(error), true)
  }
}

const docks = new Docks(
  {
    selectAgent: (id) => select(id),
    openWorkspace: (w) => void openWorkspaceRow(w),
    toggled: (name, open) => {
      if (name === 'usage' && open) void refreshUsage()
      applyInsets()
      kick()
    }
  },
  stage.getBoundingClientRect().width
)

/** While the camera is still "fitted", keep the office centred in the strip the docks leave free. */
function applyInsets(): void {
  const wide = view.vw >= 860 // in a narrow sidebar the docks simply float over the office
  view.insetL = wide && docks.isOpen('agents') ? 240 : 0
  view.insetR = wide && docks.isOpen('usage') ? 240 : 0
  if (autoFit) view.fit()
  requestDraw()
}
docksReady = true
applyInsets()

async function openWorkspaceRow(w: WorkspaceRow): Promise<void> {
  try {
    await callWorker('pixel.openWorkspace', { workspaceId: w.id, name: w.name, branch: w.branch ?? '' })
    toast(`Showing ${w.name} in Orca.`)
  } catch (error) {
    toast(explain(error), true)
  }
}

/** Plan limits and token usage, read through the plugin worker (demo mode shows labelled, simulated numbers). */
async function refreshUsage(): Promise<void> {
  if (demoOn) {
    usage = DEMO_USAGE
    usageState = 'demo'
    limits = demoLimits(Date.now() + clockOffset)
    limitsState = 'demo'
    return refreshDocks(true)
  }
  if (!host) {
    usage = null
    usageState = 'unavailable'
    limits = null
    limitsState = 'unavailable'
    limitsReason = 'cli_not_found'
    return refreshDocks(true)
  }
  if (usageBusy) return
  usageBusy = true
  const request = (name: string, input?: unknown): Promise<unknown> => callWorker(name, input)
  const [tokens, plan] = await Promise.allSettled([loadUsage(request), loadLimits(request)])
  if (tokens.status === 'fulfilled') {
    usage = tokens.value
    usageState = 'ok'
  } else {
    const code = (tokens.reason as { code?: string }).code
    if (code === 'capability_denied' || code === 'consent_required') usageState = 'denied'
    else if (code === 'unknown_method' || code === 'not_permitted') usageState = 'unavailable'
    else if (!usage) usageState = 'error' // a failed refresh keeps the numbers already shown
    if (usageState !== 'ok') usage = null
  }
  if (plan.status === 'fulfilled') {
    limitsReason = ''
    if (plan.value.state === 'ok') {
      limits = plan.value.data
      limitsState = 'ok'
    } else {
      limits = null
      limitsState = 'unavailable'
      limitsReason = plan.value.reason
    }
  } else {
    const code = (plan.reason as { code?: string }).code
    limits = limitsState === 'ok' ? limits : null // a failed refresh keeps the numbers already shown
    if (limitsState !== 'ok') {
      limitsState = code === 'unknown_method' || code === 'not_permitted' ? 'unavailable' : 'error'
      limitsReason = limitsState === 'unavailable' ? 'cli_failed' : ''
    }
  }
  usageBusy = false
  refreshDocks(true)
}

let lastDocks = 0
function refreshDocks(force = false): void {
  const t = performance.now()
  if (!force && t - lastDocks < 400) return
  lastDocks = t
  const live = !demoOn && !!feed?.live
  const views = !demoOn && feed ? feed.views(Date.now() + clockOffset) : []
  const rows: AgentRow[] = demoOn
    ? [...sim.chars.values()].map((ch) => ({
        id: ch.info.id,
        name: ch.info.name,
        kind: 'demo',
        status: ch.info.status,
        statusLabel: STATUS_LABEL[ch.info.status],
        task: '',
        lookId: ch.lookId,
        selectable: true,
        deskless: false
      }))
    : views.map((v) => ({
        id: v.key,
        name: v.name,
        kind: v.kind,
        status: v.status,
        statusLabel: STATUS_LABEL[v.status],
        // Orca's terminal title is often just the agent's own name: don't repeat the badge.
        task: v.task || (v.title.toLowerCase() === v.kind.toLowerCase() ? '' : v.title),
        lookId: sim.chars.get(v.key)?.lookId ?? 0,
        selectable: sim.chars.has(v.key),
        deskless: v.deskIndex < 0
      }))
  const workspaces: WorkspaceRow[] | null = live
    ? (feed?.workspaces ?? []).map((w) => ({ id: w.id, name: w.name, branch: w.branch, agents: views.filter((v) => v.workspaceId === w.id).length }))
    : null
  const nowMs = Date.now() + clockOffset
  docks.renderAgents(rows, world.selectedId, workspaces, live)
  docks.renderUsage({ data: usage, state: usageState }, { data: limits, state: limitsState, reason: limitsReason }, nowMs)
  docks.renderActivity(demoOn ? demo.activity : (feed?.activity ?? []), !demoOn)

  // Who needs the person right now (Orca's own waiting/blocked states), and what today's runs add up to.
  const sources: NeedSource[] = demoOn ? demoNeeds(nowMs) : views.map((v) => ({ key: v.key, name: v.name, kind: v.kind, raw: v.raw, since: v.since, terminalId: v.terminalId }))
  needsChip.render(needsYou(sources, nowMs), !demoOn && !!host)
  const text = history ? summaryText(summarize(history.records, nowMs)) : ''
  const note =
    'Finished runs since midnight, counted by Pixel Base from what Orca reports. A file changed in two runs counts twice.' +
    (history && !history.persisted && !demoOn ? ' Kept in memory only: lost when Orca restarts the plugin.' : '')
  docks.renderToday(text ? `${text}${demoOn ? ' · simulated' : ''}` : '', note)
}

/** The simulated agents that are blocked, with the time each began needing the person. */
function demoNeeds(now: number): NeedSource[] {
  const out: NeedSource[] = []
  for (const ch of sim.chars.values()) {
    const id = ch.info.id
    if (ch.info.status !== 'blocked' && ch.info.status !== 'waiting') {
      demoNeedSince.delete(id)
      continue
    }
    const known = demoNeedSince.get(id)
    const rec = known && known.status === ch.info.status ? known : { status: ch.info.status, t: now }
    demoNeedSince.set(id, rec)
    out.push({ key: id, name: ch.info.name, kind: 'demo', raw: ch.info.status, since: rec.t, terminalId: null })
  }
  return out
}

/** What finished runs did, from the worker (demo mode shows a labelled, simulated history). */
async function refreshHistory(): Promise<void> {
  if (demoOn) {
    history = demoHistory(Date.now() + clockOffset)
    return refreshDocks(true)
  }
  if (!host || historyBusy) return
  historyBusy = true
  try {
    history = await loadHistory((name, input) => callWorker(name, input))
  } catch {
    // an older worker has no history: the profile card and the day's summary just stay empty
  } finally {
    historyBusy = false
  }
  refreshDocks(true)
  kick()
}

// --- messages above heads: what an agent's last run did -----------------------------------------

const notesLayer = el<HTMLDivElement>('notes')
let runs = new Map<string, RunInfo>()
let runsBusy = false
let lastRuns = 0
let runsTimer: ReturnType<typeof setInterval> | undefined
const noteEls = new Map<string, { el: HTMLElement; key: string }>()
let notes: Array<{ id: string; ax: number; ay: number }> = []

/** Ask the worker what each agent's latest run did (live mode only). */
async function refreshRuns(): Promise<void> {
  if (demoOn || !host || runsBusy) return
  const t = performance.now()
  if (t - lastRuns < 800) return
  lastRuns = t
  runsBusy = true
  try {
    runs = await loadRuns((name, input) => callWorker(name, input))
    // A run that just finished is also new history: fetch it when the set of finished runs changes.
    const sig = [...runs.values()]
      .filter((r) => r.doneAt > 0)
      .map((r) => `${r.key}:${r.doneAt}`)
      .sort()
      .join(',')
    if (sig !== lastDoneSig) {
      lastDoneSig = sig
      void refreshHistory()
    }
    kick()
  } catch {
    // no worker (an older Orca, or not running yet): there are simply no messages
  } finally {
    runsBusy = false
  }
}

/** Create, update and drop the message cards to match the agents' runs; placeNotes() positions them. */
function refreshNotes(): void {
  const now = Date.now() + clockOffset
  const source = demoOn ? demo.runs : runs
  const next: typeof notes = []
  for (const ch of sim.chars.values()) {
    const id = ch.info.id
    const run = source.get(id)
    const working = ch.info.status === 'working' || ch.info.status === 'thinking' // already on the next run
    const note = run && !working ? noteFor(run, now) : null
    if (!note) continue
    const a = world.noteAnchor(ch)
    next.push({ id, ax: a.x, ay: a.y })
    const key = `${note.tone}|${note.lead}|${note.body}|${note.tests}`
    let rec = noteEls.get(id)
    if (!rec) {
      const el = document.createElement('div')
      notesLayer.appendChild(el)
      rec = { el, key: '' }
      noteEls.set(id, rec)
    }
    if (rec.key !== key) {
      rec.key = key
      rec.el.className = `note ${note.tone}`
      rec.el.replaceChildren()
      const lead = document.createElement('b')
      lead.textContent = note.lead
      rec.el.append(lead)
      if (note.body) rec.el.append(document.createTextNode(` ${note.body}`))
      if (note.tests) {
        const tests = document.createElement('span')
        tests.className = `nt ${note.testsTone}`
        tests.textContent = ` ${note.tests}`
        rec.el.append(tests)
      }
      const tail = document.createElement('i')
      tail.className = 'tail'
      rec.el.append(tail)
    }
  }
  const live = new Set(next.map((n) => n.id))
  for (const [id, rec] of noteEls) {
    if (live.has(id)) continue
    rec.el.remove()
    noteEls.delete(id)
  }
  notes = next
}

/**
 * Put each card above its character's head for the current camera (cheap: a few elements). When two
 * cards would cover each other (several agents finishing together), the one further back moves up.
 */
function placeNotes(): void {
  const placed: Array<{ l: number; r: number; t: number; b: number }> = []
  const order = [...notes].sort((a, b) => b.ay - a.ay) // front-most character first
  for (const n of order) {
    const rec = noteEls.get(n.id)
    if (!rec) continue
    const w = rec.el.offsetWidth
    const h = rec.el.offsetHeight
    const sx = view.originX() + n.ax * view.zoom
    const sy = view.originY() + n.ay * view.zoom - 6
    const half = w / 2 + 6
    const x = Math.min(Math.max(sx, half), Math.max(half, view.vw - half)) // keep it inside the panel
    let bottom = Math.max(sy, h + 4)
    for (let pass = 0; pass < placed.length; pass++) {
      const hit = placed.find((p) => x - w / 2 < p.r && x + w / 2 > p.l && bottom - h < p.b && bottom > p.t)
      if (!hit) break
      bottom = Math.max(h + 4, hit.t - 6) // just above the card it would cover
    }
    placed.push({ l: x - w / 2, r: x + w / 2, t: bottom - h, b: bottom })
    rec.el.style.left = `${Math.round(x)}px`
    rec.el.style.top = `${Math.round(bottom)}px`
    rec.el.style.setProperty('--tx', `${Math.round(Math.max(-w / 2 + 12, Math.min(w / 2 - 12, sx - x)))}px`)
  }
}

/** Mirror the feed into the simulation: add/update agents that have a desk, drop the rest. */
function syncLive(): void {
  if (!feed) return
  const now = Date.now() + clockOffset
  const seen = new Set<string>()
  const views = feed.views(now)

  for (const v of views) {
    if (v.deskIndex < 0) continue
    // 被使用者隱藏的人物若重新開始工作，自動解除隱藏
    if (hiddenCharIds.has(v.key)) {
      if (v.raw === 'working') {
        hiddenCharIds.delete(v.key)
        refreshHiddenBtn()
      } else {
        continue
      }
    }
    seen.add(v.key)

    // 無縫原地交接：若這個新出現的 live Agent 正是某張剛啟動的 working 卡片的臨時小人，
    // 直接沿用原本坐著的桌位與姿勢（sim.adopt），避免抵達座位後起身離座再重坐！
    if (!sim.chars.has(v.key)) {
      const pendingCard = boardState.cards.find((c) => {
        if (c.column !== 'working' || !c.assignedCharId || !c.assignedCharId.startsWith('board-')) return false
        if (!sim.chars.has(c.assignedCharId)) return false
        if (c.terminalId && v.terminalId === c.terminalId) return true
        if (c.sessionId && v.key === c.sessionId) return true
        const refT = c.launchedAt ?? c.startedAt ?? 0
        if (refT > 0 && v.since >= refT - 3000) {
          const sameWs =
            (c.workspaceId && v.workspaceId === c.workspaceId) ||
            (c.workspaceName && v.workspaceName && v.workspaceName.toLowerCase() === c.workspaceName.toLowerCase())
          if (sameWs && matchesAgentKind(v.kind, c.agent)) return true
        }
        return false
      })
      if (pendingCard && pendingCard.assignedCharId) {
        const tempCh = sim.chars.get(pendingCard.assignedCharId)
        if (tempCh) {
          const deskIdx = DESKS.findIndex((d) => d.id === tempCh.desk.id)
          if (deskIdx >= 0) feed.setDeskFor(v.key, deskIdx)
          sim.adopt(pendingCard.assignedCharId, {
            id: v.key,
            name: v.name,
            status: v.status,
            deskId: tempCh.desk.id,
            details: {
              terminalId: v.terminalId,
              workspaceId: v.workspaceId,
              workspaceName: v.workspaceName,
              kind: v.kind,
              title: v.title,
              task: v.task,
              orcaState: v.raw,
              since: v.since
            }
          })
          pendingCard.assignedCharId = v.key
          if (v.terminalId) pendingCard.terminalId = v.terminalId
          launchingCards.delete(pendingCard.id)
          continue
        }
      }
    }

    sim.upsert({
      id: v.key,
      name: v.name,
      status: v.status,
      deskId: DESKS[v.deskIndex].id,
      details: {
        terminalId: v.terminalId,
        workspaceId: v.workspaceId,
        workspaceName: v.workspaceName,
        kind: v.kind,
        title: v.title,
        task: v.task,
        orcaState: v.raw,
        since: v.since
      }
    })
  }
  for (const id of [...sim.chars.keys()]) {
    if (seen.has(id)) continue
    const ch = sim.chars.get(id)
    if (ch?.boardMission) continue // 正在進行白板領取/回報動畫的小人暫不移除
    if (id.startsWith('board-')) {
      const cardId = id.slice('board-'.length)
      const activeCard = boardState.cards.find(
        (c) =>
          c.id === cardId &&
          (launchingCards.has(c.id) || c.column === 'working' || (c.column === 'ready' && c.pickupState === 'walking_pickup')) &&
          c.assignedCharId === id
      )
      if (activeCard) continue // 臨時小人尚未被 live agent 接手前先保留
    }
    sim.remove(id)
    if (world.selectedId === id) select(null)
  }
  syncBoardWithLive(now)
  updateStatus()
}

// --- 持久系統與錯誤紀錄面板（保留完整終端機/派工錯誤，不會幾秒就消失） -------------------

interface LogEntry {
  t: number
  level: 'error' | 'warn' | 'info'
  source: string
  message: string
}

const LOG_LOCAL_KEY = 'pixel-base.logs.v1'
const LOG_MAX = 100
const logModal = el<HTMLDivElement>('logModal')
const logListEl = el<HTMLDivElement>('logList')
const logBadge = el<HTMLSpanElement>('logBadge')
const boardLogBadge = el<HTMLSpanElement>('boardLogBadge')
const logEntries: LogEntry[] = loadLogs()
let unreadErrors = 0

function loadLogs(): LogEntry[] {
  try {
    const raw = localStorage.getItem(LOG_LOCAL_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr
      .filter((x): x is LogEntry => Boolean(x && typeof x.t === 'number' && typeof x.message === 'string'))
      .slice(0, LOG_MAX)
  } catch {
    return []
  }
}

function saveLogs(): void {
  try {
    localStorage.setItem(LOG_LOCAL_KEY, JSON.stringify(logEntries.slice(0, LOG_MAX)))
  } catch {
    // ignore
  }
}

function updateLogBadges(): void {
  const show = unreadErrors > 0
  const txt = unreadErrors > 99 ? '99+' : String(unreadErrors)
  logBadge.hidden = !show
  logBadge.textContent = txt
  boardLogBadge.hidden = !show
  boardLogBadge.textContent = txt
}

function recordLog(level: 'error' | 'warn' | 'info', source: string, message: string): void {
  const entry: LogEntry = { t: Date.now(), level, source, message: message.trim() }
  logEntries.unshift(entry)
  if (logEntries.length > LOG_MAX) logEntries.length = LOG_MAX
  saveLogs()
  if (level === 'error' && logModal.hidden) {
    unreadErrors++
    updateLogBadges()
  }
  // 同步寫入 ACTIVITY dock，讓辦公室左下角也能即時看到錯誤紀錄
  if (feed) {
    const color = level === 'error' ? '#ff6b6b' : level === 'warn' ? '#ffd23f' : '#6df08a'
    pushActivity(feed.activity, {
      t: entry.t,
      label: source.toUpperCase().slice(0, 9),
      text: entry.message,
      color
    })
    refreshDocks(true)
  }
  if (!logModal.hidden) renderLogs()
}

function renderLogs(): void {
  logListEl.replaceChildren()
  if (logEntries.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'b-dim'
    empty.style.padding = '16px 8px'
    empty.style.textAlign = 'center'
    empty.textContent = '目前沒有錯誤或派工紀錄。'
    logListEl.append(empty)
    return
  }
  for (const item of logEntries) {
    const row = document.createElement('div')
    row.className = `log-item is-${item.level}`
    const meta = document.createElement('div')
    meta.className = 'log-meta'
    const time = new Date(item.t).toLocaleTimeString()
    const tag = item.level === 'error' ? '❌ 錯誤' : item.level === 'warn' ? '⚠️ 警告' : 'ℹ️ 資訊'
    meta.textContent = `${time} · ${tag} · ${item.source}`
    const msg = document.createElement('div')
    msg.className = 'log-msg'
    msg.textContent = item.message
    row.append(meta, msg)
    logListEl.append(row)
  }
}

function openLogModal(): void {
  unreadErrors = 0
  updateLogBadges()
  renderLogs()
  logModal.hidden = false
}

el<HTMLButtonElement>('openLogs').addEventListener('click', openLogModal)
el<HTMLButtonElement>('boardLogsBtn').addEventListener('click', openLogModal)
el<HTMLButtonElement>('logClose').addEventListener('click', () => (logModal.hidden = true))
el<HTMLButtonElement>('logClear').addEventListener('click', () => {
  logEntries.length = 0
  unreadErrors = 0
  saveLogs()
  updateLogBadges()
  renderLogs()
})
el<HTMLButtonElement>('logCopy').addEventListener('click', () => {
  const dump = logEntries
    .map((e) => `[${new Date(e.t).toISOString()}] [${e.level.toUpperCase()}] [${e.source}] ${e.message}`)
    .join('\n')
  void navigator.clipboard?.writeText(dump).then(() => toast('已複製所有紀錄至剪貼簿。'))
})
logModal.addEventListener('click', (e) => {
  if (e.target === logModal) logModal.hidden = true
})

/** A short message in the status chip (e.g. after opening a workspace); errors are also persisted to Logs. */
let toastUntil = 0
function toast(text: string, error = false): void {
  toastUntil = Date.now() + 3500
  statusText.textContent = text
  statusText.title = text
  statusDot.style.background = error ? '#ff6b6b' : '#6df08a'
  if (error) recordLog('error', '系統', text)
  setTimeout(updateStatus, 3600)
}

function updateStatus(): void {
  if (Date.now() < toastUntil) return
  let text: string
  let color = '#6b7388'
  if (demoOn) {
    text = `Demo mode · ${demo.count} simulated agents`
    color = '#f0b35a'
  } else if (!host) {
    text = 'No Orca host · open inside Orca for live agents'
  } else if (!feed || !feed.live) {
    text = feed?.error ?? 'Connecting to Orca…'
  } else {
    const wsCount = feed.workspaces?.length
    const ws = wsCount ? ` · ${wsCount} workspace${wsCount === 1 ? '' : 's'}` : feed.workspaceLabel ? ` · ${feed.workspaceLabel}` : ''
    const n = feed.count
    const extra = feed.overflow ? ` (${feed.overflow} without a desk)` : ''
    if (feed.error) {
      // Never claim "no agents" when the truth is that Orca would not tell us.
      text = `Can't read agents · ${feed.error}`
      color = '#ff6b6b'
    } else {
      text = n === 0 ? `Live${ws} · no agents running` : `Live${ws} · ${n} agent${n === 1 ? '' : 's'}${extra}`
      if (!feed.eventsOk) text += ' · polling'
      color = feed.eventsOk ? '#6df08a' : '#ffd23f'
    }
  }
  statusText.textContent = text
  statusText.title = text
  statusDot.style.background = color
}

async function startLive(h: HostLike): Promise<void> {
  host = h
  feed?.stop()
  const f = new AgentFeed(h, DESKS.length)
  feed = f
  f.onChange = () => {
    if (demoOn) return updateStatus()
    syncLive()
    void refreshRuns() // a state change usually means a run just started or ended
    kick()
  }
  f.onWorkspaceCreated = handleWorkspaceCreated
  await f.start()
  updateStatus()
  void refreshUsage()
  clearInterval(usageTimer)
  usageTimer = setInterval(() => {
    if (!document.hidden && !demoOn) void refreshUsage()
  }, 60000)
  void refreshRuns()
  void refreshHistory()
  clearInterval(runsTimer)
  runsTimer = setInterval(() => {
    if (!document.hidden && !demoOn) void refreshRuns()
  }, 3000)
}

function setDemo(on: boolean): void {
  demoOn = on
  demo.stop()
  world.selectedId = null
  card.hidden = true
  syncLive()
  demoNeedSince.clear()
  usage = null
  usageState = 'loading'
  limits = null
  limitsState = 'loading'
  history = null
  lastDoneSig = ''
  void refreshHistory()
  void refreshUsage()
  updateStatus()
  kick()
}

// --- 任務白板：持久化 (board.v1)、Worktree 預建、小人領任務與完成回報閉環 -------------------

const BOARD_LOCAL_KEY = 'pixel-base.board.v1'
const BOARD_TIMEOUT_MS = 45 * 60 * 1000
let boardState: BoardState = loadLocalBoard()
let boardSaveTimer: ReturnType<typeof setTimeout> | undefined
let boardHydrated = false
const reviewingCards = new Set<string>()
const launchingCards = new Set<string>()
const workspaceArrivalQueue = new Set<string>()
const workspaceArrivalInFlight = new Set<string>()
const pendingWorkspaceCreatedEvents: unknown[] = []

function loadLocalBoard(): BoardState {
  try {
    const raw = localStorage.getItem(BOARD_LOCAL_KEY)
    if (raw) return sanitizeBoardState(JSON.parse(raw))
  } catch {
    // 忽略本機快取錯誤
  }
  return emptyBoard()
}

function saveBoard(): void {
  boardState.updatedAt = Date.now()
  world.boardCards = boardState.cards
  if (boardUi.isOpen) boardUi.render()
  kick()
  try {
    localStorage.setItem(BOARD_LOCAL_KEY, JSON.stringify(boardState))
  } catch {
    // 忽略 storage 配額錯誤
  }
  if (!host) return
  clearTimeout(boardSaveTimer)
  boardSaveTimer = setTimeout(() => {
    void callWorker('pixel.board.set', { state: boardState }).catch(() => {
      // 無 storage:own 權限時保留於 localStorage
    })
  }, 300)
}

function handleWorkspaceCreated(payload: unknown): void {
  if (demoOn) return
  if (!boardHydrated) {
    pendingWorkspaceCreatedEvents.push(payload)
    return
  }
  const snapshot = parseWorkspaceCreated(payload)
  if (!snapshot) return
  const existing = boardState.cards.find(
    (card) => card.workspaceId === snapshot.workspaceId || (snapshot.taskId && card.taskId === snapshot.taskId)
  )
  const wasWorkspaceCreated = existing?.workspaceCreated === true
  const result = upsertWorkspaceCreatedCard(boardState, snapshot)
  if (result.changed) saveBoard()
  if (result.created || !wasWorkspaceCreated) {
    workspaceArrivalQueue.add(result.card.id)
    triggerWorkspaceCreatedMissions()
  }
}

function triggerWorkspaceCreatedMissions(): void {
  if (boardUi.isOpen || !feed) return
  for (const cardId of [...workspaceArrivalQueue]) {
    if (workspaceArrivalInFlight.has(cardId)) continue
    const card = boardState.cards.find((item) => item.id === cardId && item.workspaceCreated)
    workspaceArrivalQueue.delete(cardId)
    if (!card) continue

    const liveChar = feed.views(Date.now() + clockOffset).find(
      (view) => view.workspaceId === card.workspaceId && sim.chars.has(view.key) && !sim.chars.get(view.key)?.boardMission
    )
    const assigned = card.assignedCharId && sim.chars.has(card.assignedCharId) ? card.assignedCharId : null
    const charId = assigned ?? liveChar?.key ?? pickCharForCard(card)
    const temporary = charId.startsWith('board-')
    card.assignedCharId = charId
    workspaceArrivalInFlight.add(cardId)
    const started = sim.sendToWhiteboard(
      charId,
      {
        kind: 'pickup',
        cardId,
        onAtBoard: () => {},
        onSeated: () => {
          workspaceArrivalInFlight.delete(cardId)
          if (temporary) {
            sim.remove(charId)
            if (card.assignedCharId === charId) card.assignedCharId = null
          }
          saveBoard()
        }
      },
      1.0
    )
    if (started) {
      saveBoard()
      kick()
    } else {
      workspaceArrivalInFlight.delete(cardId)
      if (temporary) sim.remove(charId)
      card.assignedCharId = null
      saveBoard()
    }
  }
}

async function hydrateBoardFromWorker(): Promise<void> {
  if (!host) return
  try {
    const res = (await callWorker('pixel.board.get', {})) as { state?: unknown; persisted?: boolean }
    if (res?.state) {
      boardState = sanitizeBoardState(res.state)
      world.boardCards = boardState.cards
      boardUi.setCards(boardState.cards)
      try {
        localStorage.setItem(BOARD_LOCAL_KEY, JSON.stringify(boardState))
      } catch {
        // ignore
      }
      syncBoardWithLive(Date.now() + clockOffset)
      kick()
    }
  } catch {
    // 使用本機狀態
  } finally {
    boardHydrated = true
    for (const payload of pendingWorkspaceCreatedEvents.splice(0)) handleWorkspaceCreated(payload)
  }
}

/** 步驟 A：卡片拖入 ready 時在背景先建立獨立 git worktree 與分支（若指定延續既有 Worktree 則直接沿用）。 */
async function prepareCardWorktree(card: BoardCard): Promise<void> {
  // 若指定延續既有 Worktree，嘗試依 workspaceName 補齊 workspaceId，並直接跳過新建流程
  if (card.workspaceMode === 'existing') {
    if (!card.workspaceId && card.workspaceName && feed?.workspaces) {
      const hit = feed.workspaces.find((w) => w.name.toLowerCase() === card.workspaceName!.toLowerCase())
      if (hit) {
        card.workspaceId = hit.id
        card.workspaceName = hit.name
        card.branch = hit.branch ?? card.branch ?? null
      }
    }
    if (card.workspaceId || demoOn || !host) {
      card.pickupState = 'pending_pickup'
      card.pickupError = undefined
      saveBoard()
      return
    }
  }
  if (card.workspaceId || demoOn || !host) {
    card.pickupState = 'pending_pickup'
    card.pickupError = undefined
    saveBoard()
    return
  }
  card.pickupState = 'preparing'
  card.pickupError = undefined
  saveBoard()

  try {
    const name = slugifyWorktreeName(card)
    const project = card.project ?? feed?.workspaces?.find((w) => w.project)?.project ?? ''
    const res = (await callWorker(
      'pixel.board.prepareWorktree',
      {
        name,
        project,
        agent: card.agent
      },
      30000
    )) as { workspaceId?: string | null; workspaceName?: string | null; branch?: string | null }
    if (card.column !== 'ready') return
    card.workspaceId = res.workspaceId ?? card.workspaceId ?? null
    card.workspaceName = res.workspaceName ?? name
    card.branch = res.branch ?? card.branch ?? null
    card.pickupState = 'pending_pickup'
    card.pickupError = undefined
    saveBoard()
    if (!boardUi.isOpen) {
      setTimeout(() => triggerPendingPickups(), 300)
    }
  } catch (error) {
    if (card.column !== 'ready') return
    // 預建失敗時仍標記為待領取，讓小人領取時走雙軌 fallback（若權限不足則顯示原因）
    const msg = explain(error)
    card.pickupState = 'pending_pickup'
    card.pickupError = msg
    recordLog('warn', card.id, `預建 Worktree 失敗（領取時將嘗試備援）：${msg}`)
    boardUi.showNotice(`預建 Worktree 失敗（領取時將嘗試備援）：${msg}`, 'warn')
    saveBoard()
  }
}

function matchesAgentKind(actualKind: string | undefined, wantAgent: string): boolean {
  const a = (actualKind ?? '').trim().toLowerCase()
  const w = wantAgent.trim().toLowerCase()
  if (!a || !w) return false
  if (a === w || a.includes(w) || w.includes(a)) return true
  if (w === 'agy' && a.includes('antigravity')) return true
  if (w === 'antigravity' && a.includes('agy')) return true
  return false
}

function pickCharForCard(card: BoardCard): string {
  // 依「對話（Session）」決定用既有人物或新增人物：
  // 1. 續聊既有對話（targetSessionId 有值）：優先找該對話對應的既有人物
  if (card.targetSessionId) {
    const existing =
      sim.chars.get(card.targetSessionId) ??
      [...sim.chars.values()].find((c) => !c.boardMission && c.info.id === card.targetSessionId)
    if (existing && !existing.boardMission) {
      hiddenCharIds.delete(existing.info.id)
      refreshHiddenBtn()
      return existing.info.id
    }
    // 該對話先前已休眠不在場上：在空桌以該 sessionId 建立人物，後續 syncLive 會直接無縫對應
    const usedDesks = new Set([...sim.chars.values()].map((c) => c.desk.id))
    const desk = DESKS.find((d) => !usedDesks.has(d.id)) ?? DESKS[DESKS.length - 1]
    const label = (card.title || card.workspaceName || agentLabel(card.agent)).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9) || agentLabel(card.agent).toUpperCase().slice(0, 9)
    sim.upsert({
      id: card.targetSessionId,
      name: label,
      status: 'idle',
      deskId: desk.id
    })
    return card.targetSessionId
  }

  // 2. 開新對話（沒有 targetSessionId）：絕不搶佔既有對話的人，直接在空桌新增專屬小人
  const usedDesks = new Set([...sim.chars.values()].map((c) => c.desk.id))
  const desk = DESKS.find((d) => !usedDesks.has(d.id)) ?? DESKS[DESKS.length - 1]
  const tempId = `board-${card.id}`
  const label = (card.workspaceName || agentLabel(card.agent)).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9) || agentLabel(card.agent).toUpperCase().slice(0, 9)
  sim.upsert({
    id: tempId,
    name: label,
    status: 'idle',
    deskId: desk.id
  })
  return tempId
}

/** 步驟 B：關閉白板延遲 300ms 後，觸發對應小人走到白板 (15.75, 0.75) 領取任務並回座啟動 Agent。 */
function triggerPendingPickups(): void {
  if (boardUi.isOpen) return
  const readyCards = boardState.cards.filter(
    (c) => c.column === 'ready' && c.pickupState === 'pending_pickup' && getBlockingDeps(c, boardState.cards).length === 0
  )
  if (readyCards.length === 0) return

  readyCards.forEach((card, idx) => {
    setTimeout(() => {
      if (boardUi.isOpen || card.column !== 'ready' || card.pickupState !== 'pending_pickup') return
      const charId = pickCharForCard(card)
      card.pickupState = 'walking_pickup'
      card.assignedCharId = charId
      saveBoard()

      const ok = sim.sendToWhiteboard(
        charId,
        {
          kind: 'pickup',
          cardId: card.id,
          onAtBoard: () => {
            if (card.column !== 'ready') return
            card.column = 'working'
            card.pickupState = 'idle'
            card.reviewStatus = null
            card.startedAt = Date.now()
            card.orcaStatus = null
            card.orcaTaskText = null
            card.executionRole = null
            // 尚未真正啟動 Agent，清空舊 handle 與 launchedAt，避免走回座位期間誤判舊 session 為已完成
            card.launchedAt = undefined
            card.terminalId = null
            card.sessionId = null
            saveBoard()
            toast(`${agentLabel(card.agent)} 已從白板領取任務，正走回座位啟動：${card.title}`)
          },
          onSeated: () => {
            void launchCardAgent(card, charId)
          }
        },
        1.5
      )
      if (ok) kick()
    }, idx * 450)
  })
}

async function launchCardAgent(card: BoardCard, charId: string): Promise<void> {
  const prompt = buildFinalPrompt(card)
  // 抵達座位後立刻保持工作坐姿，避免等待啟動期間轉為 idle 而起身離座
  sim.setStatus(charId, 'working')
  launchingCards.add(card.id)
  kick()

  if (!host) {
    launchingCards.delete(card.id)
    const msg = '目前未在 Orca 環境內，無法啟動 Agent。'
    card.pickupError = msg
    card.column = 'review'
    card.reviewStatus = 'blocked'
    if (charId.startsWith('board-')) sim.remove(charId)
    saveBoard()
    recordLog('error', card.id, msg)
    toast(msg, true)
    return
  }

  try {
    const matchedWs = feed?.workspaces?.find(
      (w) =>
        (card.workspaceId && w.id === card.workspaceId) ||
        (card.workspaceName && w.name.toLowerCase() === card.workspaceName.toLowerCase())
    )
    const res = (await callWorker(
      'pixel.board.launchAgent',
      {
        workspaceId: card.workspaceId ?? matchedWs?.id ?? '',
        workspaceName: card.workspaceName ?? matchedWs?.name ?? slugifyWorktreeName(card),
        workspaceKind: matchedWs?.kind ?? '',
        branch: card.branch ?? matchedWs?.branch ?? '',
        name: slugifyWorktreeName(card),
        project: card.project ?? matchedWs?.project ?? feed?.workspaces?.find((w) => w.project)?.project ?? '',
        agent: card.agent,
        model: card.model,
        effort: card.effort,
        targetSessionId: card.targetSessionId ?? '',
        surface: card.surface ?? '',
        prompt
      },
      32000
    )) as {
      workspaceId?: string | null
      workspaceName?: string | null
      branch?: string | null
      terminalId?: string | null
      sessionId?: string | null
    }
    card.workspaceId = res.workspaceId ?? card.workspaceId ?? null
    card.workspaceName = res.workspaceName ?? card.workspaceName ?? null
    card.branch = res.branch ?? card.branch ?? null
    card.terminalId = res.terminalId ?? card.terminalId ?? null
    card.sessionId = res.sessionId ?? card.sessionId ?? null
    card.launchedAt = Date.now()
    card.executionRole = card.agent
    card.pickupError = undefined
    saveBoard()
    const okMsg = `已於 ${card.workspaceName || 'Worktree'} 啟動 ${agentLabel(card.agent)}${card.targetSessionId ? '（續聊既有對話）' : ''}`
    recordLog('info', card.id, okMsg)
    toast(okMsg)
    feed?.scheduleRefresh()
    // 超過 15 秒後若仍未收到新 session 交接，釋放 launchingCards 鎖
    setTimeout(() => launchingCards.delete(card.id), 15000)
  } catch (error) {
    launchingCards.delete(card.id)
    const msg = explain(error)
    card.pickupError = msg
    card.column = 'review'
    card.reviewStatus = 'blocked'
    if (charId.startsWith('board-')) sim.remove(charId)
    saveBoard()
    recordLog('error', card.id, `啟動 Agent 失敗：${msg}`)
    toast(`啟動 Agent 失敗：${msg}`, true)
  }
}

/** 步驟 C：任務結束或需確認/卡住時，小人走到白板將卡片移入 review 並顯示對應狀態徽章。 */
function triggerCardReview(card: BoardCard, charId: string | null, status: ReviewStatus): void {
  if (card.column !== 'working' || reviewingCards.has(card.id)) return
  reviewingCards.add(card.id)
  const commit = (): void => {
    reviewingCards.delete(card.id)
    if (card.column !== 'working') return
    card.column = 'review'
    card.reviewStatus = status
    card.updatedAt = Date.now()
    saveBoard()
    const label = status === 'waiting' ? '需確認 ?' : status === 'blocked' ? '卡住 !' : status === 'timeout' ? '逾時 !' : '待驗收'
    toast(`任務 ${card.id} 已移入待審核（${label}）`, status === 'blocked' || status === 'timeout')
  }

  const targetId = charId && sim.chars.has(charId) ? charId : card.assignedCharId && sim.chars.has(card.assignedCharId) ? card.assignedCharId : null
  if (!targetId || boardUi.isOpen) {
    commit()
    return
  }
  const ok = sim.sendToWhiteboard(
    targetId,
    {
      kind: 'review',
      cardId: card.id,
      onAtBoard: commit
    },
    1.0
  )
  if (ok) kick()
  else commit()
}

/** 將 live Agent 狀態同步至白板上的 working 卡片（步驟 C 監聽與超時判斷）。 */
function syncBoardWithLive(now: number): void {
  if (demoOn || !feed) return
  const views = feed.views(now)
  let mutated = false
  for (const card of boardState.cards) {
    const workspaceCreated = card.workspaceCreated === true
    if (!workspaceCreated && card.column !== 'working') continue
    // 小人還在走回座位或 launchAgent 尚未完成前，不可誤判為已完成
    if (!workspaceCreated && !card.launchedAt) continue

    const hasExactHandle = Boolean(card.terminalId || card.sessionId)
    const match = workspaceCreated
      ? views.find((v) => card.taskId && v.taskId === card.taskId) ??
        views.find((v) => card.workspaceId && v.workspaceId === card.workspaceId && (!card.taskId || !v.taskId))
      : hasExactHandle
      ? views.find((v) => (card.terminalId && v.terminalId === card.terminalId) || (card.sessionId && v.key === card.sessionId))
      : views.find(
          (v) =>
            v.since >= card.launchedAt! - 1500 &&
            ((card.workspaceId && v.workspaceId === card.workspaceId) ||
              (card.workspaceName && v.workspaceName && v.workspaceName.toLowerCase() === card.workspaceName.toLowerCase()))
        )

    if (match) {
      const previousColumn = card.column
      const statusChanged = workspaceCreated
        ? syncWorkspaceCardWithOrca(card, {
            taskId: match.taskId,
            role: match.kind === 'agent' ? null : match.kind,
            status: match.raw,
            task: match.task,
            title: match.title
          })
        : syncCardWithOrca(card, {
          role: match.kind === 'agent' ? null : match.kind,
          status: match.raw,
          task: match.task,
          title: match.title
        })
      if (statusChanged) {
        mutated = true
      }
      if (workspaceCreated) {
        if (match.raw === 'working') {
          if (card.column !== 'working') {
            card.column = 'working'
            card.reviewStatus = null
            mutated = true
          }
        } else if (previousColumn === 'working') {
          triggerCardReview(card, match.key, match.raw)
        } else {
          const nextColumn = match.raw === 'done' ? 'done' : 'review'
          const nextReview: ReviewStatus = match.raw === 'done' ? 'done' : match.raw === 'blocked' ? 'blocked' : 'waiting'
          if (card.column !== nextColumn || card.reviewStatus !== nextReview) {
            card.column = nextColumn
            card.reviewStatus = nextReview
            mutated = true
          }
        }
      }
      if (!card.terminalId && match.terminalId) {
        card.terminalId = match.terminalId
        mutated = true
      }
      if (!card.workspaceId && match.workspaceId) {
        card.workspaceId = match.workspaceId
        mutated = true
      }
      if (card.assignedCharId !== match.key && sim.chars.has(match.key)) {
        card.assignedCharId = match.key
        mutated = true
      }
      const elapsed = card.launchedAt ? now - card.launchedAt : 0
      if (!workspaceCreated && elapsed > 3000 && match.since >= card.launchedAt! - 1500 && (match.raw === 'done' || match.raw === 'waiting' || match.raw === 'blocked')) {
        triggerCardReview(card, match.key, match.raw)
      }
    } else if (!workspaceCreated && now - card.launchedAt! > BOARD_TIMEOUT_MS) {
      triggerCardReview(card, card.assignedCharId ?? null, 'timeout')
    }
  }
  if (mutated) saveBoard()
}

const boardUi = new BoardOverlay({
  onClose: () => {
    setTimeout(() => {
      triggerWorkspaceCreatedMissions()
      triggerPendingPickups()
    }, 300)
  },
  onChange: () => {
    saveBoard()
  },
  onMoveToReady: (card) => {
    void prepareCardWorktree(card)
  },
  onFocusTerminal: (terminalId) => {
    void (async () => {
      try {
        const res = (await callWorker('pixel.focusTerminal', { terminalId })) as { focused?: boolean }
        const msg = res.focused === false ? 'Orca 無法切換至該終端機。' : '已聚焦至任務終端機。'
        boardUi.showNotice(msg, res.focused === false ? 'warn' : 'info')
      } catch (error) {
        const msg = explain(error)
        recordLog('error', '終端機', msg)
        boardUi.showNotice(msg, 'error')
      }
    })()
  },
  onOpenWorkspace: (workspaceId, name, branch) => {
    void (async () => {
      try {
        await callWorker('pixel.openWorkspace', { workspaceId, name, branch })
        boardUi.showNotice(`已開啟工作區 ${name || workspaceId}。`, 'info')
      } catch (error) {
        const msg = explain(error)
        recordLog('error', '工作區', msg)
        boardUi.showNotice(msg, 'error')
      }
    })()
  },
  onSendInstruction: async (card, text) => {
    const sessionId = card.sessionId || card.targetSessionId || ''
    if (!sessionId) {
      boardUi.showNotice('此任務尚無可傳送的 Chat Session ID（終端機 Agent 請直接聚焦終端機輸入）。', 'warn')
      return false
    }
    if (demoOn || !host) {
      boardUi.showNotice(`[Demo] 已傳送補充指令至 ${card.id}：${text.slice(0, 40)}`, 'info')
      return true
    }
    try {
      await callWorker('pixel.board.sendInstruction', { sessionId, text }, 28000)
      boardUi.showNotice(`已透過 orca agent send 傳送補充指令至 ${card.id}。`, 'info')
      return true
    } catch (error) {
      boardUi.showNotice(`傳送補充指令失敗：${explain(error)}`, 'error')
      return false
    }
  },
  onCancelTask: async (card, removeWorktree) => {
    reviewingCards.delete(card.id)
    const ch = card.assignedCharId ? sim.chars.get(card.assignedCharId) : undefined
    if (ch) {
      if (ch.info.id.startsWith('board-')) sim.remove(ch.info.id)
      else {
        ch.boardMission = null
        ch.boardBubble = null
      }
    }
    if (removeWorktree && !demoOn && host && (card.workspaceId || card.workspaceName)) {
      try {
        const matchedWs = feed?.workspaces?.find(
          (w) =>
            (card.workspaceId && w.id === card.workspaceId) ||
            (card.workspaceName && w.name.toLowerCase() === card.workspaceName.toLowerCase())
        )
        await callWorker(
          'pixel.board.cancelTask',
          {
            removeWorktree: true,
            workspaceId: card.workspaceId ?? matchedWs?.id ?? '',
            workspaceName: card.workspaceName ?? matchedWs?.name ?? '',
            workspaceKind: matchedWs?.kind ?? '',
            branch: card.branch ?? matchedWs?.branch ?? ''
          },
          24000
        )
      } catch (error) {
        boardUi.showNotice(`清理 Worktree 失敗：${explain(error)}`, 'error')
        return false
      }
    }
    card.column = 'backlog'
    card.pickupState = 'idle'
    card.pickupError = undefined
    card.reviewStatus = null
    card.terminalId = null
    card.sessionId = null
    card.assignedCharId = null
    card.executionRole = null
    card.orcaStatus = null
    card.orcaTaskText = null
    card.startedAt = undefined
    card.launchedAt = undefined
    if (removeWorktree) {
      card.workspaceMode = 'auto'
      card.workspaceId = null
      card.workspaceName = null
      card.branch = null
      card.targetSessionId = null
    }
    card.updatedAt = Date.now()
    saveBoard()
    boardUi.showNotice(
      removeWorktree ? `已取消任務 ${card.id} 並清理對應 Worktree，卡片已退回待命區。` : `已取消任務 ${card.id}（保留 Worktree），卡片已退回待命區。`,
      'info'
    )
    return true
  },
  onRejectReview: (card, feedback) => {
    reviewingCards.delete(card.id)
    if (feedback) {
      card.prompt = card.prompt ? `${card.prompt.trim()}\n\n【審核退回修改意見】\n${feedback}` : feedback
    }
    if (card.workspaceId || card.workspaceName) {
      card.workspaceMode = 'existing'
    }
    card.targetSessionId = card.targetSessionId || card.sessionId || null
    card.column = 'ready'
    card.pickupState = 'pending_pickup'
    card.pickupError = undefined
    card.reviewStatus = null
    card.terminalId = null
    card.launchedAt = undefined
    card.updatedAt = Date.now()
    saveBoard()
    boardUi.showNotice(`任務 ${card.id} 已退回開始區（沿用原 Worktree/Session），返回辦公室後將重新派工。`, 'info')
  },
  fetchProjects: async () => {
    if (demoOn || !host) {
      return [
        { id: 'pixel-base', name: 'pixel-base' },
        { id: 'orca', name: 'orca' }
      ]
    }
    try {
      const res = (await callWorker('pixel.listProjects', {}, 12000)) as {
        projects?: Array<{ id: string; name: string }>
      }
      if (Array.isArray(res?.projects) && res.projects.length > 0) return res.projects
    } catch {
      // 失敗時退回由 workspaces 彙整
    }
    const seen = new Set<string>()
    const out: Array<{ id: string; name: string }> = []
    for (const w of feed?.workspaces ?? []) {
      const p = w.project?.trim()
      if (!p || seen.has(p)) continue
      seen.add(p)
      out.push({ id: p, name: p })
    }
    return out
  },
  fetchAgents: async () => {
    if (demoOn || !host) return []
    try {
      const res = (await callWorker('pixel.listAgents', {}, 12000)) as {
        agents?: Array<{ id: string; label: string; isDefault?: boolean }>
      }
      return Array.isArray(res?.agents) ? res.agents : []
    } catch {
      return []
    }
  },
  fetchModels: async (agent) => {
    if (demoOn || !host) return { models: [], efforts: [] }
    try {
      const res = (await callWorker('pixel.listModels', { agent }, 22000)) as {
        models?: string[]
        efforts?: string[]
        reason?: string
      }
      return { models: res.models ?? [], efforts: res.efforts ?? [], reason: res.reason }
    } catch (error) {
      return { models: [], efforts: [], reason: explain(error) }
    }
  },
  fetchWorkspaces: async (): Promise<WorkspaceInfo[]> => {
    if (demoOn || !host) {
      return [
        { id: 'demo-ws-main', name: 'pixel-base', kind: 'worktree', branch: 'main' },
        { id: 'demo-ws-board', name: 'board', kind: 'worktree', branch: 'feat/board' },
        { id: 'demo-ws-api', name: 'auth-refactor', kind: 'worktree', branch: 'feat/auth-refactor' }
      ]
    }
    try {
      const res = (await callWorker('pixel.listWorkspaces', {})) as { workspaces?: WorkspaceInfo[] }
      if (Array.isArray(res?.workspaces)) return res.workspaces
    } catch {
      // 失敗時退回 feed 快取
    }
    return feed?.workspaces ?? []
  },
  fetchSessions: async (ws) => {
    if (demoOn || !host) {
      return [
        {
          sessionId: 'orca_session_id:demo-chat-1',
          terminalId: null,
          title: '白板 UI 樣式微調',
          agent: 'claude',
          workspaceId: 'demo-ws-board',
          workspaceName: 'board',
          state: 'done',
          kind: 'chat'
        },
        {
          sessionId: 'orca_session_id:demo-chat-2',
          terminalId: null,
          title: '實作 JWT 驗證中介層',
          agent: 'codex',
          workspaceId: 'demo-ws-api',
          workspaceName: 'auth-refactor',
          state: 'done',
          kind: 'chat'
        }
      ]
    }
    try {
      const res = (await callWorker('pixel.listSessions', ws, 12000)) as {
        sessions?: Array<{
          sessionId: string
          terminalId: string | null
          title: string
          agent: string
          workspaceId: string | null
          workspaceName: string | null
          state: string
          kind: 'chat' | 'terminal'
        }>
      }
      if (Array.isArray(res?.sessions)) return res.sessions
    } catch {
      // ignore
    }
    return []
  }
})

world.boardCards = boardState.cards
boardUi.setCards(boardState.cards)
el<HTMLButtonElement>('openBoard').addEventListener('click', () => {
  select(null)
  boardUi.open()
})

// Inside Orca `window.orca` exists: show real agents. 不再啟用 DEMO 模式。
const detected = (window as unknown as { orca?: HostLike }).orca
if (detected && detected.host) {
  setDemo(false)
  void startLive(detected).then(() => hydrateBoardFromWorker())
} else {
  setDemo(false)
}

// Test hook (preview only, `?debug`): advance the simulation by hand, e.g. when the browser
// throttles requestAnimationFrame for a hidden pane.
if (location.search.includes('debug')) {
  const tickOnce = (dt: number): void => {
    if (demoOn) demo.update(dt)
    else syncLive()
    sim.update(dt)
  }
  ;(window as unknown as Record<string, unknown>).pixelBase = {
    sim,
    world,
    view,
    sprites: { drawCharacter, drawBubble, bubbleFor, LOOKS },
    advance(seconds: number, stepMs = 50): void {
      for (let t = 0; t < seconds; t += stepMs / 1000) {
        tickOnce(stepMs / 1000)
      }
      world.compose()
      refreshCard()
      refreshNotes()
      draw()
    },
    /** Advance simulation time without rendering (fast, for soak tests). */
    tick: tickOnce,
    /** Fast-forward the clock used to derive completed/celebrating/idle from `done`. */
    skip(seconds: number): void {
      clockOffset += seconds * 1000
    },
    /** The (possibly fast-forwarded) clock live statuses are derived from. */
    now: (): number => Date.now() + clockOffset,
    startLive,
    feed: () => feed,
    docks,
    demo,
    refreshUsage,
    refreshRuns,
    refreshHistory,
    runs: () => runs,
    history: () => history,
    needsChip,
    /** Show these plan limits in the Usage dock (to look at the warning states). */
    setLimits(data: LimitsData): void {
      limits = data
      limitsState = 'ok'
      refreshDocks(true)
    },
    select
  }
}

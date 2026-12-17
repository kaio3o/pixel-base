// 任務白板資料模型、JSON 批次解析、相依性與路徑衝突驗證。

export type BoardColumn = 'backlog' | 'ready' | 'working' | 'review' | 'done'

export type PickupState = 'idle' | 'preparing' | 'pending_pickup' | 'walking_pickup' | 'error'

export type ReviewStatus = 'done' | 'waiting' | 'blocked' | 'timeout' | null

export type DispatchedTaskStatus = 'queued' | 'working' | 'review' | 'done' | 'blocked'
export type TaskCreatorKind = 'bot' | 'user' | 'system' | 'unknown'

export type OrcaTaskStatus = 'working' | 'blocked' | 'waiting' | 'done'

export type WorkspaceMode = 'auto' | 'existing'

export interface BoardCard {
  id: string
  title: string
  prompt: string
  agent: string
  model: string
  effort: string
  parallel: boolean
  /** DAG 邊：本卡依賴的前置卡片 ID */
  dependsOn: string[]
  /** 前置全部 done 後自動進開始區並啟動（取消方式：拖回待命） */
  autoStart?: boolean
  /** Orca 回報 done 時自動驗收進 done（不經人工審核） */
  autoAccept?: boolean
  /** 建立 worktree 時的 --base-branch（由 DAG 前置任務的分支推導） */
  baseBranch?: string | null
  /** 匯合節點：啟動時請 agent 合併進來的其他前置分支 */
  mergeBranches?: string[]
  targetFiles: string[]
  column: BoardColumn
  pickupState: PickupState
  pickupError?: string
  reviewStatus: ReviewStatus
  /** auto = 移入開始區時自動建新 Worktree；existing = 延續既有 Worktree */
  workspaceMode?: WorkspaceMode
  workspaceId?: string | null
  workspaceName?: string | null
  branch?: string | null
  terminalId?: string | null
  sessionId?: string | null
  /** 若從標題下拉框選中既有對話，存該對話的 orca_session_id 以直接續聊 */
  targetSessionId?: string | null
  /** 開新對話時的介面偏好：空字串 = 依 Orca 預設，或指定 chat / terminal */
  surface?: '' | 'chat' | 'terminal'
  project?: string | null
  assignedCharId?: string | null
  /** Orca-reported task creator, when a future dispatch source provides one. */
  createdBy?: string | null
  /** Selected at dispatch, then replaced by the agent kind reported by Orca. */
  executionRole?: string | null
  orcaStatus?: OrcaTaskStatus | null
  orcaTaskText?: string | null
  createdAt: number
  updatedAt: number
  startedAt?: number
  /** Agent 實際透過 CLI/Host 啟動完成後的時間戳，未設定前不應誤判為已完成 */
  launchedAt?: number
  /** Orca-reported task and workspace identity fields. */
  workspaceCreated?: boolean
  taskId?: string | null
  creatorId?: string | null
  assigneeId?: string | null
  creatorKind?: TaskCreatorKind | null
  creatorLabel?: string | null
  creatorColor?: string | null
  taskStatus?: DispatchedTaskStatus | null
  dispatchedUpdatedAt?: string | null
}

export interface BoardState {
  version: 1
  cards: BoardCard[]
  updatedAt: number
}

export interface ColumnMeta {
  id: BoardColumn
  label: string
  hint: string
}

export const BOARD_COLUMNS: ColumnMeta[] = [
  { id: 'backlog', label: '待命 / 草稿', hint: '不建立 Worktree' },
  { id: 'ready', label: '開始區', hint: '拖入預建 Worktree，返回辦公室領取' },
  { id: 'working', label: '進行中', hint: 'Agent 執行中' },
  { id: 'review', label: '待審核', hint: '完成 / 需確認 / 卡住' },
  { id: 'done', label: '已完成', hint: '解鎖後續相依任務' }
]

export const AGENT_OPTIONS = ['claude', 'codex', 'antigravity', 'gemini'] as const

export const AGENT_COLORS: Record<string, string> = {
  claude: '#f08a4b', // 暖橘
  codex: '#3ed17a', // 翠綠
  antigravity: '#a78bfa', // 紫羅蘭
  agy: '#a78bfa', // 紫羅蘭（別名相容）
  gemini: '#38bdf8' // 晴空藍
}

export interface StickyPalette {
  paper: string
  header: string
  fold: string
  border: string
}

/** 實體便利貼色票（柔和高對比紙色 + 頂部膠條 + 折角陰影） */
export const AGENT_STICKY_PALETTE: Record<string, StickyPalette> = {
  claude: { paper: '#ffdfb8', header: '#f5b878', fold: '#e6a35e', border: '#e3a562' },
  codex: { paper: '#c7f4d7', header: '#8ee3ad', fold: '#6ec991', border: '#75cf97' },
  antigravity: { paper: '#e4d8ff', header: '#c4adff', fold: '#a88cf0', border: '#b197f2' },
  agy: { paper: '#e4d8ff', header: '#c4adff', fold: '#a88cf0', border: '#b197f2' },
  gemini: { paper: '#cbeeff', header: '#91d6fc', fold: '#6dbbe6', border: '#7bc3eb' }
}

export function stickyPalette(agent: string): StickyPalette {
  const key = agent.trim().toLowerCase()
  return AGENT_STICKY_PALETTE[key] ?? { paper: '#fff3a8', header: '#f5df6c', fold: '#dec54b', border: '#e3cc59' }
}

export const AGENT_LABELS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  agy: 'Antigravity',
  gemini: 'Gemini'
}

export const DEFAULT_EFFORTS = ['', 'low', 'medium', 'high'] as const

export function agentColor(agent: string): string {
  const key = agent.trim().toLowerCase()
  return AGENT_COLORS[key] ?? '#ffd23f'
}

export function agentLabel(agent: string): string {
  const key = agent.trim().toLowerCase()
  return AGENT_LABELS[key] ?? (agent.trim() || 'Agent')
}

export function normalizeAgent(raw: unknown): string {
  if (typeof raw !== 'string') return 'claude'
  const s = raw.trim().toLowerCase()
  if (!s) return 'claude'
  if (s === 'agy' || s.includes('antigravity')) return 'antigravity'
  return s.slice(0, 32)
}

export function slugifyWorktreeName(card: Pick<BoardCard, 'id' | 'title'>): string {
  const base = `${card.id}-${card.title}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return base || `task-${Date.now().toString(36)}`
}

export function makeCardId(existing: readonly BoardCard[]): string {
  const used = new Set(existing.map((c) => c.id))
  for (let i = 1; i < 9999; i++) {
    const id = `T-${String(i).padStart(2, '0')}`
    if (!used.has(id)) return id
  }
  return `T-${Date.now().toString(36)}`
}

export interface OrcaTaskSnapshot {
  role?: string | null
  status: OrcaTaskStatus
  task?: string | null
  title?: string | null
}

/** Copies only role/status/task text reported by the matched Orca agent into its board card. */
export function syncCardWithOrca(card: BoardCard, snapshot: OrcaTaskSnapshot): boolean {
  let changed = false
  const taskText = snapshot.task?.trim() || snapshot.title?.trim() || null
  const role = snapshot.role?.trim()
  if (role && role !== card.executionRole) {
    card.executionRole = role
    changed = true
  }
  if (snapshot.status !== (card.orcaStatus ?? null)) {
    card.orcaStatus = snapshot.status
    changed = true
  }
  if (taskText !== (card.orcaTaskText ?? null)) {
    card.orcaTaskText = taskText
    changed = true
  }
  return changed
}

export interface WorkspaceCreatedSnapshot {
  workspaceId: string
  workspaceName: string
  title: string
  branch?: string
  taskId?: string
  agent?: string
  creatorId?: string
  creatorKind?: TaskCreatorKind
  creatorLabel?: string
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
}

function nonEmptyString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim()
}

/** Reads Orca's workspace.created payload without inventing task, creator, or agent details. */
export function parseWorkspaceCreated(payload: unknown): WorkspaceCreatedSnapshot | null {
  const event = record(payload)
  const workspace = record(event.workspace)
  const task = record(event.task)
  const workspaceId = nonEmptyString(event.workspaceId, workspace.workspaceId, workspace.id)
  if (!workspaceId) return null

  const path = nonEmptyString(event.path, workspace.path)
  const pathName = path?.split(/[\\/]/).filter(Boolean).pop()
  const workspaceName =
    nonEmptyString(event.workspaceName, event.displayName, event.name, workspace.name, workspace.displayName) ??
    pathName ??
    `Workspace ${workspaceId}`
  const taskId = nonEmptyString(event.taskId, task.taskId, task.id)
  const title = nonEmptyString(event.taskTitle, task.title, event.title) ?? workspaceName
  const creatorKindValue = nonEmptyString(event.creatorKind, task.creatorKind)
  const creatorKind: TaskCreatorKind | undefined =
    creatorKindValue === 'bot' || creatorKindValue === 'user' || creatorKindValue === 'system' || creatorKindValue === 'unknown'
      ? creatorKindValue
      : undefined

  return {
    workspaceId,
    workspaceName,
    title,
    branch: nonEmptyString(event.branch, workspace.branch),
    taskId,
    agent: nonEmptyString(event.agent, task.agent),
    creatorId: nonEmptyString(event.creatorId, task.creatorId),
    creatorKind,
    creatorLabel: nonEmptyString(event.creatorLabel, task.creatorLabel)
  }
}

export interface WorkspaceCardUpsert {
  card: BoardCard
  created: boolean
  changed: boolean
}

/** Upserts on Orca IDs only; repeated workspace/task events never duplicate cards by title. */
export function upsertWorkspaceCreatedCard(state: BoardState, snapshot: WorkspaceCreatedSnapshot, now = Date.now()): WorkspaceCardUpsert {
  const index = state.cards.findIndex((card) =>
    card.workspaceId === snapshot.workspaceId ||
    (snapshot.taskId && (card.taskId === snapshot.taskId || card.id === snapshot.taskId)) ||
    card.id === snapshot.workspaceId
  )
  const created = index < 0
  const existing = created ? null : state.cards[index]
  const id = snapshot.taskId ?? snapshot.workspaceId
  const card: BoardCard = existing
    ? {
        ...existing,
        taskId: snapshot.taskId ?? existing.taskId ?? null,
        workspaceCreated: true,
        workspaceId: snapshot.workspaceId,
        workspaceName: snapshot.workspaceName || existing.workspaceName,
        branch: snapshot.branch ?? existing.branch ?? null,
        createdBy: snapshot.creatorLabel ?? snapshot.creatorId ?? existing.createdBy ?? null,
        creatorId: snapshot.creatorId ?? existing.creatorId ?? null,
        creatorKind: snapshot.creatorKind ?? existing.creatorKind ?? null,
        creatorLabel: snapshot.creatorLabel ?? existing.creatorLabel ?? null,
        agent: snapshot.agent?.trim() || existing.agent,
        updatedAt: now
      }
    : {
        id,
        taskId: snapshot.taskId ?? null,
        title: snapshot.title,
        prompt: snapshot.title,
        agent: snapshot.agent?.trim() ?? '',
        model: '',
        effort: '',
        parallel: true,
        dependsOn: [],
        targetFiles: [],
        column: 'backlog',
        pickupState: 'idle',
        reviewStatus: null,
        workspaceMode: 'existing',
        workspaceCreated: true,
        workspaceId: snapshot.workspaceId,
        workspaceName: snapshot.workspaceName,
        branch: snapshot.branch ?? null,
        createdBy: snapshot.creatorLabel ?? snapshot.creatorId ?? null,
        creatorId: snapshot.creatorId ?? null,
        creatorKind: snapshot.creatorKind ?? null,
        creatorLabel: snapshot.creatorLabel ?? null,
        createdAt: now,
        updatedAt: now
      }
  const changed =
    created ||
    card.workspaceId !== existing?.workspaceId ||
    card.workspaceCreated !== existing?.workspaceCreated ||
    card.taskId !== existing?.taskId ||
    card.workspaceName !== existing?.workspaceName ||
    card.branch !== existing?.branch ||
    card.createdBy !== existing?.createdBy ||
    card.creatorId !== existing?.creatorId ||
    card.creatorKind !== existing?.creatorKind ||
    card.creatorLabel !== existing?.creatorLabel ||
    card.agent !== existing?.agent
  if (created) state.cards.push(card)
  else state.cards[index] = card
  if (changed) state.updatedAt = now
  return { card, created, changed }
}

/** Copies reported agent progress into a card created from Orca's workspace event. */
export function syncWorkspaceCardWithOrca(
  card: BoardCard,
  snapshot: OrcaTaskSnapshot & { taskId?: string | null }
): boolean {
  let changed = syncCardWithOrca(card, snapshot)
  if (snapshot.taskId && !card.taskId) {
    card.taskId = snapshot.taskId
    changed = true
  }
  if (changed) card.updatedAt = Date.now()
  return changed
}

export function emptyBoard(): BoardState {
  return { version: 1, cards: [], updatedAt: Date.now() }
}

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) {
    return v
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter((s) => s.length > 0)
  }
  if (typeof v === 'string') {
    return v
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  }
  return []
}

function normalizePath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase()
}

function pathsOverlap(a: string, b: string): boolean {
  const na = normalizePath(a)
  const nb = normalizePath(b)
  if (!na || !nb) return false
  if (na === nb) return true
  if (na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`)) return true
  return false
}

/** 找出尚未進入 done 欄的前置相依卡片 ID。 */
export function getBlockingDeps(card: BoardCard, allCards: readonly BoardCard[]): string[] {
  if (!card.dependsOn.length) return []
  const byId = new Map(allCards.map((c) => [c.id, c]))
  const blocking: string[] = []
  for (const depId of card.dependsOn) {
    if (depId === card.id) continue
    const dep = byId.get(depId)
    if (!dep || dep.column !== 'done') blocking.push(depId)
  }
  return blocking
}

/** 加上 from → to（to 依賴 from）是否會形成環。 */
export function wouldCreateCycle(cards: readonly BoardCard[], to: string, from: string): boolean {
  if (to === from) return true
  const byId = new Map(cards.map((c) => [c.id, c]))
  const seen = new Set<string>()
  const stack = [from]
  while (stack.length) {
    const id = stack.pop()!
    if (id === to) return true
    if (seen.has(id)) continue
    seen.add(id)
    stack.push(...(byId.get(id)?.dependsOn ?? []))
  }
  return false
}

/** 最長路徑分層：無前置為 0，其餘為前置最大層 + 1（DAG 視圖的 x 軸）。環上的卡片以已走訪層數收斂。 */
export function topoLevels(cards: readonly BoardCard[]): Map<string, number> {
  const byId = new Map(cards.map((c) => [c.id, c]))
  const memo = new Map<string, number>()
  const visiting = new Set<string>()
  const level = (id: string): number => {
    const known = memo.get(id)
    if (known !== undefined) return known
    if (visiting.has(id)) return 0
    visiting.add(id)
    let lv = 0
    for (const dep of byId.get(id)?.dependsOn ?? []) if (byId.has(dep) && dep !== id) lv = Math.max(lv, level(dep) + 1)
    visiting.delete(id)
    memo.set(id, lv)
    return lv
  }
  for (const c of cards) level(c.id)
  return memo
}

/** 該自動啟動的卡片：待命中、設定 autoStart、有前置且前置全 done。 */
export function runnable(cards: readonly BoardCard[]): BoardCard[] {
  return cards.filter((c) => c.column === 'backlog' && c.autoStart && c.dependsOn.length > 0 && getBlockingDeps(c, cards).length === 0)
}

export type WorktreePlan =
  | { kind: 'inherit'; from: BoardCard }
  | { kind: 'new'; baseBranch: string | null; mergeBranches: string[] }

/**
 * 依 DAG 形狀決定 worktree：無前置 → 新建；單一前置且它只有本卡一個下游 → 沿用其 worktree；
 * 其餘 → 新建並以前置分支為 base（多前置時其餘分支交給 agent 合併）。
 */
export function planWorktree(card: BoardCard, cards: readonly BoardCard[]): WorktreePlan {
  const deps = card.dependsOn.map((id) => cards.find((c) => c.id === id)).filter((c): c is BoardCard => !!c)
  if (deps.length === 0) return { kind: 'new', baseBranch: null, mergeBranches: [] }
  if (deps.length === 1) {
    const d = deps[0]
    const siblings = cards.filter((c) => c.dependsOn.includes(d.id))
    if (siblings.length === 1 && (d.workspaceId || d.workspaceName)) return { kind: 'inherit', from: d }
  }
  const branches = deps.map((d) => d.branch).filter((b): b is string => !!b)
  return { kind: 'new', baseBranch: branches[0] ?? null, mergeBranches: branches.slice(1) }
}

export interface ConflictInfo {
  withCardIds: string[]
  files: string[]
}

/** 檢查 ready 與 working 欄卡片間 targetFiles 路徑重疊。 */
export function getTargetFileConflicts(allCards: readonly BoardCard[]): Map<string, ConflictInfo> {
  const active = allCards.filter((c) => (c.column === 'ready' || c.column === 'working') && c.targetFiles.length > 0)
  const result = new Map<string, ConflictInfo>()
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i]
      const b = active[j]
      const overlap: string[] = []
      for (const fa of a.targetFiles) {
        for (const fb of b.targetFiles) {
          if (pathsOverlap(fa, fb)) {
            if (!overlap.includes(fa)) overlap.push(fa)
          }
        }
      }
      if (overlap.length > 0) {
        const ra = result.get(a.id) ?? { withCardIds: [], files: [] }
        if (!ra.withCardIds.includes(b.id)) ra.withCardIds.push(b.id)
        for (const f of overlap) if (!ra.files.includes(f)) ra.files.push(f)
        result.set(a.id, ra)

        const rb = result.get(b.id) ?? { withCardIds: [], files: [] }
        if (!rb.withCardIds.includes(a.id)) rb.withCardIds.push(a.id)
        for (const f of overlap) if (!rb.files.includes(f)) rb.files.push(f)
        result.set(b.id, rb)
      }
    }
  }
  return result
}

/** 剝除 Markdown 圍欄後批次解析 JSON 卡片陣列（預設放入 backlog，不建立 Worktree）。 */
export function parseBatchJson(raw: string, existing: readonly BoardCard[]): { cards: BoardCard[]; error?: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { cards: [], error: '請貼上 JSON 內容' }
  const stripped = trimmed
    .replace(/^```(?:json|jsonc)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim()

  let parsed: unknown
  try {
    parsed = JSON.parse(stripped)
  } catch (err) {
    return { cards: [], error: `JSON 格式錯誤：${err instanceof Error ? err.message : String(err)}` }
  }

  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : null
  if (!list || list.length === 0) {
    return { cards: [], error: 'JSON 必須為卡片物件或陣列' }
  }

  const now = Date.now()
  const running = [...existing]
  const created: BoardCard[] = []

  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const o = item as Record<string, unknown>
    const rawId = typeof o.id === 'string' && o.id.trim() ? o.id.trim().slice(0, 32) : ''
    const id = rawId && !running.some((c) => c.id === rawId) ? rawId : makeCardId(running)
    const title = typeof o.title === 'string' && o.title.trim() ? o.title.trim().slice(0, 120) : `未命名任務 ${id}`
    const prompt =
      typeof o.prompt === 'string' && o.prompt.trim()
        ? o.prompt.trim()
        : typeof o.description === 'string' && o.description.trim()
          ? o.description.trim()
          : title
    const wsId = typeof o.workspaceId === 'string' && o.workspaceId.trim() ? o.workspaceId.trim() : typeof o.workspace_id === 'string' && o.workspace_id.trim() ? o.workspace_id.trim() : null
    const wsName = typeof o.workspaceName === 'string' && o.workspaceName.trim() ? o.workspaceName.trim() : typeof o.workspace === 'string' && o.workspace.trim() ? o.workspace.trim() : null
    const branch = typeof o.branch === 'string' && o.branch.trim() ? o.branch.trim() : null
    const card: BoardCard = {
      id,
      title,
      prompt,
      agent: (o.workspaceCreated === true || typeof o.taskId === 'string') && (!o.agent || typeof o.agent !== 'string' || !o.agent.trim())
        ? ''
        : normalizeAgent(o.agent),
      model: typeof o.model === 'string' ? o.model.trim() : '',
      effort: typeof o.effort === 'string' ? o.effort.trim().toLowerCase() : '',
      parallel: o.parallel !== false,
      dependsOn: asStringArray(o.depends_on ?? o.dependsOn),
      autoStart: o.autoStart === true || o.auto_start === true,
      autoAccept: o.autoAccept === true || o.auto_accept === true,
      targetFiles: asStringArray(o.target_files ?? o.targetFiles),
      column: 'backlog',
      pickupState: 'idle',
      reviewStatus: null,
      workspaceMode: wsId || wsName ? 'existing' : 'auto',
      workspaceId: wsId,
      workspaceName: wsName,
      branch,
      project: typeof o.project === 'string' ? o.project.trim() : null,
      createdAt: now + i,
      updatedAt: now + i
    }
    running.push(card)
    created.push(card)
  }

  // 匯入的相依若會形成環就丟棄該條邊，避免永遠卡死
  const all = [...existing, ...created]
  for (const c of created) c.dependsOn = c.dependsOn.filter((d) => {
    const others = all.map((x) => (x.id === c.id ? { ...x, dependsOn: [] } : x))
    return !wouldCreateCycle(others, c.id, d)
  })
  if (created.length === 0) return { cards: [], error: '找不到可匯入的卡片資料' }
  return { cards: created }
}

/** 組合送給 Agent 的最終 Prompt：開新對話時以標題置頂作為對話命名，末尾附帶 targetFiles 修改範圍限制。 */
export function buildFinalPrompt(card: BoardCard): string {
  const title = card.title.trim()
  const rawBody = card.prompt.trim()
  let base = rawBody || title
  if (!card.targetSessionId && title && rawBody && rawBody !== title && !rawBody.startsWith(title) && !rawBody.startsWith(`【${title}】`)) {
    base = `【${title}】\n${rawBody}`
  }
  if (card.mergeBranches?.length) {
    const merges = card.mergeBranches.map((b) => `- ${b}`).join('\n')
    base += `\n\n【前置分支合併】\n開始前請先將以下分支合併進目前工作樹，有衝突請先解決：\n${merges}`
  }
  if (!card.targetFiles.length) return base
  const list = card.targetFiles.map((f) => `- ${f}`).join('\n')
  return `${base}\n\n【修改範圍限制】\n請嚴格將檔案變更限制在以下目標路徑內，避免修改範圍外的檔案：\n${list}`
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderInlineMd(raw: string): string {
  // 先抽出行內程式碼，避免內部符號被誤當成粗斜體
  const codes: string[] = []
  let text = escapeHtml(raw).replace(/`([^`\n]+)`/g, (_, code: string) => {
    const idx = codes.length
    codes.push(`<code>${code}</code>`)
    return `\u0000CODE${idx}\u0000`
  })
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
  text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>')
  return text.replace(/\u0000CODE(\d+)\u0000/g, (_, idx: string) => codes[Number(idx)] ?? '')
}

/** 輕量且安全（HTML 轉義）的 Markdown 轉 HTML，供便利貼卡片與任務細節預覽使用。 */
export function renderMarkdown(md: string): string {
  const src = md.replace(/\r\n/g, '\n').trim()
  if (!src) return ''
  const lines = src.split('\n')
  const out: string[] = []
  let inCode = false
  let codeBuf: string[] = []
  let listTag: 'ul' | 'ol' | null = null

  const closeList = (): void => {
    if (listTag) {
      out.push(`</${listTag}>`)
      listTag = null
    }
  }

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      closeList()
      if (!inCode) {
        inCode = true
        codeBuf = []
      } else {
        out.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`)
        inCode = false
      }
      continue
    }
    if (inCode) {
      codeBuf.push(line)
      continue
    }

    const trimmed = line.trim()
    if (!trimmed) {
      closeList()
      continue
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed)
    if (heading) {
      closeList()
      const lvl = heading[1].length
      out.push(`<h${lvl}>${renderInlineMd(heading[2])}</h${lvl}>`)
      continue
    }

    const quote = /^>\s?(.*)$/.exec(trimmed)
    if (quote) {
      closeList()
      out.push(`<blockquote>${renderInlineMd(quote[1])}</blockquote>`)
      continue
    }

    const check = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(trimmed)
    if (check) {
      if (listTag !== 'ul') {
        closeList()
        listTag = 'ul'
        out.push('<ul class="md-checks">')
      }
      const checked = check[1].toLowerCase() === 'x'
      out.push(`<li class="${checked ? 'is-done' : ''}">${checked ? '☑' : '☐'} ${renderInlineMd(check[2])}</li>`)
      continue
    }

    const ul = /^[-*]\s+(.+)$/.exec(trimmed)
    if (ul) {
      if (listTag !== 'ul') {
        closeList()
        listTag = 'ul'
        out.push('<ul>')
      }
      out.push(`<li>${renderInlineMd(ul[1])}</li>`)
      continue
    }

    const ol = /^\d+\.\s+(.+)$/.exec(trimmed)
    if (ol) {
      if (listTag !== 'ol') {
        closeList()
        listTag = 'ol'
        out.push('<ol>')
      }
      out.push(`<li>${renderInlineMd(ol[1])}</li>`)
      continue
    }

    closeList()
    out.push(`<p>${renderInlineMd(trimmed)}</p>`)
  }

  if (inCode) {
    out.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`)
  }
  closeList()
  return out.join('')
}

/** 還原與清洗儲存資料（board.v1）。 */
export function sanitizeBoardState(raw: unknown): BoardState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyBoard()
  const r = raw as Record<string, unknown>
  const cardsRaw = Array.isArray(r.cards) ? r.cards : []
  const validCols = new Set<BoardColumn>(['backlog', 'ready', 'working', 'review', 'done'])
  const validPickup = new Set<PickupState>(['idle', 'preparing', 'pending_pickup', 'walking_pickup', 'error'])
  const validReview = new Set(['done', 'waiting', 'blocked', 'timeout'])
  const cards: BoardCard[] = []
  const seen = new Set<string>()

  for (const item of cardsRaw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const o = item as Record<string, unknown>
    const id = typeof o.id === 'string' && o.id.trim() ? o.id.trim().slice(0, 32) : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    const col = validCols.has(o.column as BoardColumn) ? (o.column as BoardColumn) : 'backlog'
    let pickup = validPickup.has(o.pickupState as PickupState) ? (o.pickupState as PickupState) : 'idle'
    // 重新載入時若卡在 walking_pickup，退回 pending_pickup
    if (pickup === 'walking_pickup') pickup = col === 'ready' ? 'pending_pickup' : 'idle'
    const review = typeof o.reviewStatus === 'string' && validReview.has(o.reviewStatus) ? (o.reviewStatus as ReviewStatus) : null
    cards.push({
      id,
      title: typeof o.title === 'string' && o.title.trim() ? o.title.trim().slice(0, 120) : id,
      prompt: typeof o.prompt === 'string' ? o.prompt : '',
      agent: (o.workspaceCreated === true || typeof o.taskId === 'string') && (!o.agent || typeof o.agent !== 'string' || !o.agent.trim())
        ? ''
        : normalizeAgent(o.agent),
      model: typeof o.model === 'string' ? o.model : '',
      effort: typeof o.effort === 'string' ? o.effort : '',
      parallel: o.parallel !== false,
      dependsOn: asStringArray(o.dependsOn),
      autoStart: o.autoStart === true,
      autoAccept: o.autoAccept === true,
      baseBranch: typeof o.baseBranch === 'string' && o.baseBranch.trim() ? o.baseBranch.trim() : null,
      mergeBranches: asStringArray(o.mergeBranches),
      targetFiles: asStringArray(o.targetFiles),
      column: col,
      pickupState: pickup,
      pickupError: typeof o.pickupError === 'string' ? o.pickupError : undefined,
      reviewStatus: review,
      workspaceMode: o.workspaceMode === 'existing' ? 'existing' : 'auto',
      workspaceCreated: o.workspaceCreated === true,
      workspaceId: typeof o.workspaceId === 'string' ? o.workspaceId : null,
      workspaceName: typeof o.workspaceName === 'string' ? o.workspaceName : null,
      branch: typeof o.branch === 'string' ? o.branch : null,
      terminalId: typeof o.terminalId === 'string' ? o.terminalId : null,
      sessionId: typeof o.sessionId === 'string' ? o.sessionId : null,
      targetSessionId: typeof o.targetSessionId === 'string' && o.targetSessionId.trim() ? o.targetSessionId.trim() : null,
      surface: o.surface === 'chat' || o.surface === 'terminal' ? o.surface : '',
      project: typeof o.project === 'string' ? o.project : null,
      assignedCharId: typeof o.assignedCharId === 'string' ? o.assignedCharId : null,
      createdBy: typeof o.createdBy === 'string' && o.createdBy.trim() ? o.createdBy.trim() : null,
      executionRole: typeof o.executionRole === 'string' && o.executionRole.trim() ? o.executionRole.trim() : null,
      orcaStatus: o.orcaStatus === 'working' || o.orcaStatus === 'blocked' || o.orcaStatus === 'waiting' || o.orcaStatus === 'done' ? o.orcaStatus : null,
      orcaTaskText: typeof o.orcaTaskText === 'string' && o.orcaTaskText.trim() ? o.orcaTaskText.trim() : null,
      createdAt: typeof o.createdAt === 'number' && Number.isFinite(o.createdAt) ? o.createdAt : Date.now(),
      updatedAt: typeof o.updatedAt === 'number' && Number.isFinite(o.updatedAt) ? o.updatedAt : Date.now(),
      startedAt: typeof o.startedAt === 'number' && Number.isFinite(o.startedAt) ? o.startedAt : undefined,
      launchedAt: typeof o.launchedAt === 'number' && Number.isFinite(o.launchedAt) ? o.launchedAt : undefined,
      taskId: typeof o.taskId === 'string' && o.taskId.trim() ? o.taskId.trim() : null,
      creatorId: typeof o.creatorId === 'string' && o.creatorId.trim() ? o.creatorId.trim() : null,
      assigneeId: typeof o.assigneeId === 'string' && o.assigneeId.trim() ? o.assigneeId.trim() : null,
      creatorKind: o.creatorKind === 'bot' || o.creatorKind === 'user' || o.creatorKind === 'system' || o.creatorKind === 'unknown' ? o.creatorKind : null,
      creatorLabel: typeof o.creatorLabel === 'string' && o.creatorLabel.trim() ? o.creatorLabel.trim() : null,
      creatorColor: typeof o.creatorColor === 'string' && o.creatorColor.trim() ? o.creatorColor.trim() : null,
      taskStatus: o.taskStatus === 'queued' || o.taskStatus === 'working' || o.taskStatus === 'review' || o.taskStatus === 'done' || o.taskStatus === 'blocked' ? o.taskStatus : null,
      dispatchedUpdatedAt: typeof o.dispatchedUpdatedAt === 'string' && o.dispatchedUpdatedAt.trim() ? o.dispatchedUpdatedAt.trim() : null
    })
  }

  return {
    version: 1,
    cards,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now()
  }
}

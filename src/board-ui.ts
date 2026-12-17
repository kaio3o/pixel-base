// 全畫面 5 區任務白板 UI（單張新增、JSON 批次匯入、卡片編輯、拖放、防呆鎖頭與衝突警告）。

import {
  AGENT_OPTIONS,
  BOARD_COLUMNS,
  DEFAULT_EFFORTS,
  agentColor,
  agentLabel,
  getBlockingDeps,
  wouldCreateCycle,
  getTargetFileConflicts,
  makeCardId,
  parseBatchJson,
  renderMarkdown,
  stickyPalette
} from './board'
import type { BoardCard, BoardColumn } from './board'
import type { WorkspaceInfo } from './feed'
import { renderDag } from './dag-view'
import { CustomSelect, closeActiveCustomSelect } from './custom-select'

export interface AgentOption {
  id: string
  label: string
  isDefault?: boolean
}

export interface ProjectOption {
  id: string
  name: string
}

export interface SessionOption {
  sessionId: string
  terminalId: string | null
  title: string
  agent: string
  workspaceId: string | null
  workspaceName: string | null
  state: string
  kind: 'chat' | 'terminal'
}

export interface BoardCallbacks {
  onClose(): void
  onChange(): void
  onMoveToReady(card: BoardCard): void
  onFocusTerminal(terminalId: string): void
  onOpenWorkspace(workspaceId: string, name: string, branch: string): void
  onSendInstruction(card: BoardCard, text: string): Promise<boolean>
  onCancelTask(card: BoardCard, removeWorktree: boolean): Promise<boolean>
  onRejectReview(card: BoardCard, feedback: string): void
  fetchProjects(): Promise<ProjectOption[]>
  fetchAgents(): Promise<AgentOption[]>
  fetchModels(agent: string): Promise<{ models: string[]; efforts: string[]; reason?: string }>
  fetchWorkspaces(): Promise<WorkspaceInfo[]>
  fetchSessions(ws: { workspaceId: string; workspaceName: string; workspaceKind: string; branch: string }): Promise<SessionOption[]>
}

const COL_MARKER_HEX: Record<BoardColumn, string> = {
  backlog: '#2563eb',
  ready: '#dc2626',
  working: '#15803d',
  review: '#7c3aed',
  done: '#334155'
}

const NOTE_TILTS = ['-1.2deg', '0.8deg', '-0.5deg', '1.1deg', '-0.9deg', '0.4deg']

function markerUnderlineSvg(hex: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 10" preserveAspectRatio="none"><path d="M2 6 C40 2, 90 9, 178 4" stroke="${hex}" stroke-width="2.6" stroke-linecap="round" fill="none"/></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

const REVIEW_BADGE: Record<string, { text: string; cls: string }> = {
  done: { text: '待驗收', cls: 'rev-done' },
  waiting: { text: '需確認 ?', cls: 'rev-wait' },
  blocked: { text: '卡住 !', cls: 'rev-block' },
  timeout: { text: '逾時 !', cls: 'rev-block' }
}

const PICKUP_LABEL: Record<string, string> = {
  preparing: '建立 Worktree 中…',
  pending_pickup: '待小人領取（返回辦公室觸發）',
  walking_pickup: '小人前往白板領取中…',
  error: 'Worktree 建立失敗'
}

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id)
  if (!node) throw new Error(`missing #${id}`)
  return node as T
}

export class BoardOverlay {
  private readonly root = byId<HTMLDivElement>('boardOverlay')
  private readonly colsEl = byId<HTMLDivElement>('boardCols')
  private readonly viewBoardBtn = byId<HTMLButtonElement>('boardViewBoard')
  private readonly viewDagBtn = byId<HTMLButtonElement>('boardViewDag')
  private dagMode = false
  private cancelFlip: (() => void) | null = null
  private readonly summaryEl = byId<HTMLSpanElement>('boardSummary')
  private readonly noticeEl = byId<HTMLDivElement>('boardNotice')
  private readonly closeBtn = byId<HTMLButtonElement>('boardClose')
  private readonly addBtn = byId<HTMLButtonElement>('boardAdd')
  private readonly importBtn = byId<HTMLButtonElement>('boardImportBtn')
  private readonly importModal = byId<HTMLDivElement>('boardImportModal')
  private readonly importText = byId<HTMLTextAreaElement>('boardImportText')
  private readonly importErr = byId<HTMLDivElement>('boardImportErr')
  private readonly importConfirm = byId<HTMLButtonElement>('boardImportConfirm')
  private readonly importCancel = byId<HTMLButtonElement>('boardImportCancel')

  // 批次匯入 Modal

  // 編輯 Modal
  private readonly editModal = byId<HTMLDivElement>('boardEditModal')
  private readonly editForm = byId<HTMLFormElement>('boardEditForm')
  private readonly editHeader = byId<HTMLElement>('boardEditHeader')
  private readonly editBadge = byId<HTMLSpanElement>('boardEditBadge')
  private readonly fCloseBtn = byId<HTMLButtonElement>('bfCloseBtn')
  private readonly fTitle = byId<HTMLInputElement>('bfTitle')
  private readonly fTitleToggle = byId<HTMLButtonElement>('bfTitleToggle')
  private readonly fTitleMenu = byId<HTMLDivElement>('bfTitleMenu')
  private readonly fTitleHint = byId<HTMLDivElement>('bfTitleHint')
  private readonly fPrompt = byId<HTMLTextAreaElement>('bfPrompt')
  private readonly fMdEditBtn = byId<HTMLButtonElement>('bfMdEdit')
  private readonly fMdPreviewBtn = byId<HTMLButtonElement>('bfMdPreviewBtn')
  private readonly fPromptPreview = byId<HTMLDivElement>('bfPromptPreview')
  private readonly ctxMenu = byId<HTMLDivElement>('boardCtxMenu')
  private readonly fAgent = byId<HTMLSelectElement>('bfAgent')
  private readonly fModel = byId<HTMLSelectElement>('bfModel')
  private readonly fModelCustom = byId<HTMLInputElement>('bfModelCustom')
  private readonly fModelHint = byId<HTMLDivElement>('bfModelHint')
  private readonly fEffort = byId<HTMLSelectElement>('bfEffort')
  private readonly fColumn = byId<HTMLSelectElement>('bfColumn')
  private readonly fProject = byId<HTMLSelectElement>('bfProject')
  private readonly fProjRefresh = byId<HTMLButtonElement>('bfProjRefresh')
  private readonly fWorkspace = byId<HTMLSelectElement>('bfWorkspace')
  private readonly fWsRefresh = byId<HTMLButtonElement>('bfWsRefresh')
  private readonly fFiles = byId<HTMLTextAreaElement>('bfFiles')
  private readonly fDeps = byId<HTMLDivElement>('bfDeps')
  private readonly fAutoStart = byId<HTMLInputElement>('bfAutoStart')
  private readonly fAutoAccept = byId<HTMLInputElement>('bfAutoAccept')
  private readonly fMetaWrap = byId<HTMLDivElement>('bfMetaWrap')
  private readonly fMeta = byId<HTMLDivElement>('bfMeta')
  private readonly fErr = byId<HTMLDivElement>('bfErr')
  private readonly fJump = byId<HTMLDivElement>('bfJump')
  private readonly fFocusBtn = byId<HTMLButtonElement>('bfFocusBtn')
  private readonly fOpenBtn = byId<HTMLButtonElement>('bfOpenBtn')
  private readonly fDeleteBtn = byId<HTMLButtonElement>('bfDeleteBtn')
  private readonly fCancelBtn = byId<HTMLButtonElement>('bfCancelBtn')

  private cards: BoardCard[] = []
  private editingId: string | null = null
  private lastFocusedEl: HTMLElement | null = null
  private draggingId: string | null = null
  private noticeTimer: ReturnType<typeof setTimeout> | undefined
  private readonly modelCache = new Map<string, { models: string[]; efforts: string[]; reason?: string }>()
  private workspaces: WorkspaceInfo[] = []
  private projects: ProjectOption[] = []
  private installedAgents: AgentOption[] = []
  private sessions: SessionOption[] = []
  private selectedSessionId: string | null = null
  private titleFiltering = false
  private readonly customSelects: CustomSelect[]

  constructor(private readonly cb: BoardCallbacks) {
    this.customSelects = [
      this.fColumn,
      this.fAgent,
      this.fModel,
      this.fEffort,
      this.fProject,
      this.fWorkspace
    ].map((sel) => new CustomSelect(sel))
    this.closeBtn.addEventListener('click', () => this.close())
    this.addBtn.addEventListener('click', () => this.createSingleCard())
    this.importBtn.addEventListener('click', () => this.openImport())
    this.importCancel.addEventListener('click', () => this.closeImport())
    this.importConfirm.addEventListener('click', () => this.confirmImport())
    this.importModal.addEventListener('click', (e) => {
      if (e.target === this.importModal) this.closeImport()
    })

    this.fAgent.addEventListener('change', () => {
      void this.populateModels(this.fAgent.value, '', this.fEffort.value)
    })
    this.fProjRefresh.addEventListener('click', () => {
      const c = this.cards.find((x) => x.id === this.editingId)
      void this.populateProjects(c ?? null, true)
    })
    this.fWsRefresh.addEventListener('click', () => {
      const c = this.cards.find((x) => x.id === this.editingId)
      void this.populateWorkspaces(c ?? null, true)
    })
    this.fWorkspace.addEventListener('change', () => {
      const ws = this.workspaces.find((w) => w.id === this.fWorkspace.value)
      if (ws?.project) this.selectProjectValue(ws.project)
      void this.refreshSessionsForSelectedWorkspace()
    })
    this.fTitle.addEventListener('focus', () => {
      this.titleFiltering = false
      this.openTitleMenu()
    })
    this.fTitle.addEventListener('input', () => {
      this.titleFiltering = true
      // 改寫標題若不再符合原既有對話，自動切換回「以此標題開新對話」
      if (this.selectedSessionId) {
        const cur = this.sessions.find((s) => s.sessionId === this.selectedSessionId)
        if (!cur || cur.title !== this.fTitle.value.trim()) {
          this.selectedSessionId = null
        }
      }
      this.updateTitleHint()
      this.renderTitleMenu()
    })
    this.fTitleToggle.addEventListener('click', (e) => {
      e.preventDefault()
      if (this.fTitleMenu.hidden) {
        this.titleFiltering = false
        this.openTitleMenu()
        this.fTitle.focus()
      } else {
        this.fTitleMenu.hidden = true
      }
    })
    this.editForm.addEventListener('click', (e) => {
      const target = e.target as HTMLElement
      if (!target.closest('.b-combo')) this.fTitleMenu.hidden = true
    })
    this.fMdEditBtn.addEventListener('click', () => this.setPromptPreview(false))
    this.fMdPreviewBtn.addEventListener('click', () => this.setPromptPreview(true))

    // 白板右鍵選單（空白處與欄位）
    this.colsEl.addEventListener('contextmenu', (e) => {
      const target = e.target as HTMLElement
      if (target.closest('.b-card')) return // 卡片自己的右鍵事件處理
      e.preventDefault()
      const colEl = target.closest<HTMLElement>('.b-col')
      const colId = (colEl?.dataset.col as BoardColumn | undefined) ?? 'backlog'
      this.openBoardContextMenu(e.clientX, e.clientY, colId)
    })
    window.addEventListener('pointerdown', (e) => {
      if (!this.ctxMenu.hidden && !this.ctxMenu.contains(e.target as Node)) {
        this.closeContextMenu()
      }
    })
    window.addEventListener('resize', () => this.closeContextMenu())
    this.fModel.addEventListener('change', () => {
      if (this.fModel.value !== '__custom__') this.fModelCustom.value = ''
      this.fModelCustom.hidden = this.fModel.value !== '__custom__'
    })
    this.editForm.addEventListener('submit', (e) => {
      e.preventDefault()
      this.saveEdit()
    })
    this.fCloseBtn.addEventListener('click', () => this.closeEdit())
    this.fCancelBtn.addEventListener('click', () => this.closeEdit())
    this.fDeleteBtn.addEventListener('click', () => this.deleteEditing())
    this.editModal.addEventListener('click', (e) => {
      if (e.target === this.editModal) this.closeEdit()
    })
    this.fFocusBtn.addEventListener('click', () => {
      const c = this.cards.find((x) => x.id === this.editingId)
      if (c?.terminalId) this.cb.onFocusTerminal(c.terminalId)
    })
    this.fOpenBtn.addEventListener('click', () => {
      const c = this.cards.find((x) => x.id === this.editingId)
      if (c && (c.workspaceId || c.workspaceName)) {
        this.cb.onOpenWorkspace(c.workspaceId ?? '', c.workspaceName ?? '', c.branch ?? '')
      }
    })
  }

  get isOpen(): boolean {
    return !this.root.hidden
  }

  get hasModalOpen(): boolean {
    return !this.editModal.hidden || !this.importModal.hidden
  }

  setCards(cards: BoardCard[]): void {
    this.cards = cards
    if (this.isOpen) this.render()
  }

  open(): void {
    this.root.hidden = false
    this.render()
  }

  close(): void {
    if (this.root.hidden) return
    this.cancelFlip?.()
    this.closeContextMenu()
    this.closeEdit()
    this.closeImport()
    this.root.hidden = true
    this.cb.onClose()
  }

  handleEscape(): boolean {
    if (!this.isOpen) return false
    if (!this.ctxMenu.hidden) {
      this.closeContextMenu()
      return true
    }
    if (closeActiveCustomSelect()) return true
    if (!this.editModal.hidden) {
      this.closeEdit()
      return true
    }
    if (!this.importModal.hidden) {
      this.closeImport()
      return true
    }
    this.close()
    return true
  }

  showNotice(text: string, tone: 'info' | 'warn' | 'error' = 'info'): void {
    this.noticeEl.textContent = text
    this.noticeEl.dataset.tone = tone
    this.noticeEl.hidden = false
    clearTimeout(this.noticeTimer)
    this.noticeTimer = setTimeout(() => {
      this.noticeEl.hidden = true
    }, 4500)
  }

  /** 切換視圖前先複製舊畫面，保留 grid 排版與捲動位置，作為翻轉動畫的正面。 */
  private snapshotForFlip(): HTMLElement | null {
    this.cancelFlip?.()
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null
    const host = this.colsEl.offsetParent as HTMLElement | null
    if (!host) return null
    const snap = this.colsEl.cloneNode(true) as HTMLElement
    snap.removeAttribute('id')
    snap.classList.add('wb-flip-snap')
    snap.setAttribute('aria-hidden', 'true')
    Object.assign(snap.style, {
      left: `${this.colsEl.offsetLeft}px`,
      top: `${this.colsEl.offsetTop}px`,
      width: `${this.colsEl.offsetWidth}px`,
      height: `${this.colsEl.offsetHeight}px`
    })
    host.append(snap)
    // cloneNode 不會複製捲動偏移，需於掛載後同步
    snap.scrollLeft = this.colsEl.scrollLeft
    snap.scrollTop = this.colsEl.scrollTop
    const srcLists = this.colsEl.querySelectorAll<HTMLElement>('.b-col-list, .b-dag')
    const dstLists = snap.querySelectorAll<HTMLElement>('.b-col-list, .b-dag')
    for (let i = 0; i < srcLists.length && i < dstLists.length; i++) {
      dstLists[i].scrollLeft = srcLists[i].scrollLeft
      dstLists[i].scrollTop = srcLists[i].scrollTop
    }
    return snap
  }

  /** 雙面白板翻轉：以正中間水平軸為支點，從上往下旋轉 180°（舊面 0°→-90°，新面 90°→0°）。 */
  private playFlip(snap: HTMLElement): void {
    const cols = this.colsEl
    const halfOutMs = 240
    const halfInMs = 260
    let finished = false
    let inAnim: Animation | null = null

    cols.classList.add('is-flipping')
    cols.style.visibility = 'hidden'
    cols.style.pointerEvents = 'none'

    const cleanup = (): void => {
      if (finished) return
      finished = true
      if (this.cancelFlip === abort) this.cancelFlip = null
      snap.remove()
      cols.classList.remove('is-flipping')
      cols.style.visibility = ''
      cols.style.pointerEvents = ''
    }

    const abort = (): void => {
      outAnim.cancel()
      inAnim?.cancel()
      cleanup()
    }
    this.cancelFlip = abort

    const outAnim = snap.animate(
      [
        {
          transform: 'perspective(1600px) rotateX(0deg) scale(1)',
          filter: 'brightness(1)',
          boxShadow: '0 2px 6px rgba(15,23,42,.06)'
        },
        {
          transform: 'perspective(1600px) rotateX(-90deg) scale(0.95)',
          filter: 'brightness(0.76)',
          boxShadow: '0 24px 40px rgba(15,23,42,.34)'
        }
      ],
      { duration: halfOutMs, easing: 'cubic-bezier(0.45, 0, 0.85, 0.5)', fill: 'forwards' }
    )

    outAnim.oncancel = cleanup
    outAnim.onfinish = () => {
      if (finished) return
      snap.remove()
      cols.style.visibility = ''
      inAnim = cols.animate(
        [
          {
            transform: 'perspective(1600px) rotateX(90deg) scale(0.95)',
            filter: 'brightness(0.8)'
          },
          {
            transform: 'perspective(1600px) rotateX(0deg) scale(1)',
            filter: 'brightness(1)'
          }
        ],
        { duration: halfInMs, easing: 'cubic-bezier(0.15, 0.5, 0.2, 1)' }
      )
      inAnim.onfinish = cleanup
      inAnim.oncancel = cleanup
    }
  }

  render(): void {
    const conflicts = getTargetFileConflicts(this.cards)
    const activeCount = this.cards.filter((c) => c.column !== 'done').length
    const readyCount = this.cards.filter((c) => c.column === 'ready').length
    const conflictCount = conflicts.size
    const parts = [`活躍 ${activeCount} 張`]
    if (readyCount > 0) parts.push(`待領取 ${readyCount} 張`)
    if (conflictCount > 0) parts.push(`⚠️ 路徑衝突 ${conflictCount} 張`)
    this.summaryEl.textContent = parts.join(' · ')

    this.colsEl.classList.remove('is-dragging')
    for (const [btn, dag] of [[this.viewBoardBtn, false], [this.viewDagBtn, true]] as const) {
      btn.classList.toggle('is-on', this.dagMode === dag)
      btn.setAttribute('aria-pressed', String(this.dagMode === dag))
      btn.onclick = () => {
        if (this.dagMode === dag) return
        const snap = this.snapshotForFlip()
        this.dagMode = dag
        this.render()
        if (snap) this.playFlip(snap)
      }
    }
    this.colsEl.replaceChildren()
    if (this.dagMode) {
      this.colsEl.append(
        renderDag(this.cards, {
          onOpen: (id) => this.openEdit(id),
          onLink: (from, to) => {
            const target = this.cards.find((c) => c.id === to)
            if (!target) return
            target.dependsOn = [...target.dependsOn, from]
            target.updatedAt = Date.now()
            this.cb.onChange()
            this.render()
          },
          onUnlink: (from, to) => {
            const target = this.cards.find((c) => c.id === to)
            if (!target) return
            target.dependsOn = target.dependsOn.filter((d) => d !== from)
            target.updatedAt = Date.now()
            this.cb.onChange()
            this.render()
          },
          onNotice: (msg) => this.showNotice(msg, 'warn')
        })
      )
      return
    }
    for (const col of BOARD_COLUMNS) {
      const colCards = this.cards.filter((c) => c.column === col.id)
      const sec = document.createElement('section')
      sec.className = `b-col b-col-${col.id}`
      sec.dataset.col = col.id

      const head = document.createElement('div')
      head.className = 'b-col-head'
      const title = document.createElement('div')
      title.className = 'b-col-title'
      title.textContent = col.label
      const cnt = document.createElement('span')
      cnt.className = 'b-col-count'
      cnt.textContent = String(colCards.length)
      head.append(title, cnt)

      const hint = document.createElement('div')
      hint.className = 'b-col-hint'
      hint.textContent = col.hint

      const underline = document.createElement('div')
      underline.className = 'b-col-underline'
      underline.style.backgroundImage = markerUnderlineSvg(COL_MARKER_HEX[col.id])

      const list = document.createElement('div')
      list.className = 'b-list'
      list.addEventListener('dragover', (e) => {
        e.preventDefault()
        sec.classList.add('drag-over')
      })
      list.addEventListener('dragleave', (e) => {
        if (!sec.contains(e.relatedTarget as Node | null)) sec.classList.remove('drag-over')
      })
      list.addEventListener('drop', (e) => {
        e.preventDefault()
        sec.classList.remove('drag-over')
        const cardId = this.draggingId || e.dataTransfer?.getData('text/plain') || ''
        this.draggingId = null
        this.colsEl.classList.remove('is-dragging')
        if (cardId) this.moveCard(cardId, col.id)
      })

      if (colCards.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'b-empty'
        empty.textContent = col.id === 'backlog' ? '從下方便利貼本撕一張貼上來' : '將便利貼拖曳貼至此區'
        list.append(empty)
      } else {
        colCards.forEach((card, idx) => {
          list.append(this.buildCardEl(card, conflicts.get(card.id), idx))
        })
      }

      sec.append(head, underline, hint, list)
      this.colsEl.append(sec)
    }
  }

  private buildCardEl(
    card: BoardCard,
    conflict: { withCardIds: string[]; files: string[] } | undefined,
    index: number
  ): HTMLElement {
    const el = document.createElement('article')
    el.className = 'b-card'
    el.draggable = true
    const pal = stickyPalette(card.agent)
    el.style.setProperty('--ac', agentColor(card.agent))
    el.style.setProperty('--note-paper', pal.paper)
    el.style.setProperty('--note-head', pal.header)
    el.style.setProperty('--note-fold', pal.fold)
    el.style.setProperty('--note-border', pal.border)
    el.style.setProperty('--tilt', NOTE_TILTS[index % NOTE_TILTS.length])
    const blocking = getBlockingDeps(card, this.cards)
    if (blocking.length > 0) el.classList.add('is-blocked')
    if (conflict) el.classList.add('has-conflict')

    el.addEventListener('dragstart', (e) => {
      this.draggingId = card.id
      this.colsEl.classList.add('is-dragging')
      el.classList.add('dragging')
      e.dataTransfer?.setData('text/plain', card.id)
    })
    el.addEventListener('dragend', () => {
      this.draggingId = null
      this.colsEl.classList.remove('is-dragging')
      el.classList.remove('dragging')
    })
    el.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return
      this.closeContextMenu()
      this.openEdit(card.id)
    })
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.openCardContextMenu(e.clientX, e.clientY, card)
    })

    const top = document.createElement('div')
    top.className = 'b-card-top'
    const idTag = document.createElement('span')
    idTag.className = 'b-id'
    idTag.textContent = card.id
    top.append(idTag)
    if (card.agent) {
      const ag = document.createElement('span')
      ag.className = 'b-agent'
      ag.textContent = agentLabel(card.agent)
      top.append(ag)
    }
    if (card.model) {
      const md = document.createElement('span')
      md.className = 'b-pill'
      md.textContent = card.model
      md.title = card.effort ? `${card.model} (${card.effort})` : card.model
      top.append(md)
    }
    el.append(top)

    const title = document.createElement('div')
    title.className = 'b-title'
    title.textContent = card.title.trim() || '（未命名便條）'
    el.append(title)

    if (card.prompt && card.prompt !== card.title) {
      const desc = document.createElement('div')
      desc.className = 'b-desc b-md'
      desc.innerHTML = renderMarkdown(card.prompt)
      el.append(desc)
    }

    // 狀態徽章列
    const flags = document.createElement('div')
    flags.className = 'b-flags'

    if (card.taskStatus) {
      const status = document.createElement('span')
      status.className = 'b-flag'
      status.textContent = `Status: ${card.taskStatus}`
      flags.append(status)
    }

    if (card.creatorId) {
      const creator = document.createElement('span')
      creator.className = 'b-flag'
      const label = card.creatorLabel ? `${card.creatorLabel} · ` : ''
      creator.textContent = `Creator: ${label}${card.creatorId}`
      if (card.creatorColor) creator.style.setProperty('--dispatch-color', card.creatorColor)
      flags.append(creator)
    }

    if (card.assigneeId) {
      const assignee = document.createElement('span')
      assignee.className = 'b-flag'
      assignee.textContent = `Assignee: ${card.assigneeId}`
      flags.append(assignee)
    }

    if (blocking.length > 0) {
      const lock = document.createElement('span')
      lock.className = 'b-flag b-flag-lock'
      lock.textContent = `🔒 等待 ${blocking.join(', ')}`
      lock.title = `前置任務尚未進入已完成：${blocking.join(', ')}`
      flags.append(lock)
    }

    if (conflict) {
      const warn = document.createElement('span')
      warn.className = 'b-flag b-flag-warn'
      warn.textContent = `⚠️ 路徑衝突 (${conflict.withCardIds.join(', ')})`
      warn.title = `重疊目標路徑：${conflict.files.join(', ')}`
      flags.append(warn)
    }

    if (card.column === 'ready' && card.pickupState !== 'idle') {
      const p = document.createElement('span')
      p.className = `b-flag ${card.pickupState === 'error' ? 'b-flag-err' : 'b-flag-ready'}`
      p.textContent = card.pickupState === 'error' ? `❗ ${card.pickupError || PICKUP_LABEL.error}` : PICKUP_LABEL[card.pickupState]
      flags.append(p)
    }

    if (card.column === 'review' && card.reviewStatus && REVIEW_BADGE[card.reviewStatus]) {
      const info = REVIEW_BADGE[card.reviewStatus]
      const rev = document.createElement('span')
      rev.className = `b-flag ${info.cls}`
      rev.textContent = info.text
      flags.append(rev)
    }

    if (card.targetFiles.length > 0) {
      const tf = document.createElement('span')
      tf.className = 'b-flag b-flag-files'
      tf.textContent = `📄 ${card.targetFiles.length} 檔案`
      tf.title = card.targetFiles.join('\n')
      flags.append(tf)
    }

    if (card.targetSessionId) {
      const chatTag = document.createElement('span')
      chatTag.className = 'b-flag b-flag-reuse'
      chatTag.textContent = '💬 續聊既有對話'
      chatTag.title = card.targetSessionId
      flags.append(chatTag)
    }

    if (card.project) {
      const pr = document.createElement('span')
      pr.className = 'b-flag b-flag-files'
      pr.textContent = `📁 ${card.project}`
      flags.append(pr)
    }

    if (card.workspaceMode === 'existing' && (card.workspaceName || card.workspaceId)) {
      const reuse = document.createElement('span')
      reuse.className = 'b-flag b-flag-reuse'
      reuse.textContent = `♻️ 延續: ${card.workspaceName || card.workspaceId}`
      reuse.title = card.branch ? `延續既有工作樹 ${card.workspaceName || card.workspaceId} (${card.branch})` : '延續既有工作樹'
      flags.append(reuse)
    } else if (card.branch) {
      const br = document.createElement('span')
      br.className = 'b-flag b-flag-branch'
      br.textContent = `⎇ ${card.branch}`
      flags.append(br)
    }

    if (flags.childNodes.length > 0) el.append(flags)

    // 快捷按鈕列（working / review 跳轉，以及 backlog -> ready 快捷推進）
    const actions = document.createElement('div')
    actions.className = 'b-card-actions'
    if (card.column === 'backlog') {
      const goReady = document.createElement('button')
      goReady.type = 'button'
      goReady.className = 'b-btn-sm'
      goReady.textContent = '移入開始區 →'
      goReady.disabled = blocking.length > 0
      goReady.title = blocking.length > 0 ? `需先完成 ${blocking.join(', ')}` : '移入開始區並預建 Worktree'
      goReady.addEventListener('click', () => this.moveCard(card.id, 'ready'))
      actions.append(goReady)
    }
    if (card.column === 'working') {
      if (card.sessionId || card.targetSessionId) {
        const sendBtn = document.createElement('button')
        sendBtn.type = 'button'
        sendBtn.className = 'b-btn-sm'
        sendBtn.textContent = '💬 追加指令'
        sendBtn.addEventListener('click', () => this.promptSendInstruction(card))
        actions.append(sendBtn)
      }
    }
    if (card.column === 'working' || card.column === 'review') {
      if (card.terminalId) {
        const focusBtn = document.createElement('button')
        focusBtn.type = 'button'
        focusBtn.className = 'b-btn-sm'
        focusBtn.textContent = '聚焦終端機'
        focusBtn.addEventListener('click', () => this.cb.onFocusTerminal(card.terminalId!))
        actions.append(focusBtn)
      }
      if (card.workspaceId || card.workspaceName) {
        const openBtn = document.createElement('button')
        openBtn.type = 'button'
        openBtn.className = 'b-btn-sm'
        openBtn.textContent = '開啟工作區'
        openBtn.addEventListener('click', () => this.cb.onOpenWorkspace(card.workspaceId ?? '', card.workspaceName ?? '', card.branch ?? ''))
        actions.append(openBtn)
      }
    }
    if (card.column === 'review') {
      const rejectBtn = document.createElement('button')
      rejectBtn.type = 'button'
      rejectBtn.className = 'b-btn-sm'
      rejectBtn.textContent = '↩ 退回修改'
      rejectBtn.title = '沿用原 Worktree 與 Session 退回修改'
      rejectBtn.addEventListener('click', () => this.promptRejectReview(card))
      actions.append(rejectBtn)

      const doneBtn = document.createElement('button')
      doneBtn.type = 'button'
      doneBtn.className = 'b-btn-sm b-btn-done'
      doneBtn.textContent = '驗收完成 ✓'
      doneBtn.addEventListener('click', () => this.moveCard(card.id, 'done'))
      actions.append(doneBtn)
    }
    if (actions.childNodes.length > 0) el.append(actions)

    return el
  }

  moveCard(cardId: string, target: BoardColumn): void {
    const card = this.cards.find((c) => c.id === cardId)
    if (!card || card.column === target) return

    if (target === 'ready') {
      const blocking = getBlockingDeps(card, this.cards)
      if (blocking.length > 0) {
        this.showNotice(`無法移入開始區：前置任務 ${blocking.join(', ')} 尚未完成。`, 'warn')
        return
      }
    }

    const prev = card.column
    card.column = target
    card.updatedAt = Date.now()
    if (target === 'backlog') {
      card.pickupState = 'idle'
      card.pickupError = undefined
      card.autoStart = false // 拖回待命 = 取消自動啟動，避免被立刻重新排入
    } else if (target === 'ready') {
      card.reviewStatus = null
      this.cb.onMoveToReady(card)
    } else if (target === 'done') {
      card.pickupState = 'idle'
      card.reviewStatus = 'done'
      // 前置任務進 done 後，自動檢查並解鎖在 ready 等待的後續任務
      const unlocked: string[] = []
      for (const other of this.cards) {
        if (other.id === card.id || !other.dependsOn.includes(card.id)) continue
        if (getBlockingDeps(other, this.cards).length === 0) {
          unlocked.push(other.id)
          if (other.column === 'ready' && other.pickupState === 'idle') {
            other.pickupState = 'pending_pickup'
          }
        }
      }
      if (unlocked.length > 0) {
        this.showNotice(`任務 ${card.id} 已完成，已解鎖後續任務：${unlocked.join(', ')}`, 'info')
      }
    } else if (prev === 'ready' && target !== 'working') {
      card.pickupState = 'idle'
    }

    this.cb.onChange()
    this.render()
  }

  private createSingleCard(column: BoardColumn = 'backlog'): void {
    const now = Date.now()
    const card: BoardCard = {
      id: makeCardId(this.cards),
      title: '',
      prompt: '',
      agent: 'claude',
      model: '',
      effort: '',
      parallel: true,
      dependsOn: [],
      targetFiles: [],
      column,
      pickupState: 'idle',
      reviewStatus: null,
      createdAt: now,
      updatedAt: now
    }
    this.cards.push(card)
    this.cb.onChange()
    this.render()
    this.openEdit(card.id)
  }

  private duplicateCard(card: BoardCard): void {
    const now = Date.now()
    const copy: BoardCard = {
      ...card,
      id: makeCardId(this.cards),
      title: card.title ? `${card.title} (複製)` : '',
      dependsOn: [...card.dependsOn],
      targetFiles: [...card.targetFiles],
      column: 'backlog',
      pickupState: 'idle',
      pickupError: undefined,
      reviewStatus: null,
      terminalId: null,
      sessionId: null,
      targetSessionId: null,
      assignedCharId: null,
      startedAt: undefined,
      launchedAt: undefined,
      createdAt: now,
      updatedAt: now
    }
    this.cards.push(copy)
    this.cb.onChange()
    this.render()
    this.showNotice(`已複製便條 ${copy.id} 至待命區。`, 'info')
  }

  private closeContextMenu(): void {
    this.ctxMenu.hidden = true
    this.ctxMenu.replaceChildren()
  }

  private positionContextMenu(x: number, y: number): void {
    this.ctxMenu.hidden = false
    const rect = this.ctxMenu.getBoundingClientRect()
    const pad = 8
    const left = Math.min(x, Math.max(pad, window.innerWidth - rect.width - pad))
    const top = Math.min(y, Math.max(pad, window.innerHeight - rect.height - pad))
    this.ctxMenu.style.left = `${Math.round(left)}px`
    this.ctxMenu.style.top = `${Math.round(top)}px`
  }

  private addCtxItem(label: string, onClick: () => void, opts?: { danger?: boolean; disabled?: boolean; title?: string }): void {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = `b-ctx-item${opts?.danger ? ' is-danger' : ''}`
    btn.textContent = label
    if (opts?.disabled) btn.disabled = true
    if (opts?.title) btn.title = opts.title
    btn.addEventListener('click', () => {
      this.closeContextMenu()
      onClick()
    })
    this.ctxMenu.append(btn)
  }

  private addCtxSep(): void {
    const sep = document.createElement('div')
    sep.className = 'b-ctx-sep'
    this.ctxMenu.append(sep)
  }

  private addCtxLabel(text: string): void {
    const lbl = document.createElement('div')
    lbl.className = 'b-ctx-label'
    lbl.textContent = text
    this.ctxMenu.append(lbl)
  }

  private openCardContextMenu(x: number, y: number, card: BoardCard): void {
    this.ctxMenu.replaceChildren()
    this.addCtxLabel(`${card.id} · ${card.title.trim() || '未命名便條'}`)
    this.addCtxItem('✏️ 編輯便條', () => this.openEdit(card.id))
    this.addCtxItem('📄 複製便條', () => this.duplicateCard(card))

    if (card.column === 'working') {
      if (card.sessionId || card.targetSessionId) {
        this.addCtxItem('💬 追加補充指令', () => this.promptSendInstruction(card))
      }
    }
    if (card.column === 'review') {
      this.addCtxItem('↩ 退回修改（沿用原 Worktree/Session）', () => this.promptRejectReview(card))
      this.addCtxItem('✓ 驗收完成', () => this.moveCard(card.id, 'done'))
    }
    if (card.column === 'working' || card.column === 'review') {
      if (card.terminalId) this.addCtxItem('🖥 聚焦終端機', () => this.cb.onFocusTerminal(card.terminalId!))
      if (card.workspaceId || card.workspaceName) {
        this.addCtxItem('📂 開啟工作區', () => this.cb.onOpenWorkspace(card.workspaceId ?? '', card.workspaceName ?? '', card.branch ?? ''))
      }
    }
    if (card.column === 'ready' || card.column === 'working' || card.column === 'review' || card.workspaceId || card.workspaceName) {
      this.addCtxSep()
      this.addCtxItem('🛑 取消任務（保留 Worktree）', () => void this.cb.onCancelTask(card, false), { danger: true })
      if (card.workspaceId || card.workspaceName) {
        this.addCtxItem('🧹 取消任務並清理 Worktree', () => void this.cb.onCancelTask(card, true), { danger: true })
      }
    }

    this.addCtxSep()
    this.addCtxLabel('移至欄位')
    const blocking = getBlockingDeps(card, this.cards)
    for (const col of BOARD_COLUMNS) {
      if (col.id === card.column) continue
      const blockedReady = col.id === 'ready' && blocking.length > 0
      this.addCtxItem(
        blockedReady ? `🔒 ${col.label}（前置未完成）` : `→ ${col.label}`,
        () => this.moveCard(card.id, col.id),
        { disabled: blockedReady, title: blockedReady ? `需先完成 ${blocking.join(', ')}` : undefined }
      )
    }

    this.addCtxSep()
    this.addCtxItem(
      '🗑 刪除便條',
      () => {
        const idx = this.cards.findIndex((c) => c.id === card.id)
        if (idx >= 0) {
          this.cards.splice(idx, 1)
          this.cb.onChange()
          this.render()
        }
      },
      { danger: true }
    )
    this.positionContextMenu(x, y)
  }

  private openBoardContextMenu(x: number, y: number, colId: BoardColumn): void {
    this.ctxMenu.replaceChildren()
    const colMeta = BOARD_COLUMNS.find((c) => c.id === colId)
    this.addCtxLabel(colMeta ? `白板 · ${colMeta.label}` : '任務白板')
    this.addCtxItem(`＋ 在「${colMeta?.label ?? '待命'}」貼新便條`, () => this.createSingleCard(colId === 'working' ? 'backlog' : colId))
    this.addCtxItem('📥 貼上 JSON 批次匯入', () => this.openImport())
    this.addCtxSep()
    this.addCtxItem('← 返回辦公室', () => this.close())
    this.positionContextMenu(x, y)
  }

  private setPromptPreview(preview: boolean): void {
    this.fMdEditBtn.classList.toggle('is-active', !preview)
    this.fMdEditBtn.setAttribute('aria-selected', String(!preview))
    this.fMdPreviewBtn.classList.toggle('is-active', preview)
    this.fMdPreviewBtn.setAttribute('aria-selected', String(preview))
    this.fPrompt.hidden = preview
    this.fPromptPreview.hidden = !preview
    if (preview) {
      const html = renderMarkdown(this.fPrompt.value)
      this.fPromptPreview.innerHTML = html || '<p class="b-dim">（尚未輸入任務細節）</p>'
    }
  }

  private promptSendInstruction(card: BoardCard): void {
    this.openTextPrompt({
      title: `追加補充指令 · ${card.id}`,
      hint: '將透過 orca agent send --now 即時傳送給執行中的 Chat Agent：',
      placeholder: '輸入要補充的指示或修正要求…',
      confirmLabel: '送出指令',
      required: true,
      onConfirm: async (val) => {
        await this.cb.onSendInstruction(card, val)
      }
    })
  }

  private promptRejectReview(card: BoardCard): void {
    this.openTextPrompt({
      title: `退回修改 · ${card.id}`,
      hint: '將沿用原 Worktree 與 Session 續聊，並將卡片移回「開始區」由小人重新領取：',
      placeholder: '輸入退回修改意見（可留空，直接沿用原任務細節重試）…',
      confirmLabel: '退回開始區',
      required: false,
      onConfirm: (val) => {
        this.cb.onRejectReview(card, val)
      }
    })
  }

  private openTextPrompt(opts: {
    title: string
    hint: string
    placeholder: string
    confirmLabel: string
    required: boolean
    onConfirm: (val: string) => void | Promise<void>
  }): void {
    const modal = document.createElement('div')
    modal.className = 'b-modal'
    modal.setAttribute('role', 'dialog')
    modal.setAttribute('aria-modal', 'true')

    const box = document.createElement('div')
    box.className = 'b-dialog'
    const head = document.createElement('div')
    head.className = 'b-dialog-head'
    head.textContent = opts.title
    const hint = document.createElement('div')
    hint.className = 'b-dim'
    hint.textContent = opts.hint
    const ta = document.createElement('textarea')
    ta.className = 'b-textarea b-textarea-sm'
    ta.placeholder = opts.placeholder
    const err = document.createElement('div')
    err.className = 'b-err'
    err.hidden = true

    const foot = document.createElement('div')
    foot.className = 'b-dialog-foot'
    const right = document.createElement('div')
    right.className = 'b-foot-r'
    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'b-btn'
    cancelBtn.textContent = '取消'
    const okBtn = document.createElement('button')
    okBtn.type = 'button'
    okBtn.className = 'b-btn b-btn-primary'
    okBtn.textContent = opts.confirmLabel

    const cleanup = (): void => {
      window.removeEventListener('keydown', onKey)
      modal.remove()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        cleanup()
      }
    }
    cancelBtn.addEventListener('click', cleanup)
    modal.addEventListener('click', (e) => {
      if (e.target === modal) cleanup()
    })
    okBtn.addEventListener('click', () => {
      const val = ta.value.trim()
      if (opts.required && !val) {
        err.textContent = '請輸入內容'
        err.hidden = false
        return
      }
      cleanup()
      void opts.onConfirm(val)
    })

    right.append(cancelBtn, okBtn)
    foot.append(right)
    box.append(head, hint, ta, err, foot)
    modal.append(box)
    this.root.append(modal)
    window.addEventListener('keydown', onKey)
    ta.focus()
  }

  private openImport(): void {
    this.importErr.hidden = true
    this.importErr.textContent = ''
    this.importText.value = ''
    this.importModal.hidden = false
    this.importText.focus()
  }

  private closeImport(): void {
    this.importModal.hidden = true
  }

  private confirmImport(): void {
    const res = parseBatchJson(this.importText.value, this.cards)
    if (res.error) {
      this.importErr.textContent = res.error
      this.importErr.hidden = false
      return
    }
    this.cards.push(...res.cards)
    this.closeImport()
    this.cb.onChange()
    this.render()
    this.showNotice(`已匯入 ${res.cards.length} 張便條至待命區（不建立 Worktree）。`, 'info')
  }

  private openEdit(cardId: string): void {
    const card = this.cards.find((c) => c.id === cardId)
    if (!card) return
    this.lastFocusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
    this.editingId = cardId
    this.editHeader.textContent = '編輯便條'
    this.editBadge.textContent = card.id
    this.fTitle.value = card.title
    this.selectedSessionId = card.targetSessionId ?? null
    this.titleFiltering = false
    this.fTitleMenu.hidden = true
    this.updateTitleHint()
    this.fPrompt.value = card.prompt
    this.setPromptPreview(false)
    this.fColumn.value = card.column
    this.fFiles.value = card.targetFiles.join('\n')
    this.fAutoStart.checked = card.autoStart === true
    this.fAutoAccept.checked = card.autoAccept === true
    this.renderAgentSelect(card.agent)

    // 渲染相依卡片勾選清單
    this.fDeps.replaceChildren()
    const others = this.cards.filter((c) => c.id !== card.id)
    if (others.length === 0) {
      const none = document.createElement('span')
      none.className = 'b-dim'
      none.style.padding = '4px 6px'
      none.textContent = '目前沒有其他卡片可設定相依'
      this.fDeps.append(none)
    } else {
      for (const other of others) {
        const lbl = document.createElement('label')
        lbl.className = 'b-dep-opt'
        const chk = document.createElement('input')
        chk.type = 'checkbox'
        chk.value = other.id
        chk.checked = card.dependsOn.includes(other.id)
        // 勾了會形成環（對方直接或間接依賴本卡）就禁用
        if (!chk.checked && wouldCreateCycle(this.cards, card.id, other.id)) {
          chk.disabled = true
          lbl.title = '會形成循環相依'
        }
        const idBadge = document.createElement('span')
        idBadge.className = 'b-dep-id'
        idBadge.textContent = other.id
        const txt = document.createElement('span')
        txt.className = 'b-dep-title'
        txt.textContent = other.title
        txt.title = other.title
        lbl.append(chk, idBadge, txt)
        if (other.column === 'done') {
          const doneTag = document.createElement('span')
          doneTag.className = 'b-dep-done'
          doneTag.textContent = '已完成'
          lbl.append(doneTag)
        }
        this.fDeps.append(lbl)
      }
    }

    // 顯示 worktree / branch / terminal 資訊與跳轉按鈕
    const metaParts: string[] = []
    if (card.workspaceName) metaParts.push(`Worktree: ${card.workspaceName}`)
    if (card.branch) metaParts.push(`Branch: ${card.branch}`)
    if (card.terminalId) metaParts.push(`Terminal: ${card.terminalId}`)
    this.fMeta.textContent = metaParts.join(' · ')
    this.fMeta.hidden = metaParts.length === 0
    this.fErr.textContent = card.pickupError ? `上次啟動錯誤：${card.pickupError}` : ''
    this.fErr.hidden = !card.pickupError

    const showJump = (card.column === 'working' || card.column === 'review') && (!!card.terminalId || !!card.workspaceId || !!card.workspaceName)
    this.fJump.hidden = !showJump
    this.fMetaWrap.hidden = metaParts.length === 0 && !showJump
    this.fFocusBtn.disabled = !card.terminalId
    this.fOpenBtn.disabled = !card.workspaceId && !card.workspaceName

    this.editModal.hidden = false
    this.syncSelects()
    void this.populateAgents(card.agent).then(() => {
      void this.populateModels(this.fAgent.value, card.model, card.effort)
    })
    void this.populateProjects(card, false)
    void this.populateWorkspaces(card, false).then(() => {
      void this.refreshSessionsForSelectedWorkspace()
    })
  }

  private openTitleMenu(): void {
    this.renderTitleMenu()
    this.fTitleMenu.hidden = false
  }

  private updateTitleHint(): void {
    const title = this.fTitle.value.trim()
    if (this.selectedSessionId) {
      this.fTitleHint.textContent = `💬 將續聊既有對話（${this.selectedSessionId.slice(-8)}），修改標題可改開新對話`
    } else if (title) {
      this.fTitleHint.textContent = `✨ 預設以「${title}」作為新對話命名`
    } else {
      this.fTitleHint.textContent = '可輸入新標題開新對話，或點右側 ▾ 選擇既有對話'
    }
  }

  private async refreshSessionsForSelectedWorkspace(): Promise<void> {
    const pickedWsId = this.fWorkspace.value.trim()
    const ws = this.workspaces.find((w) => w.id === pickedWsId)
    try {
      this.sessions = await this.cb.fetchSessions({
        workspaceId: pickedWsId,
        workspaceName: ws?.name ?? '',
        workspaceKind: ws?.kind ?? '',
        branch: ws?.branch ?? ''
      })
    } catch {
      this.sessions = []
    }
    if (!this.fTitleMenu.hidden) this.renderTitleMenu()
  }

  private renderTitleMenu(): void {
    this.fTitleMenu.replaceChildren()
    const query = this.fTitle.value.trim()
    const qLower = this.titleFiltering ? query.toLowerCase() : ''

    const newBtn = document.createElement('button')
    newBtn.type = 'button'
    newBtn.className = 'b-combo-item b-combo-new'
    const newTitle = document.createElement('span')
    newTitle.className = 'ci-title'
    newTitle.textContent = query ? `✨ 開新對話：「${query}」` : '✨ 直接輸入標題以開新對話'
    newBtn.append(newTitle)
    newBtn.addEventListener('click', () => {
      this.selectedSessionId = null
      this.fTitleMenu.hidden = true
      this.updateTitleHint()
    })
    this.fTitleMenu.append(newBtn)

    const matches = this.sessions.filter(
      (s) => s.sessionId && (!qLower || s.title.toLowerCase().includes(qLower) || s.agent.toLowerCase().includes(qLower))
    )
    if (matches.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'b-dim'
      empty.style.padding = '6px 9px'
      empty.textContent = '此工作區目前無可續聊的既有對話'
      this.fTitleMenu.append(empty)
      return
    }

    for (const s of matches) {
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'b-combo-item'
      const t = document.createElement('span')
      t.className = 'ci-title'
      t.textContent = `${s.kind === 'chat' ? '💬' : '🖥'} ${s.title}`
      const meta = document.createElement('span')
      meta.className = 'ci-meta'
      meta.textContent = `${s.agent}${s.workspaceName ? ` · ${s.workspaceName}` : ''}`
      item.append(t, meta)
      item.addEventListener('click', () => {
        this.fTitle.value = s.title
        this.selectedSessionId = s.sessionId
        if (s.workspaceId && !this.fWorkspace.value) {
          this.fWorkspace.value = s.workspaceId
          this.syncSelects()
        }
        this.fTitleMenu.hidden = true
        this.updateTitleHint()
      })
      this.fTitleMenu.append(item)
    }
  }

  private syncSelects(): void {
    for (const cs of this.customSelects) cs.sync()
  }

  private selectProjectValue(val: string): void {
    const clean = val.trim()
    if (!clean) {
      this.fProject.value = ''
      this.syncSelects()
      return
    }
    const existing = Array.from(this.fProject.options).find((o) => o.value === clean || o.textContent === clean)
    if (existing) {
      this.fProject.value = existing.value
      this.syncSelects()
      return
    }
    const opt = document.createElement('option')
    opt.value = clean
    opt.textContent = clean
    this.fProject.append(opt)
    this.fProject.value = clean
    this.syncSelects()
  }

  private async populateProjects(card: BoardCard | null, force: boolean): Promise<void> {
    if (force || this.projects.length === 0) {
      this.fProjRefresh.disabled = true
      this.fProjRefresh.classList.add('is-spinning')
      try {
        this.projects = await this.cb.fetchProjects()
      } catch {
        // 保留既有清單
      } finally {
        this.fProjRefresh.disabled = false
        this.fProjRefresh.classList.remove('is-spinning')
      }
    }
    this.fProject.replaceChildren()
    const autoOpt = document.createElement('option')
    autoOpt.value = ''
    autoOpt.textContent = '自動偵測專案（預設）'
    this.fProject.append(autoOpt)

    const seen = new Set<string>()
    for (const p of this.projects) {
      const val = p.name || p.id
      if (!val || seen.has(val)) continue
      seen.add(val)
      const opt = document.createElement('option')
      opt.value = val
      opt.textContent = val
      this.fProject.append(opt)
    }
    if (card?.project) this.selectProjectValue(card.project)
    else {
      this.fProject.value = ''
      this.syncSelects()
    }
  }

  private renderAgentSelect(selectedAgent: string): void {
    const list: AgentOption[] =
      this.installedAgents.length > 0
        ? this.installedAgents
        : AGENT_OPTIONS.map((id) => ({ id, label: agentLabel(id) }))
    this.fAgent.replaceChildren()
    const seen = new Set<string>()
    for (const a of list) {
      seen.add(a.id)
      const opt = document.createElement('option')
      opt.value = a.id
      opt.textContent = a.isDefault ? `${a.label} (${a.id} · 預設)` : a.label === a.id ? a.id : `${a.label} (${a.id})`
      this.fAgent.append(opt)
    }
    const normalized = selectedAgent.trim().toLowerCase() === 'agy' && seen.has('antigravity') ? 'antigravity' : selectedAgent.trim()
    if (normalized && !seen.has(normalized)) {
      const opt = document.createElement('option')
      opt.value = normalized
      opt.textContent = `${agentLabel(normalized)} (${normalized})`
      this.fAgent.append(opt)
    }
    this.fAgent.value = normalized || list[0]?.id || 'claude'
    this.syncSelects()
  }

  private async populateAgents(selectedAgent: string): Promise<void> {
    if (this.installedAgents.length === 0) {
      try {
        const fetched = await this.cb.fetchAgents()
        if (fetched.length > 0) this.installedAgents = fetched
      } catch {
        // 保留預設清單
      }
    }
    this.renderAgentSelect(selectedAgent)
  }

  private async populateWorkspaces(card: BoardCard | null, force: boolean): Promise<void> {
    if (force || this.workspaces.length === 0) {
      this.fWsRefresh.disabled = true
      this.fWsRefresh.classList.add('is-spinning')
      try {
        this.workspaces = await this.cb.fetchWorkspaces()
      } catch {
        // 保留上次清單
      } finally {
        this.fWsRefresh.disabled = false
        this.fWsRefresh.classList.remove('is-spinning')
      }
    }
    this.fWorkspace.replaceChildren()
    const autoOpt = document.createElement('option')
    autoOpt.value = ''
    autoOpt.textContent = '自動建立新 Worktree（預設）'
    this.fWorkspace.append(autoOpt)

    const seen = new Set<string>()
    for (const ws of this.workspaces) {
      seen.add(ws.id)
      const opt = document.createElement('option')
      opt.value = ws.id
      const tag = ws.branch ? ` (${ws.branch})` : ''
      opt.textContent = `延續：${ws.name}${tag}`
      this.fWorkspace.append(opt)
    }

    // 若卡片原本綁定的工作樹目前不在清單內，仍保留選項以便檢視與修正
    if (card?.workspaceId && !seen.has(card.workspaceId)) {
      const opt = document.createElement('option')
      opt.value = card.workspaceId
      const label = card.workspaceName || card.workspaceId
      opt.textContent = `延續：${label}${card.branch ? ` (${card.branch})` : ''}`
      this.fWorkspace.append(opt)
    }

    if (card?.workspaceId) {
      this.fWorkspace.value = card.workspaceId
    } else {
      this.fWorkspace.value = ''
    }
    this.syncSelects()
  }

  private async populateModels(agent: string, selectedModel: string, selectedEffort: string): Promise<void> {
    const key = agent.trim().toLowerCase()
    let data = this.modelCache.get(key)
    if (!data) {
      this.fModelHint.textContent = '正在向 Orca 讀取最新可用模型清單…'
      this.fModelHint.hidden = false
      this.renderModelSelect([], [...DEFAULT_EFFORTS], selectedModel, selectedEffort)
      try {
        const fetched = await this.cb.fetchModels(key)
        data = {
          models: fetched.models,
          efforts: fetched.efforts.length > 0 ? ['', ...fetched.efforts.filter((e) => e)] : [...DEFAULT_EFFORTS],
          reason: fetched.reason
        }
        if (fetched.models.length > 0) this.modelCache.set(key, data)
      } catch {
        data = { models: [], efforts: [...DEFAULT_EFFORTS], reason: '無法讀取模型清單' }
      }
    }
    if (this.fAgent.value.trim().toLowerCase() !== key) return
    this.renderModelSelect(data.models, data.efforts, selectedModel, selectedEffort)
    if (data.models.length > 0) {
      this.fModelHint.hidden = true
    } else {
      this.fModelHint.textContent = data.reason ? `未取得模型清單（${data.reason}），可留預設或自訂` : '此 Agent 未提供模型清單，將使用預設模型'
      this.fModelHint.hidden = false
    }
  }

  private renderModelSelect(models: string[], efforts: string[], selectedModel: string, selectedEffort: string): void {
    this.fModel.replaceChildren()
    const defOpt = document.createElement('option')
    defOpt.value = ''
    defOpt.textContent = '預設模型（不指定）'
    this.fModel.append(defOpt)

    for (const m of models) {
      const opt = document.createElement('option')
      opt.value = m
      opt.textContent = m
      this.fModel.append(opt)
    }

    const customOpt = document.createElement('option')
    customOpt.value = '__custom__'
    customOpt.textContent = '自訂模型 ID…'
    this.fModel.append(customOpt)

    if (!selectedModel) {
      this.fModel.value = ''
      this.fModelCustom.value = ''
      this.fModelCustom.hidden = true
    } else if (models.includes(selectedModel)) {
      this.fModel.value = selectedModel
      this.fModelCustom.value = ''
      this.fModelCustom.hidden = true
    } else {
      this.fModel.value = '__custom__'
      this.fModelCustom.value = selectedModel
      this.fModelCustom.hidden = false
    }

    this.fEffort.replaceChildren()
    for (const ef of efforts) {
      const opt = document.createElement('option')
      opt.value = ef
      opt.textContent = ef ? ef : '預設 effort'
      this.fEffort.append(opt)
    }
    if (selectedEffort && !efforts.includes(selectedEffort)) {
      const opt = document.createElement('option')
      opt.value = selectedEffort
      opt.textContent = selectedEffort
      this.fEffort.append(opt)
    }
    this.fEffort.value = selectedEffort
    this.syncSelects()
  }

  private closeEdit(): void {
    closeActiveCustomSelect()
    this.editingId = null
    this.selectedSessionId = null
    this.fTitleMenu.hidden = true
    this.editModal.hidden = true
    if (this.lastFocusedEl && this.lastFocusedEl.isConnected) {
      this.lastFocusedEl.focus()
    }
    this.lastFocusedEl = null
  }

  private saveEdit(): void {
    const card = this.cards.find((c) => c.id === this.editingId)
    if (!card) return
    const nextCol = this.fColumn.value as BoardColumn
    const deps = Array.from(this.fDeps.querySelectorAll<HTMLInputElement>('input[type=checkbox]:checked')).map((i) => i.value)
    const files = this.fFiles.value
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)

    card.title = this.fTitle.value.trim() || card.id
    card.targetSessionId = this.selectedSessionId
    card.prompt = this.fPrompt.value.trim()
    card.agent = this.fAgent.value
    card.model = this.fModel.value === '__custom__' ? this.fModelCustom.value.trim() : this.fModel.value
    card.effort = this.fEffort.value
    card.targetFiles = files
    const without = this.cards.map((c) => (c.id === card.id ? { ...c, dependsOn: [] } : c))
    card.dependsOn = deps.filter((d) => !wouldCreateCycle(without, card.id, d))
    card.autoStart = this.fAutoStart.checked
    card.autoAccept = this.fAutoAccept.checked

    // 指定或修正專案
    const pickedProject = this.fProject.value.trim()
    const prevProject = card.project ?? ''
    card.project = pickedProject || null

    // 指定或修正目標 Worktree
    const pickedWsId = this.fWorkspace.value.trim()
    const prevWsId = card.workspaceId ?? ''
    let needRePrepare = false
    if (!pickedWsId) {
      card.workspaceMode = 'auto'
      if (prevWsId || (pickedProject !== prevProject && nextCol === 'ready')) {
        card.workspaceId = null
        card.workspaceName = null
        card.branch = null
        card.terminalId = null
        card.sessionId = null
        if (nextCol === 'ready') needRePrepare = true
      }
    } else {
      card.workspaceMode = 'existing'
      if (pickedWsId !== prevWsId) {
        const ws = this.workspaces.find((w) => w.id === pickedWsId)
        card.workspaceId = pickedWsId
        card.workspaceName = ws?.name ?? card.workspaceName ?? pickedWsId
        card.branch = ws?.branch ?? null
        card.project = ws?.project ?? card.project ?? null
        card.terminalId = null
        card.sessionId = null
        if (nextCol === 'ready') {
          card.pickupState = 'pending_pickup'
          card.pickupError = undefined
        }
      }
    }

    card.updatedAt = Date.now()

    const prevCol = card.column
    this.closeEdit()
    if (prevCol !== nextCol) {
      this.moveCard(card.id, nextCol)
    } else if (needRePrepare) {
      this.cb.onMoveToReady(card)
      this.cb.onChange()
      this.render()
    } else {
      this.cb.onChange()
      this.render()
    }
  }

  private deleteEditing(): void {
    if (!this.editingId) return
    const idx = this.cards.findIndex((c) => c.id === this.editingId)
    if (idx >= 0) this.cards.splice(idx, 1)
    this.closeEdit()
    this.cb.onChange()
    this.render()
  }
}

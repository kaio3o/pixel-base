import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildFinalPrompt,
  getBlockingDeps,
  getTargetFileConflicts,
  parseBatchJson,
  parseWorkspaceCreated,
  planWorktree,
  renderMarkdown,
  runnable,
  topoLevels,
  wouldCreateCycle,
  sanitizeBoardState,
  syncCardWithOrca,
  syncWorkspaceCardWithOrca,
  upsertWorkspaceCreatedCard
} from './board.ts'
import { agentSessionsFrom, buildWorktreeSelectors, installedAgentsFrom, modelsFrom, projectsFrom } from './worker.ts'

describe('任務白板核心邏輯', () => {
  it('workspace.created creates one card keyed by Orca IDs without inventing agent or creator data', () => {
    const snapshot = parseWorkspaceCreated({
      workspaceId: 'workspace-7',
      taskId: 'task-7',
      path: 'D:\\work\\auth-refactor',
      branch: 'feature/auth'
    })
    assert.deepEqual(snapshot, {
      workspaceId: 'workspace-7',
      workspaceName: 'auth-refactor',
      title: 'auth-refactor',
      branch: 'feature/auth',
      taskId: 'task-7',
      agent: undefined,
      creatorId: undefined,
      creatorKind: undefined,
      creatorLabel: undefined
    })
    const state = { version: 1 as const, cards: [] as any[], updatedAt: 1 }
    const first = upsertWorkspaceCreatedCard(state, snapshot!, 10)
    assert.equal(first.created, true)
    assert.equal(first.card.agent, '')
    assert.equal(first.card.createdBy, null)
    assert.equal(first.card.creatorKind, null)
    assert.equal(first.card.id, 'task-7')
    assert.equal(sanitizeBoardState(state).cards[0].agent, '')

    const duplicate = upsertWorkspaceCreatedCard(state, { ...snapshot!, title: 'different event title' }, 20)
    assert.equal(duplicate.created, false)
    assert.equal(state.cards.length, 1)
  })

  it('deduplicates task and workspace events and accepts only reported creator and agent fields', () => {
    const state = { version: 1 as const, cards: [] as any[], updatedAt: 1 }
    const created = parseWorkspaceCreated({
      workspaceId: 'workspace-8',
      task: { id: 'task-8', title: 'Task title', creatorId: 'user-1', creatorKind: 'user', creatorLabel: 'Sam', agent: 'codex' }
    })
    assert.ok(created)
    const first = upsertWorkspaceCreatedCard(state, created, 10)
    const duplicate = upsertWorkspaceCreatedCard(state, { ...created, workspaceId: 'workspace-8b' }, 20)
    assert.equal(first.created, true)
    assert.equal(duplicate.created, false)
    assert.equal(state.cards.length, 1)
    assert.equal(duplicate.card.creatorId, 'user-1')
    assert.equal(duplicate.card.agent, 'codex')
  })

  it('workspace-created cards follow matched agent status and retain unknown role when none is reported', () => {
    const state = { version: 1 as const, cards: [] as any[], updatedAt: 1 }
    const parsed = parseWorkspaceCreated({ workspaceId: 'workspace-9', name: 'queue-worker' })
    assert.ok(parsed)
    const { card } = upsertWorkspaceCreatedCard(state, parsed, 10)
    assert.equal(syncWorkspaceCardWithOrca(card, { status: 'working', role: null, task: 'Building queue' }), true)
    assert.equal(card.orcaStatus, 'working')
    assert.equal(card.column, 'backlog')
    assert.equal(card.executionRole, undefined)
    assert.equal(card.orcaTaskText, 'Building queue')
    assert.equal(syncWorkspaceCardWithOrca(card, { status: 'blocked', role: 'codex' }), true)
    assert.equal(card.orcaStatus, 'blocked')
    assert.equal(card.executionRole, 'codex')
  })
  it('批次匯入 JSON：自動剝除 ```json 圍欄並預設放入 backlog', () => {
    const raw = '```json\n[\n  {"id":"T-01","title":"建立驗證","agent":"Claude","depends_on":[],"target_files":["src/auth.ts"],"description":"補齊 JWT"}\n]\n```'
    const res = parseBatchJson(raw, [])
    assert.equal(res.error, undefined)
    assert.equal(res.cards.length, 1)
    assert.equal(res.cards[0].id, 'T-01')
    assert.equal(res.cards[0].agent, 'claude')
    assert.equal(res.cards[0].column, 'backlog')
    assert.equal(res.cards[0].pickupState, 'idle')
    assert.equal(res.cards[0].prompt, '補齊 JWT')
    assert.deepEqual(res.cards[0].targetFiles, ['src/auth.ts'])
  })

  it('相依性防呆：前置未進入 done 時回傳阻塞清單', () => {
    const { cards } = parseBatchJson(
      JSON.stringify([
        { id: 'A', title: '前置', agent: 'claude' },
        { id: 'B', title: '後續', agent: 'codex', depends_on: ['A'] }
      ]),
      []
    )
    assert.deepEqual(getBlockingDeps(cards[1], cards), ['A'])
    cards[0].column = 'done'
    assert.deepEqual(getBlockingDeps(cards[1], cards), [])
  })

  it('路徑衝突偵測：ready 與 working 間精確或目錄重疊皆觸發警告', () => {
    const { cards } = parseBatchJson(
      JSON.stringify([
        { id: 'A', title: '任務 A', target_files: ['src/api/auth.ts'] },
        { id: 'B', title: '任務 B', target_files: ['./src/api'] },
        { id: 'C', title: '任務 C', target_files: ['src/ui/button.ts'] }
      ]),
      []
    )
    cards[0].column = 'working'
    cards[1].column = 'ready'
    cards[2].column = 'ready'
    const conflicts = getTargetFileConflicts(cards)
    assert.equal(conflicts.has('A'), true)
    assert.equal(conflicts.has('B'), true)
    assert.equal(conflicts.has('C'), false)
  })

  it('最終 Prompt 自動附帶標題命名（開新對話）與 targetFiles 修改範圍限制', () => {
    const { cards } = parseBatchJson(JSON.stringify([{ id: 'A', title: '修 bug', description: '修正登入', target_files: ['src/auth.ts'] }]), [])
    const out = buildFinalPrompt(cards[0])
    assert.match(out, /^【修 bug】\n修正登入/)
    assert.match(out, /修改範圍限制/)
    assert.match(out, /- src\/auth\.ts/)
    // 若指定續聊既有對話，不再重複加上標題前綴
    cards[0].targetSessionId = 'orca_session_id:abc'
    const cont = buildFinalPrompt(cards[0])
    assert.equal(cont.startsWith('修正登入'), true)
  })

  it('agentSessionsFrom 可解析 orca agent list --json 回傳的既有對話清單', () => {
    const list = agentSessionsFrom({
      result: {
        agents: [
          {
            sessionId: 'orca_session_id:111',
            title: '白板功能討論',
            agent: 'claude',
            workspaceId: 'ws-1',
            workspaceName: 'board',
            state: 'done',
            surface: 'chat'
          }
        ]
      }
    })
    assert.equal(list.length, 1)
    assert.equal(list[0].sessionId, 'orca_session_id:111')
    assert.equal(list[0].title, '白板功能討論')
    assert.equal(list[0].kind, 'chat')
  })

  it('sanitizeBoardState 會將異常殘留的 walking_pickup 恢復為 pending_pickup', () => {
    const restored = sanitizeBoardState({
      version: 1,
      cards: [{ id: 'X', title: '測', column: 'ready', pickupState: 'walking_pickup' }]
    })
    assert.equal(restored.cards[0].pickupState, 'pending_pickup')
  })

  it('Orca 狀態同步只更新已配對任務的回報文字與執行角色，不補造建立者', () => {
    const { cards } = parseBatchJson(JSON.stringify([{ id: 'T-10', title: '更新白板' }]), [])
    const card = cards[0]
    assert.equal(card.createdBy, undefined)
    assert.equal(syncCardWithOrca(card, { role: 'claude-code', status: 'working', task: '調整白板繪製' }), true)
    assert.equal(card.executionRole, 'claude-code')
    assert.equal(card.orcaStatus, 'working')
    assert.equal(card.orcaTaskText, '調整白板繪製')
    assert.equal(card.createdBy, undefined)
    assert.equal(syncCardWithOrca(card, { role: 'claude-code', status: 'working', task: '調整白板繪製' }), false)
    assert.equal(syncCardWithOrca(card, { status: 'waiting', title: '等候確認' }), true)
    assert.equal(card.executionRole, 'claude-code')
    assert.equal(card.orcaStatus, 'waiting')
    assert.equal(card.orcaTaskText, '等候確認')
  })

  it('sanitizeBoardState 只保留有效 Orca 狀態並還原已存身份/任務文字', () => {
    const restored = sanitizeBoardState({
      cards: [
        { id: 'valid', createdBy: 'runtime user', executionRole: 'codex', orcaStatus: 'blocked', orcaTaskText: '修復測試' },
        { id: 'invalid', orcaStatus: 'thinking', orcaTaskText: '  ' }
      ]
    })
    assert.equal(restored.cards[0].createdBy, 'runtime user')
    assert.equal(restored.cards[0].executionRole, 'codex')
    assert.equal(restored.cards[0].orcaStatus, 'blocked')
    assert.equal(restored.cards[0].orcaTaskText, '修復測試')
    assert.equal(restored.cards[1].orcaStatus, null)
    assert.equal(restored.cards[1].orcaTaskText, null)
  })

  it('批次匯入 JSON 若帶入 workspaceId / workspaceName，會標記為延續既有 Worktree', () => {
    const res = parseBatchJson(
      JSON.stringify([{ id: 'T-09', title: '延續開發', agent: 'codex', workspaceId: 'ws-123', workspaceName: 'board', branch: 'feat/board' }]),
      []
    )
    assert.equal(res.cards[0].workspaceMode, 'existing')
    assert.equal(res.cards[0].workspaceId, 'ws-123')
    assert.equal(res.cards[0].workspaceName, 'board')
    assert.equal(res.cards[0].branch, 'feat/board')
  })

  it('buildWorktreeSelectors 會依 kind 與 id 正確組裝 --worktree selector', () => {
    assert.deepEqual(buildWorktreeSelectors('repo1::C:\\ws\\board', 'board', 'worktree', 'feat/board'), [
      'id:repo1::C:\\ws\\board',
      'name:board',
      'branch:feat/board'
    ])
    assert.deepEqual(buildWorktreeSelectors('fld-123', 'my-folder', 'folder', ''), ['folder:fld-123', 'name:my-folder'])
  })

  it('installedAgentsFrom 可解析 orca agent installed --json 回傳的真實 Agent ID', () => {
    const list = installedAgentsFrom({
      result: {
        agents: [
          { id: 'claude', name: 'Claude Code', default: true },
          { id: 'antigravity', displayName: 'Antigravity' },
          { id: 'codex', name: 'Codex' }
        ]
      }
    })
    assert.deepEqual(list, [
      { id: 'claude', label: 'Claude Code', isDefault: true },
      { id: 'antigravity', label: 'Antigravity', isDefault: false },
      { id: 'codex', label: 'Codex', isDefault: false }
    ])
  })

  it('projectsFrom 可解析 orca project list --json 回傳的專案清單', () => {
    const list = projectsFrom({
      result: {
        projects: [
          { id: 'proj-1', name: 'pixel-base' },
          { id: 'proj-2', displayName: 'orca-app' }
        ]
      }
    })
    assert.deepEqual(list, [
      { id: 'proj-1', name: 'pixel-base' },
      { id: 'proj-2', name: 'orca-app' }
    ])
  })

  it('renderMarkdown 支援常用語法且正確轉義 HTML 防 XSS', () => {
    const html = renderMarkdown('## 目標\n- [x] 完成 **API**\n- 檢查 `auth.ts` <script>alert(1)</script>')
    assert.match(html, /<h2>目標<\/h2>/)
    assert.match(html, /<strong>API<\/strong>/)
    assert.match(html, /<code>auth\.ts<\/code>/)
    assert.match(html, /&lt;script&gt;/)
    assert.equal(html.includes('<script>'), false)
  })

  it('modelsFrom 可正確解析 CLI 模型與 effort 結構', () => {
    const res = modelsFrom({
      result: {
        models: [
          { id: 'claude-sonnet-4-6', efforts: ['low', 'medium', 'high'] },
          { id: 'claude-opus-4-6' }
        ]
      }
    })
    assert.deepEqual(res.models, ['claude-sonnet-4-6', 'claude-opus-4-6'])
    assert.deepEqual(res.efforts, ['low', 'medium', 'high'])
  })

  const mk = (id: string, deps: string[] = [], extra: Record<string, unknown> = {}): any => ({
    id, title: id, prompt: '', agent: 'claude', model: '', effort: '', parallel: true, dependsOn: deps,
    targetFiles: [], column: 'backlog', pickupState: 'idle', reviewStatus: null, createdAt: 0, updatedAt: 0, ...extra
  })

  it('DAG：環偵測、分層、自動啟動', () => {
    const cards = [mk('A'), mk('B', ['A']), mk('C', ['A', 'B'], { autoStart: true })]
    assert.equal(wouldCreateCycle(cards, 'A', 'C'), true)
    assert.equal(wouldCreateCycle(cards, 'A', 'A'), true)
    assert.equal(wouldCreateCycle(cards, 'C', 'A'), false)
    assert.deepEqual([...topoLevels(cards)], [['A', 0], ['B', 1], ['C', 2]])
    assert.deepEqual(runnable(cards), [])
    cards[0].column = 'done'
    cards[1].column = 'done'
    assert.deepEqual(runnable(cards).map((c) => c.id), ['C'])
  })

  it('DAG：worktree 策略（串行沿用、分叉/匯合新建）', () => {
    const a = mk('A', [], { workspaceId: 'w1', branch: 'ba' })
    const b = mk('B', ['A'])
    assert.equal(planWorktree(b, [a, b]).kind, 'inherit')
    const c = mk('C', ['A'])
    assert.deepEqual(planWorktree(b, [a, b, c]), { kind: 'new', baseBranch: 'ba', mergeBranches: [] })
    const x = mk('X', [], { branch: 'bx' })
    const j = mk('J', ['A', 'X'])
    assert.deepEqual(planWorktree(j, [a, x, j]), { kind: 'new', baseBranch: 'ba', mergeBranches: ['bx'] })
  })

  it('匯入 JSON 時丟棄會成環的相依', () => {
    const { cards } = parseBatchJson('[{"id":"P","depends_on":["Q"]},{"id":"Q","depends_on":["P"]}]', [])
    assert.deepEqual(cards.map((c) => c.dependsOn), [[], ['P']])
  })
})

// 任務 DAG 視圖：以 dependsOn 為邊的 SVG 圖。x 軸為拓撲層，節點可拖曳右側連接點到另一節點建立相依。

import { agentColor, topoLevels, wouldCreateCycle } from './board'
import type { BoardCard, BoardColumn } from './board'

const NS = 'http://www.w3.org/2000/svg'
const NODE_W = 188
const NODE_H = 58
const GAP_X = 84
const GAP_Y = 22
const PAD = 24

const COLUMN_FILL: Record<BoardColumn, string> = {
  backlog: '#e2e8f0',
  ready: '#fde68a',
  working: '#bfdbfe',
  review: '#fbcfe8',
  done: '#bbf7d0'
}

const COLUMN_LABEL: Record<BoardColumn, string> = {
  backlog: '待命',
  ready: '開始區',
  working: '進行中',
  review: '待審核',
  done: '已完成'
}

export interface DagHandlers {
  onOpen(cardId: string): void
  /** to 依賴 from */
  onLink(from: string, to: string): void
  onUnlink(from: string, to: string): void
  onNotice(message: string): void
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(NS, tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v))
  return node
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export function renderDag(cards: readonly BoardCard[], h: DagHandlers): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'b-dag'
  wrap.style.cssText = 'grid-column:1/-1;overflow:auto;min-height:0;padding:8px'
  if (cards.length === 0) {
    wrap.textContent = '尚無任務。'
    return wrap
  }

  const levels = topoLevels(cards)
  const rows = new Map<number, number>()
  const pos = new Map<string, { x: number; y: number }>()
  for (const c of cards) {
    const lv = levels.get(c.id) ?? 0
    const row = rows.get(lv) ?? 0
    rows.set(lv, row + 1)
    pos.set(c.id, { x: PAD + lv * (NODE_W + GAP_X), y: PAD + row * (NODE_H + GAP_Y) })
  }
  const width = PAD * 2 + (Math.max(...levels.values()) + 1) * (NODE_W + GAP_X) - GAP_X
  const height = PAD * 2 + Math.max(...rows.values()) * (NODE_H + GAP_Y) - GAP_Y

  const svg = el('svg', { width, height, viewBox: `0 0 ${width} ${height}` })
  const edges = el('g')
  const nodes = el('g')
  const drag = el('path', { fill: 'none', stroke: '#2563eb', 'stroke-width': 2, 'stroke-dasharray': '5 4', 'pointer-events': 'none' })
  svg.append(edges, nodes, drag)

  const curve = (x1: number, y1: number, x2: number, y2: number): string => {
    const dx = Math.max(40, (x2 - x1) / 2)
    return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`
  }

  for (const c of cards) {
    const to = pos.get(c.id)!
    for (const depId of c.dependsOn) {
      const from = pos.get(depId)
      if (!from) continue
      const d = curve(from.x + NODE_W, from.y + NODE_H / 2, to.x, to.y + NODE_H / 2)
      const done = cards.find((x) => x.id === depId)?.column === 'done'
      const g = el('g', { style: 'cursor:pointer' })
      const hit = el('path', { d, fill: 'none', stroke: 'transparent', 'stroke-width': 12 })
      const line = el('path', { d, fill: 'none', stroke: done ? '#16a34a' : '#64748b', 'stroke-width': 2 })
      const title = el('title')
      title.textContent = `${depId} → ${c.id}（點擊移除相依）`
      g.append(hit, line, title)
      g.addEventListener('click', () => h.onUnlink(depId, c.id))
      edges.append(g)
    }
  }

  const svgPoint = (e: MouseEvent): { x: number; y: number } => {
    const r = svg.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  for (const c of cards) {
    const p = pos.get(c.id)!
    const g = el('g', { transform: `translate(${p.x},${p.y})`, 'data-id': c.id })
    const rect = el('rect', { width: NODE_W, height: NODE_H, rx: 8, fill: COLUMN_FILL[c.column], stroke: agentColor(c.agent), 'stroke-width': 2.5, style: 'cursor:pointer' })
    const t1 = el('text', { x: 10, y: 22, 'font-size': 12, 'font-weight': 700, fill: '#0f172a', 'pointer-events': 'none' })
    t1.textContent = `${c.id} ${clip(c.title || '（未命名）', 14)}`
    const flags = [COLUMN_LABEL[c.column], c.autoStart ? '⚡自動' : '', c.autoAccept ? '✓自驗' : ''].filter(Boolean).join(' · ')
    const t2 = el('text', { x: 10, y: 42, 'font-size': 11, fill: '#475569', 'pointer-events': 'none' })
    t2.textContent = flags
    const port = el('circle', { cx: NODE_W, cy: NODE_H / 2, r: 7, fill: '#2563eb', stroke: '#fff', 'stroke-width': 2, style: 'cursor:crosshair' })
    const portTip = el('title')
    portTip.textContent = '拖曳到另一個任務：讓它依賴本任務'
    port.append(portTip)
    g.append(rect, t1, t2, port)
    rect.addEventListener('click', () => h.onOpen(c.id))

    port.addEventListener('mousedown', (down) => {
      down.preventDefault()
      const x1 = p.x + NODE_W
      const y1 = p.y + NODE_H / 2
      const move = (e: MouseEvent): void => {
        const q = svgPoint(e)
        drag.setAttribute('d', curve(x1, y1, q.x, q.y))
      }
      const up = (e: MouseEvent): void => {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        drag.removeAttribute('d')
        const targetId = (document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-id]') as Element | null)?.getAttribute('data-id')
        if (!targetId || targetId === c.id) return
        const target = cards.find((x) => x.id === targetId)
        if (!target || target.dependsOn.includes(c.id)) return
        if (wouldCreateCycle(cards, targetId, c.id)) {
          h.onNotice(`無法連線：${targetId} 已（直接或間接）是 ${c.id} 的前置，會形成循環。`)
          return
        }
        h.onLink(c.id, targetId)
      }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
    })
    nodes.append(g)
  }

  wrap.append(svg)
  return wrap
}

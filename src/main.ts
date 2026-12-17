// Pixel Base - panel entry point.
// Phase 3: isometric office + animated characters driven by simulated (demo) agents.

import { NeedsChip } from './attention'
import {
  agentLabel,
  buildFinalPrompt,
  emptyBoard,
  makeCardId,
  normalizeAgent,
  getBlockingDeps,
  parseWorkspaceCreated,
  planWorktree,
  runnable,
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
import type { BoxPart, FurnitureDef } from './catalog'
import { drawBox, fillFloorRect, palette, project, shade, unproject } from './gfx'
import { CURATED_ZONE_THEMES, DEFAULT_LAYOUT, DEFAULT_ZONES, STANDARD_OFFICE_SIZES, ZONE_THEME_MAP, rotateBox, rotateSeatOffset } from './layout'
import type { FloorMaterial, OfficeLayout, OfficeZone, PlacedFurniture } from './layout'
import { NavGrid } from './nav'
import { BUILTIN_CATALOG, computeInteractionSpots, DEFAULT_OFFICE_LAYOUT, DESKS, HANGOUTS, roomAt, syncDesks } from './rooms'
import { buildOffice, rebuildOffice, WHITEBOARD_RECT } from './scene'
import type { DynamicBoxPart, Footprint, Prop } from './scene'
import { Sim, WHITEBOARD_SPOT } from './sim'
import { Viewport } from './viewport'
import { backdropColorFor, QUICK_WEATHER_LOCATIONS, weatherService } from './weather'
import type { WeatherSearchResult } from './weather'
import { World, DEFAULT_OFFICE_WINDOWS } from './world'
import type { OfficeWindow, WallPosterItem, WallWhiteboardRect } from './world'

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

let layoutW = DEFAULT_LAYOUT.w
let layoutD = DEFAULT_LAYOUT.d
let layoutEmptyShell = false
let layoutZones: OfficeZone[] = DEFAULT_ZONES.map((z) => ({ ...z, labelPos: z.labelPos ? { ...z.labelPos } : undefined }))

const office = buildOffice({ w: layoutW, d: layoutD, emptyShell: layoutEmptyShell, zones: layoutZones, furniture: [] })
let baseProps = [...office.props]
let baseSolids = [...office.solids]
const nav = new NavGrid(office.solids, 0.18, layoutW, layoutD)
const sim = new Sim(nav, DESKS, HANGOUTS)
const world = new World(office, sim)
const demo = new DemoDirector(sim)
const view = new Viewport(office.width, office.height)

// --- 家具目錄與辦公室編輯模式 ---------------------------------------------------------------

const LAYOUT_LOCAL_KEY = 'pixel-base.layout.v1'

const FURNITURE_CATALOG: FurnitureDef[] = [
  {
    id: 'work-desk',
    name: '辦公桌',
    category: '桌椅',
    w: 2.0,
    d: 1.0,
    seatOffset: { x: 1.0, y: 1.2 },
    interaction: { type: 'work', standOffset: { x: 1.0, y: 1.2 } },
    boxes: [
      { x: 0.05, y: 0.05, z: 0, w: 0.2, d: 0.9, h: 7, color: '#8a5f3a' },
      { x: 1.75, y: 0.05, z: 0, w: 0.2, d: 0.9, h: 7, color: '#8a5f3a' },
      { x: 0.2, y: 0.05, z: 2.5, w: 1.6, d: 0.1, h: 4.5, color: '#8a5f3a' },
      { x: 0, y: 0, z: 7, w: 2.0, d: 1.0, h: 2, color: '#d0a36b' },
      { x: 0.5, y: 0.35, z: 9, w: 0.35, d: 0.3, h: 1, color: '#2b2f3a' },
      { x: 0.2, y: 0.35, z: 10, w: 0.95, d: 0.14, h: 6.5, color: '#2b2f3a' },
      { x: 0.26, y: 0.42, z: 10.8, w: 0.83, d: 0.1, h: 5.0, color: '#4fc3e8', emissive: true, anim: 'pulse' },
      { x: 0.3, y: 0.68, z: 9, w: 0.8, d: 0.22, h: 0.6, color: '#e6e9f0' },
      { x: 1.6, y: 0.55, z: 9, w: 0.2, d: 0.2, h: 1.5, color: '#e8eef5' }
    ]
  },
  {
    id: 'office-chair',
    name: '辦公椅',
    category: '桌椅',
    w: 0.8,
    d: 0.8,
    seatOffset: { x: 0.4, y: 0.4 },
    boxes: [
      { x: 0.3, y: 0.3, z: 0, w: 0.2, d: 0.2, h: 5, color: '#2b2f3a' },
      { x: 0, y: 0, z: 5, w: 0.8, d: 0.8, h: 1.6, color: '#4f8fe0' },
      { x: 0, y: 0, z: 6.6, w: 0.8, d: 0.16, h: 8.4, color: '#4f8fe0' }
    ]
  },
  {
    id: 'round-table',
    name: '小茶桌',
    category: '桌椅',
    w: 1.5,
    d: 1.5,
    boxes: [
      { x: 0.6, y: 0.6, z: 0, w: 0.3, d: 0.3, h: 5.5, color: '#4a4f5c' },
      { x: 0, y: 0, z: 5.5, w: 1.5, d: 1.5, h: 1.5, color: '#f0e4c8' }
    ]
  },
  {
    id: 'sofa-double',
    name: '雙人沙發',
    category: '桌椅',
    w: 2.0,
    d: 1.1,
    interaction: { type: 'rest', standOffset: { x: 1.0, y: 1.4 } },
    boxes: [
      { x: 0, y: 0, z: 0, w: 2.0, d: 0.32, h: 12.5, color: '#e0735c' },
      { x: 0.25, y: 0.32, z: 0, w: 1.5, d: 0.78, h: 6, color: '#e8826d' },
      { x: 0, y: 0.32, z: 0, w: 0.25, d: 0.78, h: 8.5, color: '#e0735c' },
      { x: 1.75, y: 0.32, z: 0, w: 0.25, d: 0.78, h: 8.5, color: '#e0735c' }
    ]
  },
  {
    id: 'sofa-single',
    name: '單人沙發',
    category: '桌椅',
    w: 1.1,
    d: 1.1,
    boxes: [
      { x: 0, y: 0, z: 0, w: 1.1, d: 0.28, h: 12, color: '#4f8fe0' },
      { x: 0.2, y: 0.28, z: 0, w: 0.7, d: 0.82, h: 5.8, color: '#64a2f0' },
      { x: 0, y: 0.28, z: 0, w: 0.2, d: 0.82, h: 8.5, color: '#4f8fe0' },
      { x: 0.9, y: 0.28, z: 0, w: 0.2, d: 0.82, h: 8.5, color: '#4f8fe0' }
    ]
  },
  {
    id: 'bar-stool',
    name: '高腳圓凳',
    category: '桌椅',
    w: 0.6,
    d: 0.6,
    seatOffset: { x: 0.3, y: 0.3 },
    boxes: [
      { x: 0.2, y: 0.2, z: 0, w: 0.2, d: 0.2, h: 4, color: '#4a4f5c' },
      { x: 0, y: 0, z: 4, w: 0.6, d: 0.6, h: 1.4, color: '#ff7a59' }
    ]
  },
  {
    id: 'bookshelf',
    name: '木質書櫃',
    category: '設備',
    w: 0.8,
    d: 1.8,
    boxes: [
      { x: 0, y: 0, z: 0, w: 0.74, d: 1.8, h: 30, color: '#7a5230' },
      { x: 0.62, y: 0.14, z: 3, w: 0.18, d: 0.32, h: 7, color: '#d9534f' },
      { x: 0.62, y: 0.52, z: 3, w: 0.18, d: 0.28, h: 6.5, color: '#f0ad4e' },
      { x: 0.62, y: 0.88, z: 3, w: 0.18, d: 0.34, h: 7.2, color: '#5cb85c' },
      { x: 0.62, y: 1.28, z: 3, w: 0.18, d: 0.32, h: 6.2, color: '#5bc0de' },
      { x: 0.62, y: 0.18, z: 13, w: 0.18, d: 0.35, h: 6.8, color: '#9b6bd3' },
      { x: 0.62, y: 0.62, z: 13, w: 0.18, d: 0.3, h: 7.5, color: '#e8e2d6' },
      { x: 0.62, y: 1.05, z: 13, w: 0.18, d: 0.42, h: 6.5, color: '#3d6fb4' }
    ]
  },
  {
    id: 'filing-cabinet',
    name: '文件鐵櫃',
    category: '設備',
    w: 0.8,
    d: 0.8,
    boxes: [
      { x: 0, y: 0, z: 0, w: 0.8, d: 0.8, h: 20, color: '#7c8599' },
      { x: 0.08, y: 0.72, z: 2, w: 0.64, d: 0.08, h: 7.2, color: '#a2abc0' },
      { x: 0.08, y: 0.72, z: 10.8, w: 0.64, d: 0.08, h: 7.2, color: '#a2abc0' },
      { x: 0.28, y: 0.75, z: 5, w: 0.24, d: 0.05, h: 1.2, color: '#2b2f3a' },
      { x: 0.28, y: 0.75, z: 13.8, w: 0.24, d: 0.05, h: 1.2, color: '#2b2f3a' }
    ]
  },
  {
    id: 'server-rack',
    name: '伺服器機櫃',
    category: '設備',
    w: 0.9,
    d: 1.1,
    boxes: [
      { x: 0, y: 0, z: 0, w: 0.84, d: 1.1, h: 34, color: '#313744' },
      { x: 0.78, y: 0.12, z: 4, w: 0.12, d: 0.86, h: 4.5, color: '#171a22' },
      { x: 0.78, y: 0.12, z: 12, w: 0.12, d: 0.86, h: 4.5, color: '#171a22' },
      { x: 0.78, y: 0.12, z: 20, w: 0.12, d: 0.86, h: 4.5, color: '#171a22' },
      { x: 0.8, y: 0.2, z: 5.5, w: 0.1, d: 0.14, h: 1.5, color: '#6df08a', emissive: true, anim: 'blink' },
      { x: 0.8, y: 0.2, z: 13.5, w: 0.1, d: 0.14, h: 1.5, color: '#ffc857', emissive: true, anim: 'pulse' },
      { x: 0.8, y: 0.2, z: 21.5, w: 0.1, d: 0.14, h: 1.5, color: '#6df08a', emissive: true, anim: 'blink' }
    ]
  },
  {
    id: 'coffee-counter',
    name: '咖啡吧台',
    category: '設備',
    w: 1.5,
    d: 0.9,
    interaction: { type: 'drink', standOffset: { x: 0.75, y: 1.25 } },
    boxes: [
      { x: 0, y: 0, z: 0, w: 1.5, d: 0.9, h: 10, color: '#8a93a8' },
      { x: 0, y: 0, z: 10, w: 1.5, d: 0.9, h: 1.2, color: '#e8ebf2' },
      { x: 0.18, y: 0.15, z: 11.2, w: 0.6, d: 0.55, h: 7.5, color: '#3a3f4c' },
      { x: 0.25, y: 0.65, z: 14, w: 0.45, d: 0.08, h: 3.2, color: '#ff7a59' },
      { x: 1.0, y: 0.3, z: 11.2, w: 0.3, d: 0.3, h: 2.2, color: '#5bc0de' }
    ]
  },
  {
    id: 'water-cooler',
    name: '飲水機',
    category: '設備',
    w: 0.8,
    d: 0.8,
    boxes: [
      { x: 0.05, y: 0.05, z: 0, w: 0.7, d: 0.7, h: 17, color: '#dfe5f0' },
      { x: 0.15, y: 0.65, z: 11, w: 0.5, d: 0.1, h: 4, color: '#3b4252' },
      { x: 0.15, y: 0.15, z: 17, w: 0.5, d: 0.5, h: 8, color: '#67b8e8' }
    ]
  },
  {
    id: 'potted-plant',
    name: '綠植盆栽',
    category: '裝飾',
    w: 0.8,
    d: 0.8,
    boxes: [
      { x: 0.12, y: 0.12, z: 0, w: 0.56, d: 0.56, h: 4.5, color: '#b5654a' },
      { x: 0.15, y: 0.15, z: 4.5, w: 0.5, d: 0.5, h: 4.5, color: '#3f9a4f' },
      { x: 0, y: 0, z: 8.5, w: 0.8, d: 0.8, h: 5.5, color: '#4fb35e' },
      { x: 0.15, y: 0.15, z: 14, w: 0.5, d: 0.5, h: 4, color: '#6bd07a' }
    ]
  },
  {
    id: 'floor-lamp',
    name: '落地立燈',
    category: '裝飾',
    w: 0.6,
    d: 0.6,
    boxes: [
      { x: 0.1, y: 0.1, z: 0, w: 0.4, d: 0.4, h: 1.5, color: '#3b404d' },
      { x: 0.25, y: 0.25, z: 1.5, w: 0.1, d: 0.1, h: 19, color: '#8f98ad' },
      { x: 0.08, y: 0.08, z: 20.5, w: 0.44, d: 0.44, h: 5.5, color: '#f6d365', emissive: true, anim: 'pulse' }
    ]
  },
  {
    id: 'partition-short',
    name: '隔間矮牆 (2格)',
    category: '隔間',
    w: 2.0,
    d: 0.2,
    boxes: [{ x: 0, y: 0, z: 0, w: 2.0, d: 0.2, h: 14, color: '#b9c0cf' }]
  },
  {
    id: 'partition-long',
    name: '隔間矮牆 (4格)',
    category: '隔間',
    w: 4.0,
    d: 0.2,
    boxes: [{ x: 0, y: 0, z: 0, w: 4.0, d: 0.2, h: 14, color: '#b9c0cf' }]
  },
  {
    id: 'wall-window',
    name: '採光窗戶',
    category: 'window',
    w: 2.4,
    d: 0.2,
    walkable: true,
    mount: 'wall-y',
    boxes: [
      { x: 0, y: 0, z: 16, w: 2.4, d: 0.12, h: 19, color: '#eef1f7' },
      { x: 0.12, y: 0.04, z: 17.5, w: 2.16, d: 0.08, h: 16, color: '#6fb9e6' }
    ]
  },
  {
    id: 'wall-whiteboard',
    name: '任務白板',
    category: '牆飾',
    w: 4.4,
    d: 0.2,
    walkable: true,
    mount: 'wall-y',
    interaction: { type: 'meet', standOffset: { x: 2.2, y: 0.85 } },
    boxes: [
      { x: 0, y: 0, z: 13, w: 4.4, d: 0.12, h: 19, color: '#9aa3b5' },
      { x: 0.1, y: 0.04, z: 14.5, w: 4.2, d: 0.08, h: 16, color: '#f6f8fc' }
    ]
  },
  {
    id: 'wall-poster',
    name: '風格海報',
    category: '牆飾',
    w: 1.2,
    d: 0.2,
    walkable: true,
    mount: 'wall-y',
    interaction: { type: 'admire', standOffset: { x: 0.6, y: 0.8 } },
    boxes: [
      { x: 0, y: 0, z: 15, w: 1.2, d: 0.12, h: 16, color: '#f4f6fa' },
      { x: 0.1, y: 0.04, z: 16.5, w: 1.0, d: 0.08, h: 13, color: '#e86d5a' }
    ]
  }
]

const FURNITURE_BY_ID = new Map<string, FurnitureDef>([
  ...BUILTIN_CATALOG.map((d) => [d.id, d] as const),
  ...FURNITURE_CATALOG.map((d) => [d.id, d] as const)
])
const FURNITURE_CATEGORIES = ['全部', '桌椅', '設備', '裝飾', '隔間', 'window', '牆飾'] as const

interface RotatedFurniture {
  w: number
  d: number
  boxes: BoxPart[]
  seatOffset?: { x: number; y: number }
}

/** 計算家具順時針旋轉後的足跡尺寸、子方塊與座位座標。 */
function getRotatedFurniture(def: FurnitureDef, rotation: 0 | 1 | 2 | 3): RotatedFurniture {
  let w = def.w
  let d = def.d
  let boxes = def.boxes.map((b) => ({ ...b }))
  let seatOffset = def.seatOffset ? { ...def.seatOffset } : undefined
  for (let i = 0; i < rotation; i++) {
    const curW = w
    const curD = d
    boxes = boxes.map((b) => rotateBox(b, curW, curD))
    if (seatOffset) seatOffset = rotateSeatOffset(seatOffset, curW, curD)
    w = curD
    d = curW
  }
  return { w, d, boxes, seatOffset }
}

/** 依等距視野拓樸排序家具方塊，確保任意旋轉角度皆不發生前後遮擋錯誤。 */
function sortBoxesIso(boxes: BoxPart[]): BoxPart[] {
  const n = boxes.length
  const adj: number[][] = Array.from({ length: n }, () => [])
  const indeg = new Int32Array(n)
  const eps = 1e-4
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0) > eps

  for (let i = 0; i < n; i++) {
    const a = boxes[i]
    for (let j = i + 1; j < n; j++) {
      const b = boxes[j]
      const ox = overlap(a.x, a.x + a.w, b.x, b.x + b.w)
      const oy = overlap(a.y, a.y + a.d, b.y, b.y + b.d)
      const oz = overlap(a.z, a.z + a.h, b.z, b.z + b.h)
      let aBehindB = false
      let bBehindA = false
      if (oy && oz) {
        if (a.x + a.w <= b.x + eps) aBehindB = true
        else if (b.x + b.w <= a.x + eps) bBehindA = true
      }
      if (ox && oz) {
        if (a.y + a.d <= b.y + eps) aBehindB = true
        else if (b.y + b.d <= a.y + eps) bBehindA = true
      }
      if (ox && oy) {
        if (a.z + a.h <= b.z + eps) aBehindB = true
        else if (b.z + b.h <= a.z + eps) bBehindA = true
      }
      if (aBehindB && !bBehindA) {
        adj[i].push(j)
        indeg[j]++
      } else if (bBehindA && !aBehindB) {
        adj[j].push(i)
        indeg[i]++
      }
    }
  }

  const order: number[] = []
  const queue: number[] = []
  const depthKey = (b: BoxPart) => b.x + b.w * 0.5 + b.y + b.d * 0.5 + b.z * 0.01
  for (let i = 0; i < n; i++) if (indeg[i] === 0) queue.push(i)
  while (queue.length) {
    queue.sort((i, j) => depthKey(boxes[i]) - depthKey(boxes[j]))
    const cur = queue.shift()!
    order.push(cur)
    for (const nxt of adj[cur]) {
      indeg[nxt]--
      if (indeg[nxt] === 0) queue.push(nxt)
    }
  }
  if (order.length < n) {
    const seen = new Set(order)
    const rest = boxes
      .map((_, i) => i)
      .filter((i) => !seen.has(i))
      .sort((i, j) => depthKey(boxes[i]) - depthKey(boxes[j]))
    order.push(...rest)
  }
  return order.map((i) => boxes[i])
}

/** 將單件家具渲染為獨立快取的 Prop（供局部更新 office.props 與拖曳預覽共用）。 */
function buildFurnitureProp(placed: PlacedFurniture): Prop | null {
  const def = FURNITURE_BY_ID.get(placed.furnitureId)
  if (!def) return null
  const rot = getRotatedFurniture(def, placed.rotation)
  const orderedBoxes = sortBoxesIso(rot.boxes)
  const maxH = orderedBoxes.reduce((m, b) => Math.max(m, b.z + b.h), 1)
  const r: Footprint = { gx: placed.x, gy: placed.y, w: rot.w, d: rot.d }
  const pad = 0.35
  const x0 = Math.floor(project(r.gx - pad, r.gy + r.d + pad).x) - 4
  const x1 = Math.ceil(project(r.gx + r.w + pad, r.gy - pad).x) + 4
  const y0 = Math.floor(project(r.gx - pad, r.gy - pad, maxH + 2).y) - 4
  const y1 = Math.ceil(project(r.gx + r.w + pad, r.gy + r.d + pad, 0).y) + 4
  const sprite = document.createElement('canvas')
  sprite.width = Math.max(1, x1 - x0)
  sprite.height = Math.max(1, y1 - y0)
  const pctx = sprite.getContext('2d')
  if (!pctx) return null
  pctx.imageSmoothingEnabled = false
  pctx.translate(-x0, -y0)
  fillFloorRect(pctx, r.gx + 0.08, r.gy + 0.08, r.w, r.d, 'rgba(10,12,24,0.22)')
  const dynamicParts: DynamicBoxPart[] = []
  for (const b of orderedBoxes) {
    if (b.emissive || b.anim) {
      dynamicParts.push({
        gx: r.gx + b.x,
        gy: r.gy + b.y,
        gz: b.z,
        w: b.w,
        d: b.d,
        h: b.h,
        color: b.color,
        emissive: b.emissive,
        anim: b.anim
      })
    } else {
      drawBox(pctx, r.gx + b.x, r.gy + b.y, b.z, b.w, b.d, b.h, palette(b.color))
    }
  }
  return {
    key: r.gx + r.w + r.gy + r.d,
    rect: r,
    sprite,
    sx: x0 - office.minX,
    sy: y0 - office.minY,
    dynamicParts: dynamicParts.length > 0 ? dynamicParts : undefined
  }
}

/** 繪製家具選單上的迷你等距縮圖。 */
function renderFurnitureThumbnail(def: FurnitureDef, canvasEl: HTMLCanvasElement): void {
  const tctx = canvasEl.getContext('2d')
  if (!tctx) return
  tctx.clearRect(0, 0, canvasEl.width, canvasEl.height)
  tctx.imageSmoothingEnabled = false
  const ordered = sortBoxesIso(def.boxes)
  const maxH = ordered.reduce((m, b) => Math.max(m, b.z + b.h), 1)
  const x0 = project(0, def.d).x - 2
  const x1 = project(def.w, 0).x + 2
  const y0 = project(0, 0, maxH).y - 2
  const y1 = project(def.w, def.d, 0).y + 2
  const pw = Math.max(1, x1 - x0)
  const ph = Math.max(1, y1 - y0)
  const scale = Math.min((canvasEl.width - 6) / pw, (canvasEl.height - 4) / ph, 1.4)
  tctx.save()
  tctx.translate(
    Math.round((canvasEl.width - pw * scale) / 2 - x0 * scale),
    Math.round((canvasEl.height - ph * scale) / 2 - y0 * scale)
  )
  tctx.scale(scale, scale)
  for (const b of ordered) {
    drawBox(tctx, b.x, b.y, b.z, b.w, b.d, b.h, palette(b.color))
  }
  tctx.restore()
}

let placedFurniture: PlacedFurniture[] = []
const customProps = new Map<string, Prop>()

function footprintOf(item: PlacedFurniture): Footprint | null {
  const def = FURNITURE_BY_ID.get(item.furnitureId)
  if (!def) return null
  const rot = getRotatedFurniture(def, item.rotation)
  return { gx: item.x, gy: item.y, w: rot.w, d: rot.d }
}

function rectsOverlap(a: Footprint, b: Footprint): boolean {
  const eps = 1e-4
  return a.gx < b.gx + b.w - eps && a.gx + a.w > b.gx + eps && a.gy < b.gy + b.d - eps && a.gy + a.d > b.gy + eps
}

interface PlacementCheck {
  ok: boolean
  reason?: string
}

let connectivityWarning = false

function mountAxisOf(item: PlacedFurniture, def: FurnitureDef): 'x' | 'y' | null {
  if (!def.mount) return null
  const baseAxis = def.mount === 'wall-x' ? 'x' : 'y'
  if (item.rotation % 2 === 0) return baseAxis
  return baseAxis === 'y' ? 'x' : 'y'
}

/** 檢查候選家具位置是否未超出邊界與重疊（牆面掛件僅吸附外牆、不佔用地面格；連通性於放開滑鼠後檢查）。 */
function validatePlacement(candidate: PlacedFurniture, ignorePlacedId?: string): PlacementCheck {
  const def = FURNITURE_BY_ID.get(candidate.furnitureId)
  if (!def) return { ok: false, reason: '未知家具' }
  const axis = mountAxisOf(candidate, def)

  if (axis) {
    const len = Math.max(def.w, def.d)
    if (axis === 'y') {
      if (Math.abs(candidate.y) > 1e-4) return { ok: false, reason: '牆面掛件須貼齊右後外牆' }
      if (candidate.x < 0 || candidate.x + len > layoutW) return { ok: false, reason: '超出牆面寬度' }
    } else {
      if (Math.abs(candidate.x) > 1e-4) return { ok: false, reason: '牆面掛件須貼齊左後外牆' }
      if (candidate.y < 0 || candidate.y + len > layoutD) return { ok: false, reason: '超出牆面長度' }
    }
    const cStart = axis === 'y' ? candidate.x : candidate.y
    const cEnd = cStart + len
    for (const item of placedFurniture) {
      if (item.id === ignorePlacedId) continue
      const itemDef = FURNITURE_BY_ID.get(item.furnitureId)
      if (!itemDef) continue
      const itemAxis = mountAxisOf(item, itemDef)
      if (itemAxis !== axis) continue
      const iLen = Math.max(itemDef.w, itemDef.d)
      const iStart = axis === 'y' ? item.x : item.y
      if (cStart < iStart + iLen - 1e-4 && cEnd > iStart + 1e-4) {
        return { ok: false, reason: '與同牆掛件重疊' }
      }
    }
    return { ok: true }
  }

  const rot = getRotatedFurniture(def, candidate.rotation)
  const rect: Footprint = { gx: candidate.x, gy: candidate.y, w: rot.w, d: rot.d }

  if (rect.gx < 0 || rect.gy < 0 || rect.gx + rect.w > layoutW || rect.gy + rect.d > layoutD) {
    return { ok: false, reason: '超出空間邊界' }
  }
  for (const s of baseSolids) {
    if (rectsOverlap(rect, s)) return { ok: false, reason: '與既有設施重疊' }
  }
  for (const item of placedFurniture) {
    if (item.id === ignorePlacedId) continue
    const itemDef = FURNITURE_BY_ID.get(item.furnitureId)
    if (itemDef?.mount) continue
    const f = footprintOf(item)
    if (!f) continue
    if (rectsOverlap(rect, f)) return { ok: false, reason: '與其他家具重疊' }
  }
  return { ok: true }
}

function currentLayoutSnapshot(): OfficeLayout {
  return {
    version: 2,
    w: layoutW,
    d: layoutD,
    emptyShell: layoutEmptyShell,
    zones: layoutZones,
    furniture: placedFurniture
  }
}

function saveLayoutToStorage(): void {
  try {
    localStorage.setItem(LAYOUT_LOCAL_KEY, JSON.stringify(currentLayoutSnapshot()))
  } catch {
    // 忽略 storage 配額錯誤
  }
}

/** 同步場上牆面掛件（窗戶、白板、海報）給 World 與 Sim。 */
function syncWorldWallMounts(): void {
  const windows: OfficeWindow[] = []
  const posters: WallPosterItem[] = []
  let wbRect: WallWhiteboardRect | null = layoutEmptyShell ? null : { axis: 'y', ...WHITEBOARD_RECT }
  let wbSpot: { gx: number; gy: number } | null = layoutEmptyShell ? null : WHITEBOARD_SPOT

  for (const item of placedFurniture) {
    const def = FURNITURE_BY_ID.get(item.furnitureId)
    if (!def?.mount) continue
    const axis = mountAxisOf(item, def) ?? 'y'
    const len = Math.max(def.w, def.d)
    const start = axis === 'y' ? item.x : item.y
    if (def.category === 'window') {
      windows.push({ axis, a: start, b: start + len, frame: axis === 'y' ? '#eef1f7' : '#c4cad8' })
    } else if (def.id === 'wall-whiteboard') {
      wbRect = { axis, a: start, b: start + len, z0: 13, z1: 32 }
      wbSpot = axis === 'y' ? { gx: start + len / 2, gy: 0.85 } : { gx: 0.85, gy: start + len / 2 }
    } else if (def.id === 'wall-poster') {
      posters.push({ axis, a: start, b: start + len, color: '#e86d5a' })
    }
  }

  // 若為毛胚空房，完全依場上擺放的窗戶決定；非毛胚模式則保留預設 5 扇窗戶並疊加自訂窗戶
  if (layoutEmptyShell) {
    world.setWindows(windows)
  } else {
    world.setWindows([...DEFAULT_OFFICE_WINDOWS, ...windows])
  }
  world.setWallPosters(posters)
  world.setWhiteboardRect(wbRect)
  sim.setWhiteboardSpot(wbSpot)
}

/**
 * 僅局部更新指定的家具 Prop（不重建底圖與其他既定 Props），
 * 並合併排序 office.props、重建 NavGrid、同步互動點與儲存至 localStorage。
 */
function commitLayoutChange(changedIds: string[], removeIds: string[] = [], persist = true): void {
  for (const id of removeIds) customProps.delete(id)
  for (const id of changedIds) {
    const item = placedFurniture.find((p) => p.id === id)
    if (!item) {
      customProps.delete(id)
      continue
    }
    const def = FURNITURE_BY_ID.get(item.furnitureId)
    if (def?.mount) {
      customProps.delete(id)
      continue
    }
    const prop = buildFurnitureProp(item)
    if (prop) customProps.set(id, prop)
    else customProps.delete(id)
  }

  const mergedProps = [...baseProps, ...customProps.values()].sort((a, b) => a.key - b.key)
  office.props.splice(0, office.props.length, ...mergedProps)

  const customSolids: Footprint[] = []
  for (const item of placedFurniture) {
    const itemDef = FURNITURE_BY_ID.get(item.furnitureId)
    if (!itemDef || itemDef.walkable || itemDef.mount) continue
    const f = footprintOf(item)
    if (f) customSolids.push(f)
  }
  office.solids.splice(0, office.solids.length, ...baseSolids, ...customSolids)
  nav.rebuild(office.solids)

  syncWorldWallMounts()
  const snap = currentLayoutSnapshot()
  syncDesks(snap, FURNITURE_BY_ID)
  const interactionSpots = computeInteractionSpots(snap, FURNITURE_BY_ID)
  sim.setHangouts(interactionSpots.length > 0 || layoutEmptyShell ? interactionSpots : HANGOUTS)

  // 若家具直接覆蓋到角色所在格，自動推移至鄰近空格並重算路徑
  sim.relocateBlockedCharacters()
  for (const ch of sim.chars.values()) {
    if (ch.mode === 'walking' && ch.path.some((p) => !nav.isFreeAt(p.gx, p.gy))) {
      const goal = ch.path[ch.path.length - 1]
      const nextPath = goal ? nav.findPath(ch, goal) : null
      if (nextPath && nextPath.length) ch.path = nextPath
      else {
        ch.mode = 'standing'
        ch.path = []
      }
    }
  }

  // 放開滑鼠後才執行 BFS 連通性檢查，若堵死座位或路徑則標紅框警告
  const conn = nav.validateConnectivity(office.solids, baseSolids)
  connectivityWarning = !conn.ok
  if (connectivityWarning) {
    toast('⚠ 通道警告：部分座位或區域可能被家具堵死', true)
  }

  if (persist) saveLayoutToStorage()
  refreshEditUi()
  kick()
}

/** 依目前的尺寸、毛胚狀態與區域設定重建辦公室底圖，並重新套用所有家具。 */
function rebuildSceneFromLayout(refitCamera = false): void {
  const baseLayout: OfficeLayout = {
    version: 2,
    w: layoutW,
    d: layoutD,
    emptyShell: layoutEmptyShell,
    zones: layoutZones,
    furniture: []
  }
  rebuildOffice(office, baseLayout)
  baseProps = [...office.props]
  baseSolids = [...office.solids]
  nav.resize(layoutW, layoutD, office.solids)
  sim.setNav(nav)
  view.setWorldSize(office.width, office.height)
  if (!refitCamera) view.resize(view.vw, view.vh)
  commitLayoutChange(
    placedFurniture.map((p) => p.id),
    [],
    true
  )
}

/** 檢查並切換空間尺寸；縮小時若有家具或區域超出新邊界則阻擋並提示。 */
function tryResizeOffice(newW: number, newD: number): boolean {
  if (newW === layoutW && newD === layoutD) return true

  for (const item of placedFurniture) {
    const def = FURNITURE_BY_ID.get(item.furnitureId)
    if (!def) continue
    const axis = mountAxisOf(item, def)
    if (axis === 'y') {
      const len = Math.max(def.w, def.d)
      if (item.x + len > newW) {
        toast(`無法縮小至 ${newW}×${newD}：牆面掛件「${def.name}」超出新寬度`, true)
        return false
      }
    } else if (axis === 'x') {
      const len = Math.max(def.w, def.d)
      if (item.y + len > newD) {
        toast(`無法縮小至 ${newW}×${newD}：牆面掛件「${def.name}」超出新深度`, true)
        return false
      }
    } else {
      const rot = getRotatedFurniture(def, item.rotation)
      if (item.x + rot.w > newW || item.y + rot.d > newD) {
        toast(`無法縮小至 ${newW}×${newD}：家具「${def.name}」超出新邊界`, true)
        return false
      }
    }
  }

  for (const z of layoutZones) {
    if (z.x + z.w > newW || z.y + z.d > newD) {
      toast(`無法縮小至 ${newW}×${newD}：區域「${z.label || z.id}」超出新邊界`, true)
      return false
    }
  }

  layoutW = newW
  layoutD = newD
  rebuildSceneFromLayout(true)
  toast(`空間尺寸已切換為 ${newW}×${newD}`)
  return true
}

type OfficePresetId = 'classic' | 'studio' | 'blank'

function buildPresetLayout(presetId: OfficePresetId): OfficeLayout {
  if (presetId === 'classic') {
    return {
      version: 2,
      w: DEFAULT_OFFICE_LAYOUT.w,
      d: DEFAULT_OFFICE_LAYOUT.d,
      emptyShell: false,
      zones: DEFAULT_ZONES.map((z) => ({ ...z, labelPos: z.labelPos ? { ...z.labelPos } : undefined })),
      furniture: DEFAULT_OFFICE_LAYOUT.furniture.map((f) => ({ ...f }))
    }
  }
  if (presetId === 'studio') {
    return {
      version: 2,
      w: 26,
      d: 18,
      emptyShell: true,
      zones: [
        { id: 'studio-work', x: 0, y: 0, w: 15, d: 10, themeId: 'warm-oak', material: 'wood', label: 'WORKSHOP' },
        { id: 'studio-meet', x: 15, y: 0, w: 11, d: 10, themeId: 'teal-slate', material: 'tile', label: 'MEETING' },
        { id: 'studio-lounge', x: 0, y: 10, w: 16, d: 8, themeId: 'lounge-plum', material: 'carpet', label: 'LOUNGE' },
        { id: 'studio-pantry', x: 16, y: 10, w: 10, d: 8, themeId: 'pantry-cream', material: 'checker', label: 'PANTRY' }
      ],
      furniture: [
        { id: 'st-win-1', furnitureId: 'wall-window', x: 3, y: 0, rotation: 0 },
        { id: 'st-win-2', furnitureId: 'wall-window', x: 10, y: 0, rotation: 0 },
        { id: 'st-win-3', furnitureId: 'wall-window', x: 19, y: 0, rotation: 0 },
        { id: 'st-wb-1', furnitureId: 'wall-whiteboard', x: 15, y: 0, rotation: 0 },
        { id: 'st-desk-1', furnitureId: 'work-desk', x: 2.5, y: 3, rotation: 0 },
        { id: 'st-chair-1', furnitureId: 'office-chair', x: 3.1, y: 4.1, rotation: 0 },
        { id: 'st-desk-2', furnitureId: 'work-desk', x: 6.5, y: 3, rotation: 0 },
        { id: 'st-chair-2', furnitureId: 'office-chair', x: 7.1, y: 4.1, rotation: 0 },
        { id: 'st-sofa-1', furnitureId: 'sofa-double', x: 3, y: 12, rotation: 0 },
        { id: 'st-coffee-1', furnitureId: 'coffee-counter', x: 19, y: 12, rotation: 0 }
      ]
    }
  }
  return {
    version: 2,
    w: 20,
    d: 14,
    emptyShell: true,
    zones: [],
    furniture: []
  }
}

function applyPresetLayout(layout: OfficeLayout, persist = true): void {
  layoutW = layout.w
  layoutD = layout.d
  layoutEmptyShell = Boolean(layout.emptyShell)
  layoutZones = (layout.zones ?? []).map((z) => ({ ...z, labelPos: z.labelPos ? { ...z.labelPos } : undefined }))
  placedFurniture = []
  customProps.clear()

  rebuildOffice(office, { version: 2, w: layoutW, d: layoutD, emptyShell: layoutEmptyShell, zones: layoutZones, furniture: [] })
  baseProps = [...office.props]
  baseSolids = [...office.solids]
  nav.resize(layoutW, layoutD, office.solids)
  sim.setNav(nav)
  view.setWorldSize(office.width, office.height)

  const changed: string[] = []
  for (const rawItem of layout.furniture) {
    if (!rawItem || typeof rawItem.id !== 'string' || typeof rawItem.furnitureId !== 'string') continue
    if (!FURNITURE_BY_ID.has(rawItem.furnitureId)) continue
    if (typeof rawItem.x !== 'number' || typeof rawItem.y !== 'number' || !Number.isFinite(rawItem.x) || !Number.isFinite(rawItem.y)) continue
    const rot = rawItem.rotation
    if (rot !== 0 && rot !== 1 && rot !== 2 && rot !== 3) continue
    const candidate: PlacedFurniture = {
      id: rawItem.id,
      furnitureId: rawItem.furnitureId,
      x: Math.round(rawItem.x * 2) / 2,
      y: Math.round(rawItem.y * 2) / 2,
      rotation: rot
    }
    if (!validatePlacement(candidate).ok) continue
    placedFurniture.push(candidate)
    changed.push(candidate.id)
  }
  commitLayoutChange(changed, [], persist)
}

function loadLayoutFromStorage(): void {
  let loaded: OfficeLayout | null = null
  try {
    const raw = localStorage.getItem(LAYOUT_LOCAL_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OfficeLayout>
      if (parsed && Array.isArray(parsed.furniture)) {
        const w = typeof parsed.w === 'number' && parsed.w >= 10 && parsed.w <= 48 ? parsed.w : DEFAULT_LAYOUT.w
        const d = typeof parsed.d === 'number' && parsed.d >= 10 && parsed.d <= 48 ? parsed.d : DEFAULT_LAYOUT.d
        const emptyShell = Boolean(parsed.emptyShell)
        const zones = Array.isArray(parsed.zones)
          ? parsed.zones
          : emptyShell
            ? []
            : DEFAULT_ZONES.map((z) => ({ ...z, labelPos: z.labelPos ? { ...z.labelPos } : undefined }))
        loaded = { version: 2, w, d, emptyShell, zones, furniture: parsed.furniture }
      }
    }
  } catch {
    loaded = null
  }
  // 首次無紀錄時，預設載入「經典辦公室」主題（原本的完整布局）
  applyPresetLayout(loaded ?? buildPresetLayout('classic'), false)
}

// --- 編輯模式狀態、UI 與碰撞預覽 -----------------------------------------------------------

const weatherBadgeEl = el<HTMLButtonElement>('weatherBadge')
const weatherPopEl = el<HTMLDivElement>('weatherPop')
const weatherPopStatusEl = el<HTMLDivElement>('weatherPopStatus')
const weatherPopErrEl = el<HTMLDivElement>('weatherPopErr')
const weatherRefreshBtn = el<HTMLButtonElement>('weatherRefreshBtn')
const weatherSearchForm = el<HTMLFormElement>('weatherSearchForm')
const weatherQueryInput = el<HTMLInputElement>('weatherQuery')
const weatherSearchBtn = el<HTMLButtonElement>('weatherSearchBtn')
const weatherResultsEl = el<HTMLUListElement>('weatherResults')
const weatherAutoBtn = el<HTMLButtonElement>('weatherAutoBtn')
const weatherQuickEl = el<HTMLDivElement>('weatherQuick')
const editPresetSelect = el<HTMLSelectElement>('editPreset')
const editSizeSelect = el<HTMLSelectElement>('editSize')
const editShellBtn = el<HTMLButtonElement>('editShell')
const editDrawZoneBtn = el<HTMLButtonElement>('editDrawZone')
const editZoneThemeSel = el<HTMLSelectElement>('editZoneTheme')
const editZoneMatSel = el<HTMLSelectElement>('editZoneMat')
const editZonesBtn = el<HTMLButtonElement>('editZonesBtn')
const editExportJsonBtn = el<HTMLButtonElement>('editExportJson')
const editImportJsonBtn = el<HTMLButtonElement>('editImportJson')
const zoneModalEl = el<HTMLDivElement>('zoneModal')
const zoneListEl = el<HTMLDivElement>('zoneListEl')
const zoneAddBtn = el<HTMLButtonElement>('zoneAddBtn')
const zoneCloseBtn = el<HTMLButtonElement>('zoneCloseBtn')
const layoutJsonModalEl = el<HTMLDivElement>('layoutJsonModal')
const layoutJsonTitleEl = el<HTMLDivElement>('layoutJsonTitle')
const layoutJsonTextEl = el<HTMLTextAreaElement>('layoutJsonText')
const layoutJsonErrEl = el<HTMLDivElement>('layoutJsonErr')
const layoutJsonCancelBtn = el<HTMLButtonElement>('layoutJsonCancel')
const layoutJsonApplyBtn = el<HTMLButtonElement>('layoutJsonApply')
const editToggleBtn = el<HTMLButtonElement>('editToggle')
const editBannerEl = el<HTMLDivElement>('editBanner')
const editHintEl = el<HTMLSpanElement>('editHint')
const editRotateBtn = el<HTMLButtonElement>('editRotate')
const editDeleteBtn = el<HTMLButtonElement>('editDelete')
const editClearBtn = el<HTMLButtonElement>('editClear')
const editDoneBtn = el<HTMLButtonElement>('editDone')
const furnitureBarEl = el<HTMLDivElement>('furnitureBar')
const furnitureTabsEl = el<HTMLDivElement>('furnitureTabs')
const furnitureCountEl = el<HTMLSpanElement>('furnitureCount')
const furnitureListEl = el<HTMLDivElement>('furnitureList')

let editMode = false
let activeCategory: (typeof FURNITURE_CATEGORIES)[number] = '全部'
let placingDef: FurnitureDef | null = null
let placingRot: 0 | 1 | 2 | 3 = 0
let selectedPlacedId: string | null = null
let hoverGrid: { gx: number; gy: number } | null = null
let previewCache: { key: string; prop: Prop | null } = { key: '', prop: null }

interface EditDragState {
  mode: 'place' | 'move'
  pointerId: number
  startX: number
  startY: number
  moved: boolean
  furnitureId: string
  placedId?: string
  origX: number
  origY: number
  origRot: 0 | 1 | 2 | 3
  grabOffsetX: number
  grabOffsetY: number
  gx: number
  gy: number
  rot: 0 | 1 | 2 | 3
}

let editDrag: EditDragState | null = null
let paletteDrag: { def: FurnitureDef; pointerId: number; startX: number; startY: number; active: boolean } | null = null

function snapHalf(v: number): number {
  return Math.round(v * 2) / 2
}

function clientToBitmap(clientX: number, clientY: number): { wx: number; wy: number } {
  const rect = canvas.getBoundingClientRect()
  return {
    wx: (clientX - rect.left - view.originX()) / view.zoom,
    wy: (clientY - rect.top - view.originY()) / view.zoom
  }
}

function clientToGridRaw(clientX: number, clientY: number): { gx: number; gy: number } {
  const { wx, wy } = clientToBitmap(clientX, clientY)
  const pt = unproject(wx, wy, -office.minX, -office.minY, 0)
  return { gx: pt.x, gy: pt.y }
}

function snapWallMount(def: FurnitureDef, rawGx: number, rawGy: number): { x: number; y: number; rot: 0 | 1 } {
  const len = Math.max(def.w, def.d)
  const baseIsX = def.mount === 'wall-x'
  if (rawGy <= rawGx) {
    const x = Math.max(0, Math.min(layoutW - len, snapHalf(rawGx - len / 2)))
    return { x, y: 0, rot: baseIsX ? 1 : 0 }
  }
  const y = Math.max(0, Math.min(layoutD - len, snapHalf(rawGy - len / 2)))
  return { x: 0, y, rot: baseIsX ? 0 : 1 }
}

function getPreviewCandidate(): { item: PlacedFurniture; ignoreId?: string } | null {
  if (editDrag) {
    return {
      item: {
        id: editDrag.placedId ?? '__preview__',
        furnitureId: editDrag.furnitureId,
        x: editDrag.gx,
        y: editDrag.gy,
        rotation: editDrag.rot
      },
      ignoreId: editDrag.placedId
    }
  }
  if (placingDef && hoverGrid) {
    if (placingDef.mount) {
      const m = snapWallMount(placingDef, hoverGrid.gx, hoverGrid.gy)
      return {
        item: {
          id: '__preview__',
          furnitureId: placingDef.id,
          x: m.x,
          y: m.y,
          rotation: m.rot
        }
      }
    }
    const rot = getRotatedFurniture(placingDef, placingRot)
    return {
      item: {
        id: '__preview__',
        furnitureId: placingDef.id,
        x: snapHalf(hoverGrid.gx - rot.w / 2),
        y: snapHalf(hoverGrid.gy - rot.d / 2),
        rotation: placingRot
      }
    }
  }
  return null
}

function getCachedPreviewProp(item: PlacedFurniture): Prop | null {
  const key = `${item.furnitureId}|${item.x}|${item.y}|${item.rotation}`
  if (previewCache.key !== key) {
    previewCache = { key, prop: buildFurnitureProp(item) }
  }
  return previewCache.prop
}

function hitTestPlaced(wx: number, wy: number): PlacedFurniture | null {
  const candidates = placedFurniture
    .map((item) => ({ item, prop: customProps.get(item.id) }))
    .filter((entry): entry is { item: PlacedFurniture; prop: Prop } => Boolean(entry.prop))
    .sort((a, b) => b.prop.key - a.prop.key)

  for (const { item, prop } of candidates) {
    const lx = Math.floor(wx - prop.sx)
    const ly = Math.floor(wy - prop.sy)
    if (lx >= 0 && ly >= 0 && lx < prop.sprite.width && ly < prop.sprite.height) {
      const pctx = prop.sprite.getContext('2d')
      if (pctx) {
        const alpha = pctx.getImageData(lx, ly, 1, 1).data[3]
        if (alpha > 20) return item
      }
    }
  }

  const pt = unproject(wx, wy, -office.minX, -office.minY, 0)
  for (const { item, prop } of candidates) {
    const r = prop.rect
    if (pt.x >= r.gx && pt.x <= r.gx + r.w && pt.y >= r.gy && pt.y <= r.gy + r.d) {
      return item
    }
  }

  // 牆面掛件命中檢測（依牆面矩形投影外包盒）
  for (const item of placedFurniture) {
    const def = FURNITURE_BY_ID.get(item.furnitureId)
    if (!def?.mount) continue
    const axis = mountAxisOf(item, def)
    const len = Math.max(def.w, def.d)
    const start = axis === 'y' ? item.x : item.y
    const p0 = axis === 'y' ? project(start, 0, 35) : project(0, start, 35)
    const p1 = axis === 'y' ? project(start + len, 0, 12) : project(0, start + len, 12)
    const bx0 = Math.min(p0.x, p1.x) - office.minX - 4
    const bx1 = Math.max(p0.x, p1.x) - office.minX + 4
    const by0 = Math.min(p0.y, p1.y) - office.minY - 4
    const by1 = Math.max(p0.y, p1.y) - office.minY + 4
    if (wx >= bx0 && wx <= bx1 && wy >= by0 && wy <= by1) return item
  }
  return null
}

function hitTestZoneLabel(wx: number, wy: number): OfficeZone | null {
  for (let i = layoutZones.length - 1; i >= 0; i--) {
    const z = layoutZones[i]
    if (z.labelHidden || !z.label.trim()) continue
    const lx = z.labelPos?.gx ?? z.x + 1.2
    const ly = z.labelPos?.gy ?? z.y + 0.9
    const p = project(lx, ly, 0)
    const sx = p.x - office.minX
    const sy = p.y - office.minY
    if (wx >= sx - 28 && wx <= sx + 28 && wy >= sy - 10 && wy <= sy + 10) return z
  }
  return null
}

function drawIsoQuad(c: CanvasRenderingContext2D, gx: number, gy: number, w: number, d: number): void {
  const pts = [project(gx, gy), project(gx + w, gy), project(gx + w, gy + d), project(gx, gy + d)]
  c.beginPath()
  pts.forEach((p, idx) => {
    const sx = view.originX() + (p.x - office.minX) * view.zoom
    const sy = view.originY() + (p.y - office.minY) * view.zoom
    if (idx === 0) c.moveTo(sx, sy)
    else c.lineTo(sx, sy)
  })
  c.closePath()
}

/** 繪製編輯模式覆蓋層：參考格線、已選中家具外框與紅綠碰撞預覽框。 */
function drawEditOverlay(c: CanvasRenderingContext2D): void {
  c.save()

  // 微弱等距參考格線，輔助對齊擺放
  c.strokeStyle = 'rgba(255, 255, 255, 0.06)'
  c.lineWidth = 1
  for (let gx = 0; gx <= layoutW; gx++) {
    const a = project(gx, 0)
    const b = project(gx, layoutD)
    c.beginPath()
    c.moveTo(view.originX() + (a.x - office.minX) * view.zoom, view.originY() + (a.y - office.minY) * view.zoom)
    c.lineTo(view.originX() + (b.x - office.minX) * view.zoom, view.originY() + (b.y - office.minY) * view.zoom)
    c.stroke()
  }
  for (let gy = 0; gy <= layoutD; gy++) {
    const a = project(0, gy)
    const b = project(layoutW, gy)
    c.beginPath()
    c.moveTo(view.originX() + (a.x - office.minX) * view.zoom, view.originY() + (a.y - office.minY) * view.zoom)
    c.lineTo(view.originX() + (b.x - office.minX) * view.zoom, view.originY() + (b.y - office.minY) * view.zoom)
    c.stroke()
  }

  // BFS 連通性警告：標示紅色警示邊框
  if (connectivityWarning) {
    drawIsoQuad(c, 0, 0, layoutW, layoutD)
    c.strokeStyle = 'rgba(239, 68, 68, 0.85)'
    c.lineWidth = 2.5
    c.stroke()
  }

  // 框選區域拖曳預覽
  if (zoneDrawDrag) {
    const x0 = Math.min(zoneDrawDrag.startGx, zoneDrawDrag.curGx)
    const y0 = Math.min(zoneDrawDrag.startGy, zoneDrawDrag.curGy)
    const x1 = Math.max(zoneDrawDrag.startGx, zoneDrawDrag.curGx)
    const y1 = Math.max(zoneDrawDrag.startGy, zoneDrawDrag.curGy)
    const zw = Math.max(1, x1 - x0)
    const zd = Math.max(1, y1 - y0)
    const cx0 = Math.min(x0, layoutW - 1)
    const cy0 = Math.min(y0, layoutD - 1)
    const cw = Math.min(zw, layoutW - cx0)
    const cd = Math.min(zd, layoutD - cy0)
    const theme = ZONE_THEME_MAP.get(editZoneThemeSel.value) ?? CURATED_ZONE_THEMES[0]
    drawIsoQuad(c, cx0, cy0, cw, cd)
    c.fillStyle = `${theme.accent}44`
    c.fill()
    c.strokeStyle = theme.accent
    c.lineWidth = 2
    c.stroke()
    const center = project(cx0 + cw / 2, cy0 + cd / 2)
    c.fillStyle = '#fdfdfd'
    c.font = 'bold 12px system-ui, sans-serif'
    c.textAlign = 'center'
    c.fillText(`${cw}×${cd}`, view.originX() + (center.x - office.minX) * view.zoom, view.originY() + (center.y - office.minY) * view.zoom)
  }

  // 已選中的家具高亮標示
  if (selectedPlacedId) {
    const sel = placedFurniture.find((p) => p.id === selectedPlacedId)
    const f = sel ? footprintOf(sel) : null
    if (f) {
      drawIsoQuad(c, f.gx, f.gy, f.w, f.d)
      c.fillStyle = editDrag?.placedId === selectedPlacedId ? 'rgba(96, 165, 250, 0.16)' : 'rgba(240, 179, 90, 0.22)'
      c.fill()
      c.strokeStyle = editDrag?.placedId === selectedPlacedId ? 'rgba(147, 197, 253, 0.85)' : '#f0b35a'
      c.lineWidth = 2
      if (editDrag?.placedId === selectedPlacedId) c.setLineDash([4, 3])
      c.stroke()
      c.setLineDash([])
    }
  }

  // 拖曳或放置預覽：半透明精靈 + 紅/綠碰撞預覽框
  const preview = getPreviewCandidate()
  if (preview) {
    const def = FURNITURE_BY_ID.get(preview.item.furnitureId)
    if (def) {
      const rot = getRotatedFurniture(def, preview.item.rotation)
      const check = validatePlacement(preview.item, preview.ignoreId)
      const prop = getCachedPreviewProp(preview.item)

      drawIsoQuad(c, preview.item.x, preview.item.y, rot.w, rot.d)
      c.fillStyle = check.ok ? 'rgba(34, 197, 94, 0.28)' : 'rgba(239, 68, 68, 0.34)'
      c.fill()
      c.strokeStyle = check.ok ? '#22c55e' : '#ef4444'
      c.lineWidth = 2
      c.stroke()

      if (prop) {
        c.save()
        c.globalAlpha = check.ok ? 0.78 : 0.56
        c.imageSmoothingEnabled = view.zoom < 1
        c.drawImage(
          prop.sprite,
          view.originX() + prop.sx * view.zoom,
          view.originY() + prop.sy * view.zoom,
          prop.sprite.width * view.zoom,
          prop.sprite.height * view.zoom
        )
        c.restore()
      }

      if (!check.ok && check.reason) {
        const center = project(preview.item.x + rot.w / 2, preview.item.y + rot.d / 2, 18)
        const tx = view.originX() + (center.x - office.minX) * view.zoom
        const ty = view.originY() + (center.y - office.minY) * view.zoom - 12
        c.font = '600 11px system-ui, -apple-system, sans-serif'
        const tw = c.measureText(check.reason).width + 14
        const rx = Math.round(tx - tw / 2)
        const ry = Math.round(ty - 18)
        c.fillStyle = 'rgba(127, 29, 29, 0.92)'
        c.strokeStyle = '#ef4444'
        c.lineWidth = 1
        c.beginPath()
        c.roundRect(rx, ry, tw, 20, 5)
        c.fill()
        c.stroke()
        c.fillStyle = '#fee2e2'
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        c.fillText(check.reason, tx, ry + 10)
      }
    }
  }

  c.restore()
}

function renderFurniturePalette(): void {
  furnitureTabsEl.replaceChildren()
  for (const cat of FURNITURE_CATEGORIES) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = `furn-tab${activeCategory === cat ? ' is-active' : ''}`
    btn.textContent = cat
    btn.addEventListener('click', () => {
      activeCategory = cat
      renderFurniturePalette()
    })
    furnitureTabsEl.append(btn)
  }

  furnitureListEl.replaceChildren()
  const items = activeCategory === '全部' ? FURNITURE_CATALOG : FURNITURE_CATALOG.filter((d) => d.category === activeCategory)
  for (const def of items) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.dataset.furnId = def.id
    btn.className = `furn-item${placingDef?.id === def.id ? ' is-selected' : ''}`
    btn.title = `${def.name} (${def.w}×${def.d}) - 點選或拖曳至辦公室放置`

    const thumb = document.createElement('canvas')
    thumb.className = 'furn-thumb'
    thumb.width = 48
    thumb.height = 40
    renderFurnitureThumbnail(def, thumb)

    const name = document.createElement('span')
    name.className = 'furn-name'
    name.textContent = def.name

    const size = document.createElement('span')
    size.className = 'furn-size'
    size.textContent = `${def.w}×${def.d}`

    btn.append(thumb, name, size)

    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      paletteDrag = { def, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false }
    })
    btn.addEventListener('click', () => {
      if (placingDef?.id === def.id) {
        placingDef = null
      } else {
        placingDef = def
        placingRot = 0
        selectedPlacedId = null
      }
      refreshEditUi()
      requestDraw()
    })
    furnitureListEl.append(btn)
  }
}

function refreshEditUi(): void {
  editToggleBtn.classList.toggle('on', editMode)
  editBannerEl.hidden = !editMode
  furnitureBarEl.hidden = !editMode
  canvas.classList.toggle('editing', editMode)
  furnitureCountEl.textContent = `已擺放 ${placedFurniture.length} 件自訂家具`

  const sizeKey = `${layoutW}x${layoutD}`
  if (STANDARD_OFFICE_SIZES.some((s) => `${s.w}x${s.d}` === sizeKey)) {
    editSizeSelect.value = sizeKey
  }
  editShellBtn.classList.toggle('is-on', layoutEmptyShell)
  editShellBtn.textContent = layoutEmptyShell ? '毛胚：開' : '毛胚'
  editDrawZoneBtn.classList.toggle('is-on', zoneDrawMode)
  editZoneThemeSel.hidden = !zoneDrawMode
  editZoneMatSel.hidden = !zoneDrawMode

  const selItem = selectedPlacedId ? placedFurniture.find((p) => p.id === selectedPlacedId) : undefined
  if (selectedPlacedId && !selItem) selectedPlacedId = null

  const canRotate = Boolean(placingDef || selectedPlacedId)
  const canDelete = Boolean(selectedPlacedId)
  editRotateBtn.disabled = !canRotate
  editDeleteBtn.disabled = !canDelete
  editClearBtn.disabled = placedFurniture.length === 0

  if (zoneDrawMode) {
    editHintEl.textContent = '在畫布上按住並拖曳框選範圍建立區域 · [Esc] 結束框選'
  } else if (placingDef) {
    editHintEl.textContent = `放置中：${placingDef.name} · 拖曳或點擊放置 · [R] 旋轉 · [Esc] 取消`
  } else if (selItem) {
    const def = FURNITURE_BY_ID.get(selItem.furnitureId)
    editHintEl.textContent = `已選取：${def?.name ?? selItem.furnitureId} · 拖曳移動 · [R] 旋轉 · [Del] 刪除`
  } else {
    editHintEl.textContent = '點選或拖曳下方家具放置，或點擊場上家具調整位置 · [R] 旋轉 · [Del] 刪除 · [Esc] 結束'
  }

  for (let i = 0; i < furnitureListEl.children.length; i++) {
    const child = furnitureListEl.children[i]
    if (!(child instanceof HTMLElement)) continue
    child.classList.toggle('is-selected', Boolean(placingDef && child.dataset.furnId === placingDef.id))
  }
}

function setEditMode(on: boolean): void {
  if (editMode === on) return
  editMode = on
  editDrag = null
  paletteDrag = null
  hoverGrid = null
  if (!on) {
    zoneDrawMode = false
    zoneDrawDrag = null
  }
  if (on) {
    select(null)
    if (needsChip.open) needsChip.close()
    world.whiteboardHover = false
    canvas.classList.remove('pointer')
    renderFurniturePalette()
  } else {
    placingDef = null
    selectedPlacedId = null
    canvas.classList.remove('can-grab', 'grabbing')
  }
  refreshEditUi()
  requestDraw()
}

function rotateCurrentTarget(): void {
  if (!editMode) return
  if (editDrag) {
    editDrag.rot = ((editDrag.rot + 1) % 4) as 0 | 1 | 2 | 3
    if (editDrag.mode === 'place') placingRot = editDrag.rot
    requestDraw()
    return
  }
  if (placingDef) {
    placingRot = ((placingRot + 1) % 4) as 0 | 1 | 2 | 3
    requestDraw()
    return
  }
  if (selectedPlacedId) {
    const item = placedFurniture.find((p) => p.id === selectedPlacedId)
    if (!item) return
    const def = FURNITURE_BY_ID.get(item.furnitureId)
    const nextRot = ((item.rotation + 1) % 4) as 0 | 1 | 2 | 3
    let candidate: PlacedFurniture = { ...item, rotation: nextRot }
    if (def?.mount) {
      const len = Math.max(def.w, def.d)
      const nextAxis = mountAxisOf(candidate, def)
      candidate =
        nextAxis === 'y'
          ? { ...candidate, x: Math.max(0, Math.min(layoutW - len, item.y)), y: 0 }
          : { ...candidate, x: 0, y: Math.max(0, Math.min(layoutD - len, item.x)) }
    }
    const check = validatePlacement(candidate, item.id)
    if (!check.ok) {
      toast(check.reason ? `無法旋轉：${check.reason}` : '此處空間不足，無法旋轉', true)
      return
    }
    item.x = candidate.x
    item.y = candidate.y
    item.rotation = candidate.rotation
    commitLayoutChange([item.id])
  }
}

function deleteSelectedFurniture(): void {
  if (!editMode || !selectedPlacedId) return
  const targetId = selectedPlacedId
  const idx = placedFurniture.findIndex((p) => p.id === targetId)
  if (idx < 0) return
  placedFurniture.splice(idx, 1)
  selectedPlacedId = null
  if (editDrag?.placedId === targetId) editDrag = null
  commitLayoutChange([], [targetId])
}

editToggleBtn.addEventListener('click', () => setEditMode(!editMode))
editDoneBtn.addEventListener('click', () => setEditMode(false))
editRotateBtn.addEventListener('click', rotateCurrentTarget)
editDeleteBtn.addEventListener('click', deleteSelectedFurniture)
editClearBtn.addEventListener('click', () => {
  if (placedFurniture.length === 0) return
  const removedIds = placedFurniture.map((p) => p.id)
  placedFurniture = []
  selectedPlacedId = null
  editDrag = null
  commitLayoutChange([], removedIds)
  toast('已清除所有自訂家具配置')
})

for (const t of CURATED_ZONE_THEMES) {
  const opt = document.createElement('option')
  opt.value = t.id
  opt.textContent = t.name
  editZoneThemeSel.append(opt)
}

editPresetSelect.addEventListener('change', () => {
  const preset = editPresetSelect.value as OfficePresetId
  applyPresetLayout(buildPresetLayout(preset), true)
  view.fit()
  toast(preset === 'classic' ? '已套用「經典辦公室」預設主題' : preset === 'studio' ? '已套用「寬敞工作室」主題' : '已套用「純淨毛胚」主題')
})

editDrawZoneBtn.addEventListener('click', () => {
  zoneDrawMode = !zoneDrawMode
  zoneDrawDrag = null
  if (zoneDrawMode) {
    placingDef = null
    selectedPlacedId = null
  }
  refreshEditUi()
  requestDraw()
})

editSizeSelect.addEventListener('change', () => {
  const [wStr, dStr] = editSizeSelect.value.split('x')
  const w = Number(wStr)
  const d = Number(dStr)
  if (!Number.isFinite(w) || !Number.isFinite(d)) return
  if (!tryResizeOffice(w, d)) {
    editSizeSelect.value = `${layoutW}x${layoutD}`
  }
})

editShellBtn.addEventListener('click', () => {
  layoutEmptyShell = !layoutEmptyShell
  if (layoutEmptyShell) {
    // 切換為毛胚空房時，清空預設硬裝潢與固定名牌
    layoutZones = []
  } else if (layoutZones.length === 0) {
    layoutZones = DEFAULT_ZONES.map((z) => ({ ...z, labelPos: z.labelPos ? { ...z.labelPos } : undefined }))
  }
  rebuildSceneFromLayout(false)
  toast(layoutEmptyShell ? '已切換為毛胚空房模式' : '已恢復預設硬裝潢')
})

const FLOOR_MATERIAL_OPTIONS: Array<{ value: FloorMaterial; label: string }> = [
  { value: 'checker', label: '棋盤' },
  { value: 'wood', label: '木紋' },
  { value: 'tile', label: '磁磚' },
  { value: 'carpet', label: '地毯' },
  { value: 'grid', label: '格柵' },
  { value: 'solid', label: '純色' }
]

function renderZoneModalList(): void {
  zoneListEl.replaceChildren()
  layoutZones.forEach((z, idx) => {
    const row = document.createElement('div')
    row.className = 'zone-row'

    const labelInput = document.createElement('input')
    labelInput.value = z.label
    labelInput.placeholder = '區域名稱'
    labelInput.addEventListener('change', () => {
      z.label = labelInput.value
      rebuildSceneFromLayout(false)
    })

    const makeNumInput = (val: number, max: number, min: number, onChange: (n: number) => void) => {
      const inp = document.createElement('input')
      inp.type = 'number'
      inp.min = String(min)
      inp.max = String(max)
      inp.value = String(val)
      inp.addEventListener('change', () => {
        const n = Math.max(min, Math.min(max, Math.round(Number(inp.value) || min)))
        inp.value = String(n)
        onChange(n)
        rebuildSceneFromLayout(false)
      })
      return inp
    }

    const xInp = makeNumInput(z.x, layoutW - 1, 0, (n) => (z.x = n))
    const yInp = makeNumInput(z.y, layoutD - 1, 0, (n) => (z.y = n))
    const wInp = makeNumInput(z.w, layoutW, 1, (n) => (z.w = Math.min(n, layoutW - z.x)))
    const dInp = makeNumInput(z.d, layoutD, 1, (n) => (z.d = Math.min(n, layoutD - z.y)))

    const themeSel = document.createElement('select')
    for (const t of CURATED_ZONE_THEMES) {
      const opt = document.createElement('option')
      opt.value = t.id
      opt.textContent = t.name
      if (t.id === z.themeId) opt.selected = true
      themeSel.append(opt)
    }
    themeSel.addEventListener('change', () => {
      z.themeId = themeSel.value
      rebuildSceneFromLayout(false)
    })

    const matSel = document.createElement('select')
    for (const m of FLOOR_MATERIAL_OPTIONS) {
      const opt = document.createElement('option')
      opt.value = m.value
      opt.textContent = m.label
      if (m.value === z.material) opt.selected = true
      matSel.append(opt)
    }
    matSel.addEventListener('change', () => {
      z.material = matSel.value as FloorMaterial
      rebuildSceneFromLayout(false)
    })

    const btns = document.createElement('div')
    btns.style.display = 'flex'
    btns.style.gap = '4px'

    const hideBtn = document.createElement('button')
    hideBtn.type = 'button'
    hideBtn.className = `edit-btn${z.labelHidden ? '' : ' is-on'}`
    hideBtn.textContent = z.labelHidden ? '隱藏' : '名牌'
    hideBtn.addEventListener('click', () => {
      z.labelHidden = !z.labelHidden
      hideBtn.classList.toggle('is-on', !z.labelHidden)
      hideBtn.textContent = z.labelHidden ? '隱藏' : '名牌'
      saveLayoutToStorage()
      kick()
    })

    const delBtn = document.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'edit-btn is-danger'
    delBtn.textContent = '✕'
    delBtn.addEventListener('click', () => {
      layoutZones.splice(idx, 1)
      renderZoneModalList()
      rebuildSceneFromLayout(false)
    })

    btns.append(hideBtn, delBtn)
    row.append(labelInput, xInp, yInp, wInp, dInp, themeSel, matSel, btns)
    zoneListEl.append(row)
  })
}

editZonesBtn.addEventListener('click', () => {
  renderZoneModalList()
  zoneModalEl.hidden = false
})
zoneAddBtn.addEventListener('click', () => {
  const idx = layoutZones.length
  const theme = CURATED_ZONE_THEMES[idx % CURATED_ZONE_THEMES.length]
  layoutZones.push({
    id: `zone-${Date.now().toString(36)}`,
    x: 0,
    y: 0,
    w: Math.min(6, layoutW),
    d: Math.min(6, layoutD),
    themeId: theme.id,
    material: 'wood',
    label: `ZONE ${idx + 1}`
  })
  renderZoneModalList()
  rebuildSceneFromLayout(false)
})
zoneCloseBtn.addEventListener('click', () => {
  zoneModalEl.hidden = true
})

let jsonModalMode: 'export' | 'import' = 'export'
editExportJsonBtn.addEventListener('click', () => {
  jsonModalMode = 'export'
  layoutJsonTitleEl.textContent = '匯出 OfficeLayout JSON 範本'
  layoutJsonTextEl.value = JSON.stringify(currentLayoutSnapshot(), null, 2)
  layoutJsonErrEl.hidden = true
  layoutJsonApplyBtn.textContent = '複製 JSON'
  layoutJsonModalEl.hidden = false
})
editImportJsonBtn.addEventListener('click', () => {
  jsonModalMode = 'import'
  layoutJsonTitleEl.textContent = '匯入 OfficeLayout JSON 範本'
  layoutJsonTextEl.value = ''
  layoutJsonErrEl.hidden = true
  layoutJsonApplyBtn.textContent = '套用範本'
  layoutJsonModalEl.hidden = false
})
layoutJsonCancelBtn.addEventListener('click', () => {
  layoutJsonModalEl.hidden = true
})
layoutJsonApplyBtn.addEventListener('click', () => {
  if (jsonModalMode === 'export') {
    void navigator.clipboard?.writeText(layoutJsonTextEl.value)
    toast('已複製 OfficeLayout JSON 至剪貼簿')
    layoutJsonModalEl.hidden = true
    return
  }
  try {
    const parsed = JSON.parse(layoutJsonTextEl.value) as Partial<OfficeLayout>
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.furniture)) {
      throw new Error('JSON 必須包含 furniture 陣列')
    }
    const nextW = typeof parsed.w === 'number' && parsed.w >= 10 && parsed.w <= 48 ? parsed.w : DEFAULT_LAYOUT.w
    const nextD = typeof parsed.d === 'number' && parsed.d >= 10 && parsed.d <= 48 ? parsed.d : DEFAULT_LAYOUT.d
    const nextEmpty = Boolean(parsed.emptyShell)
    const nextZones = Array.isArray(parsed.zones)
      ? parsed.zones
      : nextEmpty
        ? []
        : DEFAULT_ZONES.map((z) => ({ ...z, labelPos: z.labelPos ? { ...z.labelPos } : undefined }))
    layoutW = nextW
    layoutD = nextD
    layoutEmptyShell = nextEmpty
    layoutZones = nextZones
    placedFurniture = []
    customProps.clear()
    for (const rawItem of parsed.furniture) {
      if (!rawItem || typeof rawItem.id !== 'string' || typeof rawItem.furnitureId !== 'string') continue
      if (!FURNITURE_BY_ID.has(rawItem.furnitureId)) continue
      const candidate: PlacedFurniture = {
        id: rawItem.id,
        furnitureId: rawItem.furnitureId,
        x: Math.round(rawItem.x * 2) / 2,
        y: Math.round(rawItem.y * 2) / 2,
        rotation: rawItem.rotation === 1 || rawItem.rotation === 2 || rawItem.rotation === 3 ? rawItem.rotation : 0
      }
      if (validatePlacement(candidate).ok) placedFurniture.push(candidate)
    }
    rebuildSceneFromLayout(true)
    layoutJsonModalEl.hidden = true
    toast(`已套用範本（${layoutW}×${layoutD}，${placedFurniture.length} 件家具）`)
  } catch (err) {
    layoutJsonErrEl.textContent = err instanceof Error ? err.message : 'JSON 解析失敗'
    layoutJsonErrEl.hidden = false
  }
})

window.addEventListener('pointermove', (e) => {
  if (!paletteDrag || paletteDrag.pointerId !== e.pointerId) return
  if (!paletteDrag.active && Math.hypot(e.clientX - paletteDrag.startX, e.clientY - paletteDrag.startY) > 6) {
    paletteDrag.active = true
    placingDef = paletteDrag.def
    placingRot = 0
    selectedPlacedId = null
    refreshEditUi()
  }
  if (paletteDrag.active) {
    hoverGrid = clientToGridRaw(e.clientX, e.clientY)
    requestDraw()
  }
})

window.addEventListener('pointerup', (e) => {
  if (!paletteDrag || paletteDrag.pointerId !== e.pointerId) return
  const pd = paletteDrag
  paletteDrag = null
  if (!pd.active) return
  const rect = canvas.getBoundingClientRect()
  const insideCanvas = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom
  const overBar = furnitureBarEl.contains(e.target as Node) || editBannerEl.contains(e.target as Node)
  if (insideCanvas && !overBar && placingDef) {
    const raw = clientToGridRaw(e.clientX, e.clientY)
    const rot = getRotatedFurniture(placingDef, placingRot)
    const gx = snapHalf(raw.gx - rot.w / 2)
    const gy = snapHalf(raw.gy - rot.d / 2)
    const candidate: PlacedFurniture = {
      id: `furn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      furnitureId: placingDef.id,
      x: gx,
      y: gy,
      rotation: placingRot
    }
    const check = validatePlacement(candidate)
    if (check.ok) {
      placedFurniture.push(candidate)
      selectedPlacedId = candidate.id
      commitLayoutChange([candidate.id])
    } else {
      toast(check.reason ? `無法放置：${check.reason}` : '無法放置於此處', true)
      requestDraw()
    }
  }
})

window.addEventListener('pointercancel', (e) => {
  if (paletteDrag && paletteDrag.pointerId === e.pointerId) {
    paletteDrag = null
  }
})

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
  const baseBg = backdropColorFor(weatherService.getState())
  const grad = c.createLinearGradient(0, 0, 0, view.vh)
  grad.addColorStop(0, shade(baseBg, 1.08))
  grad.addColorStop(1, baseBg)
  c.fillStyle = grad
  c.fillRect(0, 0, view.vw, view.vh)
  // Hard pixels when magnified, smooth resampling when shrunk below 1x.
  c.imageSmoothingEnabled = view.zoom < 1
  c.imageSmoothingQuality = 'high'
  c.drawImage(world.canvas, view.originX(), view.originY(), office.width * view.zoom, office.height * view.zoom)
  if (editMode) drawEditOverlay(c)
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

loadLayoutFromStorage()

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

canvas.addEventListener('contextmenu', (e) => {
  if (editMode) e.preventDefault()
})

canvas.addEventListener('pointerleave', () => {
  if (!editMode || editDrag) return
  if (hoverGrid) {
    hoverGrid = null
    requestDraw()
  }
  canvas.classList.remove('can-grab')
})

let labelDrag: { zoneId: string; pointerId: number } | null = null
let zoneDrawMode = false
let zoneDrawDrag: { pointerId: number; startGx: number; startGy: number; curGx: number; curGy: number } | null = null

function snapZoneInt(v: number, max: number): number {
  return Math.max(0, Math.min(max, Math.round(v)))
}

canvas.addEventListener('pointerdown', (e) => {
  if (editMode) {
    if (e.button === 1 || e.button === 2) {
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false }
      canvas.setPointerCapture(e.pointerId)
      return
    }
    if (e.button !== 0) return

    const { wx, wy } = clientToBitmap(e.clientX, e.clientY)
    const raw = clientToGridRaw(e.clientX, e.clientY)

    if (zoneDrawMode) {
      const gx = snapZoneInt(raw.gx, layoutW)
      const gy = snapZoneInt(raw.gy, layoutD)
      zoneDrawDrag = { pointerId: e.pointerId, startGx: gx, startGy: gy, curGx: gx, curGy: gy }
      canvas.setPointerCapture(e.pointerId)
      requestDraw()
      return
    }

    if (placingDef) {
      const m = placingDef.mount ? snapWallMount(placingDef, raw.gx, raw.gy) : null
      const rot = m ? m.rot : placingRot
      const rotSize = getRotatedFurniture(placingDef, rot)
      const gx = m ? m.x : snapHalf(raw.gx - rotSize.w / 2)
      const gy = m ? m.y : snapHalf(raw.gy - rotSize.d / 2)
      hoverGrid = raw
      editDrag = {
        mode: 'place',
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        furnitureId: placingDef.id,
        origX: gx,
        origY: gy,
        origRot: rot,
        grabOffsetX: rotSize.w / 2,
        grabOffsetY: rotSize.d / 2,
        gx,
        gy,
        rot
      }
      canvas.setPointerCapture(e.pointerId)
      requestDraw()
      return
    }

    const hitLabel = hitTestZoneLabel(wx, wy)
    if (hitLabel) {
      labelDrag = { zoneId: hitLabel.id, pointerId: e.pointerId }
      canvas.setPointerCapture(e.pointerId)
      canvas.classList.add('grabbing')
      return
    }

    const hit = hitTestPlaced(wx, wy)
    if (hit) {
      selectedPlacedId = hit.id
      editDrag = {
        mode: 'move',
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        furnitureId: hit.furnitureId,
        placedId: hit.id,
        origX: hit.x,
        origY: hit.y,
        origRot: hit.rotation,
        grabOffsetX: raw.gx - hit.x,
        grabOffsetY: raw.gy - hit.y,
        gx: hit.x,
        gy: hit.y,
        rot: hit.rotation
      }
      canvas.setPointerCapture(e.pointerId)
      canvas.classList.add('grabbing')
      refreshEditUi()
      requestDraw()
      return
    }

    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false }
    canvas.setPointerCapture(e.pointerId)
    return
  }

  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false }
  canvas.setPointerCapture(e.pointerId)
})

canvas.addEventListener('pointermove', (e) => {
  if (editMode) {
    if (zoneDrawDrag && zoneDrawDrag.pointerId === e.pointerId) {
      const raw = clientToGridRaw(e.clientX, e.clientY)
      zoneDrawDrag.curGx = snapZoneInt(raw.gx, layoutW)
      zoneDrawDrag.curGy = snapZoneInt(raw.gy, layoutD)
      requestDraw()
      return
    }
    if (labelDrag && labelDrag.pointerId === e.pointerId) {
      const raw = clientToGridRaw(e.clientX, e.clientY)
      const z = layoutZones.find((item) => item.id === labelDrag?.zoneId)
      if (z) {
        z.labelPos = {
          gx: Math.max(0.5, Math.min(layoutW - 0.5, snapHalf(raw.gx))),
          gy: Math.max(0.5, Math.min(layoutD - 0.5, snapHalf(raw.gy)))
        }
        kick()
      }
      return
    }
    if (editDrag && editDrag.pointerId === e.pointerId) {
      const raw = clientToGridRaw(e.clientX, e.clientY)
      if (!editDrag.moved && Math.hypot(e.clientX - editDrag.startX, e.clientY - editDrag.startY) > 3) {
        editDrag.moved = true
      }
      const def = FURNITURE_BY_ID.get(editDrag.furnitureId)
      if (def?.mount) {
        const m = snapWallMount(def, raw.gx, raw.gy)
        editDrag.gx = m.x
        editDrag.gy = m.y
        editDrag.rot = m.rot
        hoverGrid = raw
      } else if (editDrag.mode === 'place' && def) {
        const rot = getRotatedFurniture(def, editDrag.rot)
        editDrag.gx = snapHalf(raw.gx - rot.w / 2)
        editDrag.gy = snapHalf(raw.gy - rot.d / 2)
        hoverGrid = raw
      } else {
        editDrag.gx = snapHalf(raw.gx - editDrag.grabOffsetX)
        editDrag.gy = snapHalf(raw.gy - editDrag.grabOffsetY)
      }
      requestDraw()
      return
    }

    if (!drag || drag.id !== e.pointerId) {
      if (placingDef) {
        hoverGrid = clientToGridRaw(e.clientX, e.clientY)
        canvas.classList.remove('can-grab')
        requestDraw()
      } else {
        const { wx, wy } = clientToBitmap(e.clientX, e.clientY)
        canvas.classList.toggle('can-grab', hitTestPlaced(wx, wy) !== null)
      }
      return
    }
  }

  if (!drag || drag.id !== e.pointerId) {
    // 滑鼠懸停在牆面白板時顯示指標與高光
    const { wx, wy } = clientToBitmap(e.clientX, e.clientY)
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
  if (editMode && placingDef) hoverGrid = clientToGridRaw(e.clientX, e.clientY)
  requestDraw()
})

canvas.addEventListener('pointerup', (e) => {
  if (editMode && zoneDrawDrag && zoneDrawDrag.pointerId === e.pointerId) {
    const zdrag = zoneDrawDrag
    zoneDrawDrag = null
    const x0 = Math.min(zdrag.startGx, zdrag.curGx)
    const y0 = Math.min(zdrag.startGy, zdrag.curGy)
    const x1 = Math.max(zdrag.startGx, zdrag.curGx)
    const y1 = Math.max(zdrag.startGy, zdrag.curGy)
    const w = Math.max(1, x1 - x0)
    const d = Math.max(1, y1 - y0)
    const cx0 = Math.min(x0, layoutW - 1)
    const cy0 = Math.min(y0, layoutD - 1)
    const cw = Math.min(w, layoutW - cx0)
    const cd = Math.min(d, layoutD - cy0)
    if (cw >= 1 && cd >= 1) {
      const idx = layoutZones.length + 1
      layoutZones.push({
        id: `zone-${Date.now().toString(36)}`,
        x: cx0,
        y: cy0,
        w: cw,
        d: cd,
        themeId: editZoneThemeSel.value || CURATED_ZONE_THEMES[0].id,
        material: (editZoneMatSel.value as FloorMaterial) || 'wood',
        label: `ZONE ${idx}`
      })
      rebuildSceneFromLayout(false)
      toast(`已建立區域 (${cw}×${cd})`)
    } else {
      requestDraw()
    }
    return
  }
  if (editMode && labelDrag && labelDrag.pointerId === e.pointerId) {
    labelDrag = null
    canvas.classList.remove('grabbing')
    saveLayoutToStorage()
    kick()
    return
  }
  if (editMode && editDrag && editDrag.pointerId === e.pointerId) {
    const activeDrag = editDrag
    editDrag = null
    canvas.classList.remove('grabbing')

    if (activeDrag.mode === 'place') {
      const candidate: PlacedFurniture = {
        id: `furn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        furnitureId: activeDrag.furnitureId,
        x: activeDrag.gx,
        y: activeDrag.gy,
        rotation: activeDrag.rot
      }
      const check = validatePlacement(candidate)
      if (check.ok) {
        placedFurniture.push(candidate)
        selectedPlacedId = candidate.id
        commitLayoutChange([candidate.id])
      } else {
        toast(check.reason ? `無法放置：${check.reason}` : '無法放置於此處', true)
        requestDraw()
      }
      return
    }

    // 移動已擺放的家具：僅於放開滑鼠且通過檢查時才局部更新 office.props 與 localStorage
    if (activeDrag.moved && activeDrag.placedId) {
      const item = placedFurniture.find((p) => p.id === activeDrag.placedId)
      if (item && (activeDrag.gx !== activeDrag.origX || activeDrag.gy !== activeDrag.origY || activeDrag.rot !== activeDrag.origRot)) {
        const candidate: PlacedFurniture = { ...item, x: activeDrag.gx, y: activeDrag.gy, rotation: activeDrag.rot }
        const check = validatePlacement(candidate, item.id)
        if (check.ok) {
          item.x = activeDrag.gx
          item.y = activeDrag.gy
          item.rotation = activeDrag.rot
          commitLayoutChange([item.id])
        } else {
          toast(check.reason ? `無法移動：${check.reason}` : '無法移動至此位置', true)
          requestDraw()
        }
      } else {
        requestDraw()
      }
    }
    return
  }

  if (!drag || drag.id !== e.pointerId) return
  const wasClick = !drag.moved
  drag = null
  canvas.classList.remove('drag')
  if (wasClick) {
    if (editMode) {
      if (e.button === 0 && !placingDef && selectedPlacedId) {
        selectedPlacedId = null
        refreshEditUi()
        requestDraw()
      }
      return
    }
    const { wx, wy } = clientToBitmap(e.clientX, e.clientY)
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

canvas.addEventListener('pointercancel', (e) => {
  if (editDrag && editDrag.pointerId === e.pointerId) {
    editDrag = null
    canvas.classList.remove('grabbing')
    requestDraw()
  }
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
  if (editMode) return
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
  if (!weatherPopEl.hidden && e.key === 'Escape') {
    setWeatherPopOpen(false)
    weatherBadgeEl.focus()
    return
  }
  const activeTag = (document.activeElement as HTMLElement | null)?.tagName
  if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return

  if (editMode) {
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault()
      rotateCurrentTarget()
      return
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selectedPlacedId) {
        e.preventDefault()
        deleteSelectedFurniture()
      }
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      if (zoneDrawDrag) {
        zoneDrawDrag = null
        requestDraw()
      } else if (zoneDrawMode) {
        zoneDrawMode = false
        refreshEditUi()
        requestDraw()
      } else if (editDrag) {
        editDrag = null
        canvas.classList.remove('grabbing')
        requestDraw()
      } else if (placingDef) {
        placingDef = null
        refreshEditUi()
        requestDraw()
      } else if (selectedPlacedId) {
        selectedPlacedId = null
        refreshEditUi()
        requestDraw()
      } else {
        setEditMode(false)
      }
      return
    }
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

// --- 即時天氣與真實本地時間同步（Open-Meteo，優先走 Worker 代理） ---------------------------

weatherService.setFetcher({
  fetchForecast: (latitude, longitude, timeoutMs) =>
    callWorker('pixel.weather.fetch', { latitude, longitude }, timeoutMs),
  searchLocations: (query, timeoutMs) =>
    callWorker('pixel.weather.search', { query }, timeoutMs)
})

function setWeatherPopOpen(open: boolean): void {
  weatherPopEl.hidden = !open
  weatherBadgeEl.setAttribute('aria-expanded', String(open))
  if (open) {
    if (needsChip.open) needsChip.close()
    renderWeatherPop()
    weatherQueryInput.focus()
    weatherQueryInput.select()
  }
}

function renderWeatherPop(): void {
  const st = weatherService.getState()
  const loc = st.location
  const coord = `${loc.latitude.toFixed(2)}, ${loc.longitude.toFixed(2)}`
  const modeTag = loc.mode === 'manual' ? (loc.detail ? loc.detail : '手動') : loc.detail === '定位' ? '自動定位' : '預設'
  const precipText = st.precipitationMm !== null && st.precipitationMm > 0 ? ` · 降水 ${st.precipitationMm.toFixed(1)} mm` : ''
  const syncText = st.loading
    ? '更新中…'
    : st.lastUpdated
      ? `更新於 ${new Date(st.lastUpdated).toLocaleTimeString()}${precipText}`
      : '尚未取得天氣資料'

  weatherPopStatusEl.replaceChildren()
  const titleNode = document.createTextNode(`${loc.name}（${modeTag}）`)
  const sub = document.createElement('small')
  sub.textContent = `${coord} · ${syncText}`
  weatherPopStatusEl.append(titleNode, sub)

  weatherRefreshBtn.disabled = st.loading
  if (st.lastError) {
    weatherPopErrEl.textContent = `同步失敗：${st.lastError}`
    weatherPopErrEl.hidden = false
  } else {
    weatherPopErrEl.hidden = true
  }

  weatherAutoBtn.classList.toggle('is-on', loc.mode === 'auto')
  weatherQuickEl.querySelectorAll<HTMLButtonElement>('button[data-city]').forEach((btn) => {
    btn.classList.toggle('is-on', loc.mode === 'manual' && btn.dataset.city === loc.name)
  })
}

function renderWeatherSearchResults(items: WeatherSearchResult[] | null, message?: string): void {
  weatherResultsEl.replaceChildren()
  if (message) {
    const li = document.createElement('li')
    li.className = 'empty'
    li.textContent = message
    weatherResultsEl.append(li)
    weatherResultsEl.hidden = false
    return
  }
  if (!items || items.length === 0) {
    weatherResultsEl.hidden = true
    return
  }
  for (const item of items) {
    const li = document.createElement('li')
    const btn = document.createElement('button')
    btn.type = 'button'
    const detailParts = [item.admin1, item.country].filter((s) => s && s !== item.name)
    const detail = detailParts.join(', ')
    btn.append(document.createTextNode(item.name))
    if (detail) {
      const sm = document.createElement('small')
      sm.textContent = detail
      btn.append(sm)
    }
    btn.addEventListener('click', () => {
      weatherService.setLocation({
        name: item.name,
        latitude: item.latitude,
        longitude: item.longitude,
        detail: detail || undefined
      })
      weatherResultsEl.hidden = true
      weatherQueryInput.value = ''
    })
    li.append(btn)
    weatherResultsEl.append(li)
  }
  weatherResultsEl.hidden = false
}

for (const city of QUICK_WEATHER_LOCATIONS) {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'weather-btn'
  btn.dataset.city = city.name
  btn.textContent = city.name
  btn.addEventListener('click', () => {
    weatherService.setLocation(city)
    weatherResultsEl.hidden = true
  })
  weatherQuickEl.append(btn)
}

weatherBadgeEl.addEventListener('click', (e) => {
  e.stopPropagation()
  setWeatherPopOpen(weatherPopEl.hidden)
})

weatherRefreshBtn.addEventListener('click', () => {
  void weatherService.refresh()
})

weatherAutoBtn.addEventListener('click', () => {
  weatherService.useAutoLocation()
  weatherResultsEl.hidden = true
})

weatherSearchForm.addEventListener('submit', async (e) => {
  e.preventDefault()
  const q = weatherQueryInput.value.trim()
  if (!q) {
    weatherResultsEl.hidden = true
    return
  }
  weatherSearchBtn.disabled = true
  renderWeatherSearchResults(null, '搜尋中…')
  try {
    const items = await weatherService.searchLocations(q)
    if (items.length === 0) renderWeatherSearchResults(null, `找不到「${q}」`)
    else renderWeatherSearchResults(items)
  } catch (err) {
    const msg = err instanceof Error ? err.message : '搜尋失敗'
    renderWeatherSearchResults(null, `搜尋失敗：${msg}`)
  } finally {
    weatherSearchBtn.disabled = false
  }
})

window.addEventListener('pointerdown', (e) => {
  if (weatherPopEl.hidden) return
  const target = e.target as Node
  if (!weatherPopEl.contains(target) && !weatherBadgeEl.contains(target)) {
    setWeatherPopOpen(false)
  }
})

function updateWeatherBadge(): void {
  const st = weatherService.getState()
  const now = new Date()
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const icon =
    st.condition === 'thunderstorm'
      ? '⛈'
      : st.condition === 'rain'
        ? '🌧'
        : st.condition === 'cloudy'
          ? '☁'
          : st.timeOfDay === 'night'
            ? '🌙'
            : st.timeOfDay === 'dusk'
              ? '🌇'
              : '☀'
  const label =
    st.condition === 'thunderstorm'
      ? '雷雨'
      : st.condition === 'rain'
        ? '陰雨'
        : st.condition === 'cloudy'
          ? '多雲'
          : st.timeOfDay === 'night'
            ? '夜晚'
            : st.timeOfDay === 'dusk'
              ? '黃昏'
              : '晴朗'
  const parts = [`${icon} ${label}`]
  if (st.location.mode === 'manual') parts.push(st.location.name)
  parts.push(`${hh}:${mm}`)
  weatherBadgeEl.textContent = st.lastError ? `${parts.join(' · ')} !` : parts.join(' · ')
  weatherBadgeEl.classList.toggle('is-err', Boolean(st.lastError))

  const locDesc = `${st.location.name}（${st.location.mode === 'manual' ? '手動' : '自動'} ${st.location.latitude.toFixed(2)}, ${st.location.longitude.toFixed(2)}）`
  const precipDesc = st.precipitationMm !== null && st.precipitationMm > 0 ? `，降水 ${st.precipitationMm.toFixed(1)} mm` : ''
  if (st.lastError) {
    weatherBadgeEl.title = `${locDesc}\n同步失敗：${st.lastError}（依本地時間顯示晝夜）\n點擊重試或設定地點`
  } else if (st.lastUpdated) {
    weatherBadgeEl.title = `${locDesc}${precipDesc}\nOpen-Meteo 即時天氣（更新於 ${new Date(st.lastUpdated).toLocaleTimeString()}）\n點擊設定地點`
  } else {
    weatherBadgeEl.title = `${locDesc}\n即時天氣同步中（依本地時間切換晝夜）\n點擊設定地點`
  }
  if (!weatherPopEl.hidden) renderWeatherPop()
}

updateWeatherBadge()
weatherService.subscribe(() => {
  updateWeatherBadge()
  kick()
})
setInterval(() => {
  updateWeatherBadge()
  kick()
}, 30_000)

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
const ADOPT_ON_KEY = 'pixel-base.board.adopt'
const ADOPTED_KEY = 'pixel-base.board.adopted'
let adoptOn = (() => {
  try {
    return localStorage.getItem(ADOPT_ON_KEY) !== '0'
  } catch {
    return true
  }
})()
/** 已收錄過的對話 key：刪掉便條後不會被同一個還在跑的對話重新收錄。 */
const adoptedKeys = new Set<string>(
  (() => {
    try {
      return JSON.parse(localStorage.getItem(ADOPTED_KEY) ?? '[]') as string[]
    } catch {
      return []
    }
  })()
)

const adoptBtn = el<HTMLButtonElement>('boardAdoptToggle')
const refreshAdoptBtn = (): void => {
  adoptBtn.textContent = adoptOn ? '自動收錄：開' : '自動收錄：關'
  adoptBtn.classList.toggle('is-on', adoptOn)
}
adoptBtn.addEventListener('click', () => {
  adoptOn = !adoptOn
  try {
    localStorage.setItem(ADOPT_ON_KEY, adoptOn ? '1' : '0')
  } catch {
    // ignore
  }
  refreshAdoptBtn()
})
refreshAdoptBtn()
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
  void weatherService.refresh()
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
  advanceDag()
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

/**
 * 步驟 A：卡片進 ready 時只決定 worktree 計畫，不再預建（啟動時才由 launchAgent 一次建好，取消/改錯不留殘骸）。
 * 指定既有 Worktree 者照用；否則依 DAG 形狀沿用前置的 worktree，或以前置分支為 base 新建。
 */
function prepareCardWorktree(card: BoardCard): void {
  if (card.workspaceMode === 'existing' && !card.workspaceId && card.workspaceName && feed?.workspaces) {
    const hit = feed.workspaces.find((w) => w.name.toLowerCase() === card.workspaceName!.toLowerCase())
    if (hit) {
      card.workspaceId = hit.id
      card.workspaceName = hit.name
      card.branch = hit.branch ?? card.branch ?? null
    }
  }
  if (!card.workspaceId && !card.workspaceName) {
    const plan = planWorktree(card, boardState.cards)
    if (plan.kind === 'inherit') {
      card.workspaceMode = 'existing'
      card.workspaceId = plan.from.workspaceId ?? null
      card.workspaceName = plan.from.workspaceName ?? null
      card.branch = plan.from.branch ?? null
      card.project = card.project ?? plan.from.project ?? null
    } else {
      card.baseBranch = plan.baseBranch
      card.mergeBranches = plan.mergeBranches
    }
  }
  card.pickupState = 'pending_pickup'
  card.pickupError = undefined
  saveBoard()
  if (!boardUi.isOpen || card.autoStart) setTimeout(() => triggerPendingPickups(), 300)
}

/** DAG 自動接續：前置全 done 的 autoStart 卡片進開始區，5 秒緩衝（可拖回待命取消）後自動啟動。 */
function advanceDag(): void {
  if (demoOn) return
  for (const card of runnable(boardState.cards)) {
    card.column = 'ready'
    card.pickupState = 'idle'
    card.updatedAt = Date.now()
    toast(`前置完成，5 秒後自動啟動 ${card.id}：${card.title}（拖回待命可取消）`)
    setTimeout(() => {
      if (card.column === 'ready' && card.pickupState === 'idle') prepareCardWorktree(card)
    }, 5000)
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

/** 卡片離開 ready 進入 working（尚未真正啟動 Agent）。 */
function startWorking(card: BoardCard): void {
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
  toast(`${agentLabel(card.agent)} 已領取任務，啟動中：${card.title}`)
}

/** 步驟 B：關閉白板延遲 300ms 後，觸發對應小人走到白板 (15.75, 0.75) 領取任務並回座啟動 Agent。 */
function triggerPendingPickups(): void {
  const readyCards = boardState.cards.filter(
    (c) =>
      c.column === 'ready' &&
      c.pickupState === 'pending_pickup' &&
      getBlockingDeps(c, boardState.cards).length === 0 &&
      (!boardUi.isOpen || c.autoStart)
  )
  if (readyCards.length === 0) return

  readyCards.forEach((card, idx) => {
    setTimeout(() => {
      if (card.column !== 'ready' || card.pickupState !== 'pending_pickup') return
      const charId = pickCharForCard(card)
      card.assignedCharId = charId
      if (boardUi.isOpen) {
        // 白板開著：不走動畫，直接開工並啟動
        startWorking(card)
        void launchCardAgent(card, charId)
        return
      }
      card.pickupState = 'walking_pickup'
      saveBoard()

      const ok = sim.sendToWhiteboard(
        charId,
        {
          kind: 'pickup',
          cardId: card.id,
          onAtBoard: () => {
            if (card.column !== 'ready') return
            startWorking(card)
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
        baseBranch: card.baseBranch ?? '',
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
    // shortcut: autoAccept 只看 Orca 回報 done，未檢查測試結果；需要測試把關時改讀 RunTracker 的 test
    const accepted = card.autoAccept === true && status === 'done'
    card.column = accepted ? 'done' : 'review'
    card.reviewStatus = status
    card.updatedAt = Date.now()
    saveBoard()
    if (accepted) {
      toast(`任務 ${card.id} 已自動驗收完成`)
      return
    }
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

/** 板外開啟、進行中的對話自動變成「進行中」便條；之後沿用既有的 working 同步流程進審核。 */
function adoptLiveSessions(views: ReturnType<AgentFeed['views']>): boolean {
  if (!adoptOn || !boardHydrated) return false
  // 看板自己正在啟動的 agent 還沒有 handle，此時收錄會重複
  if (launchingCards.size > 0 || boardState.cards.some((c) => c.column === 'working' && !c.launchedAt && !c.workspaceCreated)) return false
  let added = false
  for (const v of views) {
    if (v.raw === 'done' || adoptedKeys.has(v.key)) continue
    const known = boardState.cards.some(
      (c) =>
        c.sessionId === v.key ||
        (v.terminalId && c.terminalId === v.terminalId) ||
        (v.taskId && c.taskId === v.taskId) ||
        (c.launchedAt && c.workspaceId && v.workspaceId === c.workspaceId && v.since >= c.launchedAt - 1500)
    )
    if (known) continue
    adoptedKeys.add(v.key)
    const title = (v.title || v.task || v.name || v.key).trim().slice(0, 120)
    const now = Date.now()
    boardState.cards.push({
      id: makeCardId(boardState.cards),
      title,
      prompt: v.task || title,
      agent: v.kind === 'agent' ? '' : normalizeAgent(v.kind),
      model: '',
      effort: '',
      parallel: true,
      dependsOn: [],
      targetFiles: [],
      column: 'working',
      pickupState: 'idle',
      reviewStatus: null,
      workspaceMode: 'existing',
      workspaceId: v.workspaceId,
      workspaceName: v.workspaceName || null,
      terminalId: v.terminalId,
      sessionId: v.key,
      assignedCharId: sim.chars.has(v.key) ? v.key : null,
      startedAt: v.since,
      launchedAt: v.since,
      createdAt: now,
      updatedAt: now
    })
    added = true
  }
  if (added) {
    try {
      localStorage.setItem(ADOPTED_KEY, JSON.stringify([...adoptedKeys].slice(-500)))
    } catch {
      // ignore
    }
  }
  return added
}

/** 將 live Agent 狀態同步至白板上的 working 卡片（步驟 C 監聽與超時判斷）。 */
function syncBoardWithLive(now: number): void {
  if (demoOn || !feed) return
  const views = feed.views(now)
  let mutated = adoptLiveSessions(views)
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

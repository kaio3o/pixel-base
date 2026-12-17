// 建置等距視角辦公室場景。
//
// 圖層（皆為 bitmap 座標 = 辦公室像素座標減去邊界原點）：
//   base   - 地板、外牆、牆面裝飾、地板陰影，只繪製一次。
//   props  - 每件家具與隔間牆的快取精靈圖與佔地矩形，供角色每幀深度排序穿插。
//   solids - 不可通行的佔地矩形清單（排除 walkable 家具，提供給尋路網格）。

import type { BoxAnim, BoxPart, FurnitureDef } from './catalog'
import {
  TILE_W,
  TILE_H,
  project,
  shade,
  fillFloorRect,
  fillWallX,
  fillWallY,
  drawBox,
  palette,
  dot,
  rng
} from './gfx'
import type { BoxColors } from './gfx'
import { CURATED_ZONE_THEMES, DEFAULT_ZONES, ZONE_THEME_MAP } from './layout'
import type { FloorMaterial, OfficeLayout, OfficeZone, PlacedFurniture } from './layout'
import {
  BUILTIN_CATALOG,
  DOORS,
  PARTITION_H,
  WALL_H,
  resolveDefaultLayout,
  resolveFurniture,
  rotateBoxBy,
  rotatedFootprint
} from './rooms'
import type { FurnitureCatalog, Rotation } from './rooms'

export interface Footprint {
  gx: number
  gy: number
  w: number
  d: number
}

export interface DynamicBoxPart {
  gx: number
  gy: number
  gz: number
  w: number
  d: number
  h: number
  color: string
  emissive?: boolean
  anim?: BoxAnim
}

export interface Prop {
  key: number
  rect: Footprint
  sprite: HTMLCanvasElement
  /** 精靈圖在辦公室 bitmap 中的左上角位置。 */
  sx: number
  sy: number
  /** 需隨時間/天氣動態重繪的發光或動畫方塊。 */
  dynamicParts?: DynamicBoxPart[]
}

export interface SceneLight {
  gx: number
  gy: number
  gz: number
  color: string
  /** 光暈半徑（辦公室 bitmap 像素）。 */
  radius: number
  /** 夜晚光暈強度（0..1）。 */
  intensity: number
  /** 閃爍樣式。 */
  kind?: 'steady' | 'blink' | 'pulse'
  seed?: number
  /** 螢幕類光源的發光面尺寸（以格子投影中心補亮像素核心）。 */
  core?: { w: number; h: number }
}

export interface Office {
  width: number
  height: number
  gridW: number
  gridH: number
  emptyShell: boolean
  zones: OfficeZone[]
  /** bitmap 左上角對應的辦公室像素座標。 */
  minX: number
  minY: number
  base: HTMLCanvasElement
  props: Prop[]
  solids: Footprint[]
  /** 夜晚與黃昏時於環境濾鏡後疊加的室內發光點（螢幕、機櫃燈、立燈等）。 */
  lights: SceneLight[]
}

interface Drawable {
  key: number
  rect: Footprint
  /** 物件最高點（像素），用來決定快取精靈圖高度。 */
  h: number
  /** 是否阻擋角色行走。 */
  solid: boolean
  draw: (ctx: CanvasRenderingContext2D) => void
}

class Collector {
  drawables: Drawable[] = []
  shadows: Footprint[] = []
  lights: SceneLight[] = []

  add(rect: Footprint, h: number, draw: (ctx: CanvasRenderingContext2D) => void, gz = 0, solid = true): void {
    this.drawables.push({ key: rect.gx + rect.w + rect.gy + rect.d + gz * 0.01, rect, h, solid, draw })
  }
}

// --- 家具渲染（由 FurnitureDef.boxes[] + rotateBox 驅動） ------------------------------------

const paletteCache = new Map<string, BoxColors>()
function cachedPalette(color: string): BoxColors {
  let cols = paletteCache.get(color)
  if (!cols) {
    cols = palette(color)
    paletteCache.set(color, cols)
  }
  return cols
}

const ISO_EPS = 1e-6

/** 等距畫家演算法排序：當家具旋轉後確保遠處方塊先於近處方塊繪製。 */
function sortBoxesIso(boxes: readonly BoxPart[]): BoxPart[] {
  const n = boxes.length
  if (n <= 1) return [...boxes]
  const indeg = new Int32Array(n)
  const adj: number[][] = Array.from({ length: n }, () => [])
  for (let i = 0; i < n; i++) {
    const a = boxes[i]
    for (let j = i + 1; j < n; j++) {
      const b = boxes[j]
      const aFront = a.x >= b.x + b.w - ISO_EPS || a.y >= b.y + b.d - ISO_EPS || a.z >= b.z + b.h - ISO_EPS
      const bFront = b.x >= a.x + a.w - ISO_EPS || b.y >= a.y + a.d - ISO_EPS || b.z >= a.z + a.h - ISO_EPS
      if (bFront && !aFront) {
        adj[i].push(j)
        indeg[j]++
      } else if (aFront && !bFront) {
        adj[j].push(i)
        indeg[i]++
      }
    }
  }
  const keyOf = (i: number): number => boxes[i].x + boxes[i].w + boxes[i].y + boxes[i].d
  const cmp = (i: number, j: number): number => keyOf(i) - keyOf(j) || boxes[i].z - boxes[j].z || i - j
  const ready: number[] = []
  for (let i = 0; i < n; i++) if (indeg[i] === 0) ready.push(i)
  ready.sort(cmp)

  const out: BoxPart[] = []
  const emitted = new Uint8Array(n)
  while (ready.length > 0) {
    const cur = ready.shift() as number
    emitted[cur] = 1
    out.push(boxes[cur])
    for (const next of adj[cur]) {
      indeg[next]--
      if (indeg[next] === 0) {
        ready.push(next)
        ready.sort(cmp)
      }
    }
  }
  // 若存在重疊造成的環，依深度鍵補齊剩餘方塊
  if (out.length < n) {
    const rest: number[] = []
    for (let i = 0; i < n; i++) if (!emitted[i]) rest.push(i)
    rest.sort(cmp)
    for (const i of rest) out.push(boxes[i])
  }
  return out
}

interface ShadowSpec {
  dx: number
  dy: number
  w: number
  d: number
}

/** 內建家具的微調陰影偏移（維持與既有預設畫面一致）。 */
const BUILTIN_SHADOWS: Record<string, ShadowSpec> = {
  desk: { dx: -0.05, dy: -0.05, w: 2.15, d: 1.15 },
  'desk-console': { dx: -0.05, dy: -0.05, w: 2.15, d: 1.15 },
  plant: { dx: 0.12, dy: 0.12, w: 0.7, d: 0.7 },
  bookshelf: { dx: 0, dy: 0, w: 0.9, d: 2.2 },
  rack: { dx: 0, dy: 0, w: 1, d: 1.1 },
  'sofa-wide': { dx: 0, dy: 0, w: 3.2, d: 1.2 },
  'sofa-single': { dx: 0, dy: 0, w: 1.5, d: 1.2 },
  'pool-table': { dx: 0, dy: 0, w: 3.3, d: 1.9 },
  'meeting-table': { dx: 0, dy: 0, w: 5.1, d: 2.3 },
  'table-square': { dx: 0, dy: 0, w: 1.7, d: 1.7 },
  counter: { dx: 0, dy: 0, w: 1.4, d: 1 },
  fridge: { dx: 0, dy: 0, w: 1, d: 1 }
}

/** 內建家具的精靈圖高度覆寫（維持既有快取尺寸與原點）。 */
const BUILTIN_HEIGHTS: Record<string, number> = {
  desk: 18,
  'desk-console': 18,
  plant: 19,
  'pool-table': 8,
  'meeting-table': 13,
  counter: 20
}

type DetailDrawer = (ctx: CanvasRenderingContext2D, gx: number, gy: number, def: FurnitureDef) => void
interface DetailEntry {
  /** 指定於第幾個 box 繪製後插入細節；未指定時於所有 boxes 繪製完後疊加。 */
  after?: number
  draw: DetailDrawer
}

/** 內建家具的表面 2D 細節（螢幕畫面、書本、LED、球檯呢絨等），於未旋轉時疊加。 */
const BUILTIN_DETAILS: Record<string, DetailEntry> = {
  desk: { draw: drawDeskScreen },
  'desk-console': { draw: drawDeskScreen },
  bookshelf: {
    draw(ctx, gx, gy, def) {
      const X = gx + def.w
      const rand = rng(Math.floor(gy * 10) + 7)
      const colors = ['#d9534f', '#f0ad4e', '#5cb85c', '#5bc0de', '#9b6bd3', '#e8e2d6', '#3d6fb4']
      for (let s = 0; s < 3; s++) {
        const z0 = 2.5 + s * 9.5
        fillWallX(ctx, X, gy + 0.1, gy + def.d - 0.1, z0, z0 + 8.5, '#45301f')
        let p = gy + 0.14
        while (p < gy + def.d - 0.3) {
          const bw = 0.09 + rand() * 0.1
          const bh = 5 + rand() * 3
          fillWallX(ctx, X, p, p + bw, z0 + 0.4, z0 + 0.4 + bh, colors[Math.floor(rand() * colors.length)])
          p += bw + 0.02
        }
      }
    }
  },
  rack: {
    draw(ctx, gx, gy) {
      const X = gx + 0.9
      const rand = rng(Math.floor(gy * 17) + 3)
      const leds = ['#6df08a', '#6df08a', '#ffc857', '#ff6b6b']
      for (let i = 0; i < 6; i++) {
        const z0 = 3 + i * 5.3
        fillWallX(ctx, X, gy + 0.1, gy + 1.0, z0, z0 + 4.2, '#171a22')
        fillWallX(ctx, X, gy + 0.45, gy + 0.95, z0 + 1.6, z0 + 2.4, '#3d4557')
        for (let k = 0; k < 3; k++) dot(ctx, project(X, gy + 0.18 + k * 0.1, z0 + 2.6), leds[Math.floor(rand() * leds.length)])
      }
    }
  },
  'pool-table': {
    draw(ctx, gx, gy, def) {
      fillFloorRect(ctx, gx + 0.22, gy + 0.22, def.w - 0.44, def.d - 0.44, '#2f9a62', 7.5)
      const balls = ['#ffffff', '#ffd23f', '#e63946', '#1d6fe0', '#222222']
      for (let i = 0; i < 5; i++) dot(ctx, project(gx + 2 + (i % 3) * 0.16, gy + 0.7 + Math.floor(i / 3) * 0.3, 7.5), balls[i], 2)
    }
  },
  'meeting-table': {
    draw(ctx, gx, gy) {
      for (const x of [0.8, 2.3, 3.8]) {
        fillWallY(ctx, gy + 0.56, gx + x + 0.06, gx + x + 0.64, 8.9, 11.2, '#4fb8e0')
      }
    }
  },
  counter: {
    after: 2,
    draw(ctx, gx, gy) {
      fillWallY(ctx, gy + 0.75, gx + 0.3, gx + 0.8, 14.5, 17.5, '#ff7a59')
    }
  },
  fridge: {
    draw(ctx, gx, gy) {
      fillWallY(ctx, gy + 0.9, gx + 0.05, gx + 0.85, 21, 22, '#8d94a6')
      fillWallY(ctx, gy + 0.9, gx + 0.7, gx + 0.78, 24, 31, '#8d94a6')
      fillWallY(ctx, gy + 0.9, gx + 0.7, gx + 0.78, 9, 18, '#8d94a6')
    }
  }
}

function drawDeskScreen(ctx: CanvasRenderingContext2D, gx: number, gy: number): void {
  const sy = gy + 0.35 + 0.14
  fillWallY(ctx, sy, gx + 0.21, gx + 1.09, 10.9, 16.2, '#3fb2dc')
  fillWallY(ctx, sy, gx + 0.21, gx + 1.09, 14.2, 16.2, '#62cbed')
  fillWallY(ctx, sy, gx + 0.3, gx + 0.8, 13.4, 14.0, '#c8f1fd')
  fillWallY(ctx, sy, gx + 0.3, gx + 0.6, 12.2, 12.8, '#c8f1fd')
  fillWallY(ctx, sy, gx + 0.3, gx + 0.9, 11.2, 11.8, '#c8f1fd')
}

function shadowFor(placed: PlacedFurniture, def: FurnitureDef, rot: Rotation, size: { w: number; d: number }): Footprint {
  if (!def.isCustom) {
    if (def.id.startsWith('chair-')) {
      return { gx: placed.x + 0.05, gy: placed.y + 0.05, w: 0.8, d: 0.8 }
    }
    const spec = BUILTIN_SHADOWS[def.id]
    if (spec) {
      if (rot === 0) return { gx: placed.x + spec.dx, gy: placed.y + spec.dy, w: spec.w, d: spec.d }
      const rotated = rotateBoxBy({ x: spec.dx, y: spec.dy, z: 0, w: spec.w, d: spec.d, h: 0, color: '' }, def.w, def.d, rot)
      return { gx: placed.x + rotated.x, gy: placed.y + rotated.y, w: rotated.w, d: rotated.d }
    }
  }
  return { gx: placed.x, gy: placed.y, w: size.w, d: size.d }
}

function heightFor(def: FurnitureDef): number {
  if (!def.isCustom) {
    if (def.id.startsWith('chair-')) return 15.2
    const override = BUILTIN_HEIGHTS[def.id]
    if (override !== undefined) return override
  }
  let maxH = 0
  for (const b of def.boxes) {
    const top = b.z + b.h
    if (top > maxH) maxH = top
  }
  return maxH
}

function collectFurnitureLights(c: Collector, placed: PlacedFurniture, def: FurnitureDef, rotatedBoxes: readonly BoxPart[]): void {
  const gx = placed.x
  const gy = placed.y
  const rot = placed.rotation
  const placePoint = (lx: number, ly: number): { x: number; y: number } => {
    if (rot === 0) return { x: gx + lx, y: gy + ly }
    const rb = rotateBoxBy({ x: lx, y: ly, z: 0, w: 0, d: 0, h: 0, color: '' }, def.w, def.d, rot)
    return { x: gx + rb.x, y: gy + rb.y }
  }

  let hasBoxEmissive = false
  for (const b of rotatedBoxes) {
    if (!b.emissive) continue
    hasBoxEmissive = true
    const isLamp = b.w >= 0.3 && b.d >= 0.3
    c.lights.push({
      gx: gx + b.x + b.w / 2,
      gy: gy + b.y + b.d / 2,
      gz: b.z + b.h / 2,
      color: b.color,
      radius: isLamp ? 40 : 22,
      intensity: isLamp ? 0.52 : 0.38,
      kind: b.anim === 'blink' || b.anim === 'pulse' ? b.anim : 'steady',
      seed: Math.round((gx + gy) * 13 + b.z)
    })
  }
  if (hasBoxEmissive || def.isCustom) return

  if (def.id === 'desk' || def.id === 'desk-console') {
    const p = placePoint(0.65, 0.52)
    c.lights.push({
      gx: p.x,
      gy: p.y,
      gz: 13.5,
      color: '#5ad8ff',
      radius: 30,
      intensity: 0.42,
      core: { w: 12, h: 6 }
    })
  } else if (def.id === 'meeting-table') {
    for (const lx of [1.15, 2.65, 4.15]) {
      const p = placePoint(lx, 0.58)
      c.lights.push({
        gx: p.x,
        gy: p.y,
        gz: 10.2,
        color: '#5ad8ff',
        radius: 20,
        intensity: 0.3,
        core: { w: 8, h: 3 }
      })
    }
  } else if (def.id === 'rack') {
    const p = placePoint(0.92, 0.38)
    c.lights.push({
      gx: p.x,
      gy: p.y,
      gz: 19,
      color: '#6df08a',
      radius: 20,
      intensity: 0.32,
      kind: 'blink',
      seed: Math.round(gy * 17 + gx * 7),
      core: { w: 2, h: 12 }
    })
  } else if (def.id === 'counter') {
    const p = placePoint(0.55, 0.72)
    c.lights.push({
      gx: p.x,
      gy: p.y,
      gz: 16,
      color: '#ffb870',
      radius: 28,
      intensity: 0.38,
      core: { w: 7, h: 3 }
    })
  }
}

function addFurniture(c: Collector, placed: PlacedFurniture, def: FurnitureDef): void {
  const rot = placed.rotation
  const size = rotatedFootprint(def.w, def.d, rot)
  const solid = !def.walkable
  if (solid) c.shadows.push(shadowFor(placed, def, rot, size))

  const rotatedBoxes = rot === 0 ? def.boxes : sortBoxesIso(def.boxes.map((b) => rotateBoxBy(b, def.w, def.d, rot)))
  collectFurnitureLights(c, placed, def, rotatedBoxes)
  const detail = !def.isCustom && rot === 0 ? BUILTIN_DETAILS[def.id] : undefined
  const gx = placed.x
  const gy = placed.y

  c.add(
    { gx, gy, w: size.w, d: size.d },
    heightFor(def),
    (ctx) => {
      for (let i = 0; i < rotatedBoxes.length; i++) {
        const b = rotatedBoxes[i]
        drawBox(ctx, gx + b.x, gy + b.y, b.z, b.w, b.d, b.h, cachedPalette(b.color))
        if (detail?.after === i) detail.draw(ctx, gx, gy, def)
      }
      if (detail && detail.after === undefined) detail.draw(ctx, gx, gy, def)
    },
    0,
    solid
  )
}

// --- 外牆與隔間 ------------------------------------------------------------------------------

const WALL_COLOR = '#d6dae5'

function drawOuterWalls(
  ctx: CanvasRenderingContext2D,
  gridW: number,
  gridH: number,
  zones: readonly OfficeZone[],
  emptyShell: boolean
): void {
  const wall = palette(WALL_COLOR)
  drawBox(ctx, -0.5, 0, 0, 0.5, gridH, WALL_H, wall) // 左外牆（gx = 0 平面）
  drawBox(ctx, -0.5, -0.5, 0, 0.5, 0.5, WALL_H, wall) // 轉角柱
  drawBox(ctx, 0, -0.5, 0, gridW, 0.5, WALL_H, wall) // 右外牆（gy = 0 平面）

  fillWallY(ctx, 0, 0, gridW, 0, 4, '#5a6274')
  fillWallX(ctx, 0, 0, gridH, 0, 4, '#474f60')
  if (!emptyShell) {
    for (const z of zones) {
      const theme = ZONE_THEME_MAP.get(z.themeId) ?? CURATED_ZONE_THEMES[0]
      if (z.y <= 0 && z.x < gridW) {
        const x0 = Math.max(0, z.x)
        const x1 = Math.min(gridW, z.x + z.w)
        if (x1 > x0) fillWallY(ctx, 0, x0, x1, 0, 4, shade(theme.accent, 0.55))
      }
      if (z.x <= 0 && z.y < gridH) {
        const y0 = Math.max(0, z.y)
        const y1 = Math.min(gridH, z.y + z.d)
        if (y1 > y0) fillWallX(ctx, 0, y0, y1, 0, 4, shade(theme.accent, 0.4))
      }
    }
  }
  fillWallY(ctx, 0, 0, gridW, 4, 5, '#a9b0c0')
  fillWallX(ctx, 0, 0, gridH, 4, 5, '#7e869a')
}

function posterY(ctx: CanvasRenderingContext2D, a: number, b: number, color: string): void {
  fillWallY(ctx, 0, a, b, 15, 31, '#f4f6fa')
  fillWallY(ctx, 0, a + 0.1, b - 0.1, 16.5, 29.5, color)
  fillWallY(ctx, 0, a + 0.25, b - 0.25, 22, 25, shade(color, 1.35))
  fillWallY(ctx, 0, a + 0.25, b - 0.45, 18, 19.2, '#fdfdfd')
}

function posterX(ctx: CanvasRenderingContext2D, a: number, b: number, color: string): void {
  fillWallX(ctx, 0, a, b, 15, 31, '#e8ecf4')
  fillWallX(ctx, 0, a + 0.1, b - 0.1, 16.5, 29.5, color)
  fillWallX(ctx, 0, a + 0.25, b - 0.25, 22, 25, shade(color, 1.35))
}

export const WHITEBOARD_RECT = { a: 13.4, b: 17.8, z0: 13, z1: 32 } as const

function whiteboard(ctx: CanvasRenderingContext2D, a: number, b: number): void {
  fillWallY(ctx, 0, a, b, 13, 32, '#9aa3b5')
  fillWallY(ctx, 0, a + 0.1, b - 0.1, 14.5, 30.5, '#f6f8fc')
  // 淡色欄位分隔線，動態彩色便條改由 World.compose() 即時繪製
  for (const frac of [0.25, 0.5, 0.75]) {
    const x = a + 0.14 + (b - a - 0.28) * frac
    fillWallY(ctx, 0, x, x + 0.04, 15.2, 29.8, '#dce2ee')
  }
}

function drawWallDecor(ctx: CanvasRenderingContext2D): void {
  // 窗戶統一由 World.drawWindows() 繪製外框與動態窗景，避免兩層窗戶重疊
  posterY(ctx, 4.8, 6.0, '#e86d5a')
  whiteboard(ctx, 13.4, 17.8)
  posterX(ctx, 6.6, 7.6, '#6fb9e6')
  fillWallX(ctx, 0, 8.4, 13.8, 31, 38, '#2a2f3b') // 機櫃上方線槽
  for (let i = 0; i < 5; i++) fillWallX(ctx, 0, 8.7 + i * 1.05, 9.3 + i * 1.05, 32.5, 36.5, '#3d4557')
}

function partitionSegments(from: number, to: number, doors: Array<[number, number]>): Array<[number, number]> {
  const marks = new Set<number>()
  for (let p = Math.ceil(from); p <= Math.floor(to); p++) marks.add(p)
  marks.add(from)
  marks.add(to)
  for (const [a, b] of doors) {
    marks.add(a)
    marks.add(b)
  }
  const pts = [...marks].filter((p) => p >= from && p <= to).sort((a, b) => a - b)
  const out: Array<[number, number]> = []
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    const mid = (a + b) / 2
    if (doors.some(([s, e]) => mid > s && mid < e)) continue
    out.push([a, b])
  }
  return out
}

function addPartition(c: Collector, axis: 'x' | 'y', fixed: number, from: number, to: number, doors: Array<[number, number]>): void {
  const body = palette('#b9c0cf')
  const post = palette('#8a93a8')
  const T = 0.2
  for (const [a, b] of partitionSegments(from, to, doors)) {
    if (axis === 'y') {
      c.add({ gx: a, gy: fixed - T / 2, w: b - a, d: T }, PARTITION_H, (ctx) => drawBox(ctx, a, fixed - T / 2, 0, b - a, T, PARTITION_H, body))
    } else {
      c.add({ gx: fixed - T / 2, gy: a, w: T, d: b - a }, PARTITION_H, (ctx) => drawBox(ctx, fixed - T / 2, a, 0, T, b - a, PARTITION_H, body))
    }
  }
  for (const [a, b] of doors) {
    for (const p of [a, b]) {
      const rect = axis === 'y' ? { gx: p - 0.12, gy: fixed - 0.12, w: 0.24, d: 0.24 } : { gx: fixed - 0.12, gy: p - 0.12, w: 0.24, d: 0.24 }
      c.add(rect, 22, (ctx) => drawBox(ctx, rect.gx, rect.gy, 0, 0.24, 0.24, 22, post))
    }
  }
}

// --- 場景組裝 --------------------------------------------------------------------------------

export const CHAIR_OFFSET = { gx: 1.0, gy: -0.9 }

function buildProps(c: Collector, layout: OfficeLayout, catalog: FurnitureCatalog, emptyShell: boolean): void {
  for (const placed of layout.furniture) {
    const def = resolveFurniture(catalog, placed.furnitureId)
    if (!def || def.mount) continue
    addFurniture(c, placed, def)
  }

  if (!emptyShell) {
    addPartition(c, 'y', 8, 0, layout.w, DOORS.gy8)
    addPartition(c, 'x', 11, 0, 8, DOORS.gx11)
    addPartition(c, 'x', 6, 8, layout.d, DOORS.gx6)
    addPartition(c, 'x', 16, 8, layout.d, DOORS.gx16)
  }
}

/** 依 6 種固定像素材質繪製單一 Zone 的地板紋理（皆採硬邊 fillFloorRect）。 */
function drawZoneMaterial(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  floorA: string,
  floorB: string,
  material: FloorMaterial
): void {
  if (material === 'solid') {
    fillFloorRect(ctx, x0, y0, x1 - x0, y1 - y0, floorA)
    return
  }
  if (material === 'carpet') {
    fillFloorRect(ctx, x0, y0, x1 - x0, y1 - y0, floorA)
    if (x1 - x0 > 0.6 && y1 - y0 > 0.6) {
      fillFloorRect(ctx, x0 + 0.2, y0 + 0.2, x1 - x0 - 0.4, y1 - y0 - 0.4, floorB)
      if (x1 - x0 > 1.2 && y1 - y0 > 1.2) {
        fillFloorRect(ctx, x0 + 0.4, y0 + 0.4, x1 - x0 - 0.8, y1 - y0 - 0.8, floorA)
      }
    }
    return
  }

  for (let gy = y0; gy < y1; gy += 1) {
    const th = Math.min(1, y1 - gy)
    for (let gx = x0; gx < x1; gx += 1) {
      const tw = Math.min(1, x1 - gx)
      if (material === 'checker') {
        fillFloorRect(ctx, gx, gy, tw, th, (Math.floor(gx) + Math.floor(gy)) % 2 === 0 ? floorA : floorB)
      } else if (material === 'wood') {
        const half = Math.min(0.5, th)
        const odd = (Math.floor(gx) + Math.floor(gy)) % 2 === 0
        fillFloorRect(ctx, gx, gy, tw, half, odd ? floorA : floorB)
        if (th > 0.5) fillFloorRect(ctx, gx, gy + 0.5, tw, th - 0.5, odd ? floorB : floorA)
        fillFloorRect(ctx, gx, gy, tw, 0.05, shade(floorB, 0.85))
      } else if (material === 'tile') {
        fillFloorRect(ctx, gx, gy, tw, th, floorB)
        if (tw > 0.1 && th > 0.1) fillFloorRect(ctx, gx + 0.04, gy + 0.04, tw - 0.08, th - 0.08, floorA)
      } else if (material === 'grid') {
        fillFloorRect(ctx, gx, gy, tw, th, floorB)
        fillFloorRect(ctx, gx, gy, tw, Math.min(0.08, th), floorA)
        fillFloorRect(ctx, gx, gy, Math.min(0.08, tw), th, floorA)
      }
    }
  }
}

function drawFloor(
  ctx: CanvasRenderingContext2D,
  gridW: number,
  gridH: number,
  zones: readonly OfficeZone[],
  emptyShell: boolean
): void {
  // 基底中性地板（任何未被 zone 覆蓋到的擴展區域皆為乾淨棋盤）
  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      fillFloorRect(ctx, gx, gy, 1, 1, (gx + gy) % 2 === 0 ? '#52586a' : '#4a5061')
    }
  }

  // 依陣列順序後畫蓋先畫
  for (const z of zones) {
    const x0 = Math.max(0, z.x)
    const y0 = Math.max(0, z.y)
    const x1 = Math.min(gridW, z.x + z.w)
    const y1 = Math.min(gridH, z.y + z.d)
    if (x1 <= x0 || y1 <= y0) continue
    const theme = ZONE_THEME_MAP.get(z.themeId) ?? CURATED_ZONE_THEMES[0]
    drawZoneMaterial(ctx, x0, y0, x1, y1, theme.floorA, theme.floorB, z.material)
  }

  if (!emptyShell) {
    fillFloorRect(ctx, 7.0, 9.9, 4.2, 2.8, '#8a6fb8')
    fillFloorRect(ctx, 7.25, 10.15, 3.7, 2.3, '#a38ad2')
    fillFloorRect(ctx, 7.5, 10.4, 3.2, 1.8, '#8a6fb8')
    fillFloorRect(ctx, 12.4, 1.5, 6.6, 4.8, '#3d747c')
    fillFloorRect(ctx, 12.6, 1.7, 6.2, 4.4, '#44818a')
    fillFloorRect(ctx, 2.0, 8.2, 0.35, 5.8, '#2b303d')
    fillFloorRect(ctx, 3.85, 0.2, 0.7, 7.6, '#c9a171') // 開發區走道長地毯
    for (const [a, b] of DOORS.gy8) fillFloorRect(ctx, a + 0.1, 7.55, b - a - 0.2, 0.9, 'rgba(255,255,255,0.18)')
  }
}

function drawShadows(ctx: CanvasRenderingContext2D, shadows: Footprint[]): void {
  for (const s of shadows) fillFloorRect(ctx, s.gx + 0.12, s.gy + 0.12, s.w, s.d, 'rgba(10,12,24,0.22)')
}

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas is not available')
  ctx.imageSmoothingEnabled = false
  return { canvas, ctx }
}

/** 依 OfficeLayout 與家具型錄建置辦公室底圖、props 精靈快取與 solids 清單。 */
export function buildOffice(layout?: OfficeLayout, catalog: FurnitureCatalog = BUILTIN_CATALOG): Office {
  const activeLayout = layout ?? resolveDefaultLayout(catalog)
  const gridW = activeLayout.w
  const gridH = activeLayout.d
  const emptyShell = Boolean(activeLayout.emptyShell)
  const zones: OfficeZone[] = activeLayout.zones ? activeLayout.zones : emptyShell ? [] : DEFAULT_ZONES
  const margin = 24
  const minX = Math.floor(project(0, gridH).x) - margin - TILE_W / 2
  const maxX = Math.ceil(project(gridW, 0).x) + margin + TILE_W / 2
  const minY = Math.floor(project(0, -0.5, WALL_H).y) - margin
  const maxY = Math.ceil(project(gridW, gridH).y) + margin + TILE_H
  const width = maxX - minX
  const height = maxY - minY

  const c = new Collector()
  buildProps(c, activeLayout, catalog, emptyShell)

  // 底圖層：地板、外牆、牆面裝飾與地板陰影（房間名牌由 World 稍後疊加）。
  const { canvas: base, ctx } = makeCanvas(width, height)
  ctx.translate(-minX, -minY)
  drawFloor(ctx, gridW, gridH, zones, emptyShell)
  drawOuterWalls(ctx, gridW, gridH, zones, emptyShell)
  if (!emptyShell) drawWallDecor(ctx)
  drawShadows(ctx, c.shadows)

  // 家具與隔間：每個物件各自快取成一張精靈圖。
  c.drawables.sort((a, b) => a.key - b.key)
  const props: Prop[] = c.drawables.map((d) => {
    const pad = 0.35
    const r = d.rect
    const x0 = Math.floor(project(r.gx - pad, r.gy + r.d + pad).x) - 4
    const x1 = Math.ceil(project(r.gx + r.w + pad, r.gy - pad).x) + 4
    const y0 = Math.floor(project(r.gx - pad, r.gy - pad, d.h + 2).y) - 4
    const y1 = Math.ceil(project(r.gx + r.w + pad, r.gy + r.d + pad, 0).y) + 4
    const { canvas, ctx: pctx } = makeCanvas(x1 - x0, y1 - y0)
    pctx.translate(-x0, -y0)
    d.draw(pctx)
    return { key: d.key, rect: d.rect, sprite: canvas, sx: x0 - minX, sy: y0 - minY }
  })

  return {
    width,
    height,
    gridW,
    gridH,
    emptyShell,
    zones,
    minX,
    minY,
    base,
    props,
    solids: c.drawables.filter((d) => d.solid).map((d) => d.rect),
    lights: c.lights
  }
}

/** 原地重建既有 Office 的底圖、props 快取與 solids，讓 World 無需重建實例即可反映新配置。 */
export function rebuildOffice(target: Office, layout: OfficeLayout, catalog: FurnitureCatalog = BUILTIN_CATALOG): Office {
  const next = buildOffice(layout, catalog)
  target.width = next.width
  target.height = next.height
  target.gridW = next.gridW
  target.gridH = next.gridH
  target.emptyShell = next.emptyShell
  target.zones = next.zones
  target.minX = next.minX
  target.minY = next.minY
  target.base = next.base
  target.props = next.props
  target.solids = next.solids
  target.lights = next.lights
  return target
}

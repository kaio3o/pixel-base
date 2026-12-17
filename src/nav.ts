// Walkable-area grid and A* path finding. Cells are 0.5 tile; a cell is blocked when its centre
// lies within `radius` of any solid footprint (so a character body fits through gaps).

import { DESKS, DOORS, GRID_H, GRID_W } from './rooms'
import type { Footprint } from './scene'

export const CELL = 0.5

export interface Pos {
  gx: number
  gy: number
}

export interface ConnectivityResult {
  ok: boolean
  reason?: 'seat' | 'door'
}

interface DoorGap {
  axis: 'x' | 'y'
  fixed: number
  from: number
  to: number
}

function getDoorGaps(): DoorGap[] {
  const gaps: DoorGap[] = []
  for (const [from, to] of DOORS.gy8) gaps.push({ axis: 'y', fixed: 8, from, to })
  for (const [from, to] of DOORS.gx11) gaps.push({ axis: 'x', fixed: 11, from, to })
  for (const [from, to] of DOORS.gx6) gaps.push({ axis: 'x', fixed: 6, from, to })
  for (const [from, to] of DOORS.gx16) gaps.push({ axis: 'x', fixed: 16, from, to })
  return gaps
}

export class NavGrid {
  gridW: number
  gridH: number
  cols: number
  rows: number
  private blocked: Uint8Array
  private readonly radius: number

  constructor(solids: Footprint[], radius = 0.18, gridW = GRID_W, gridH = GRID_H) {
    this.radius = radius
    this.gridW = gridW
    this.gridH = gridH
    this.cols = Math.round(gridW / CELL)
    this.rows = Math.round(gridH / CELL)
    this.blocked = new Uint8Array(this.cols * this.rows)
    this.rebuild(solids, radius)
  }

  /** 依新的空間網格尺寸與障礙物足跡重建導航網格。 */
  resize(gridW: number, gridH: number, solids: Footprint[], radius = this.radius): void {
    this.gridW = gridW
    this.gridH = gridH
    this.cols = Math.round(gridW / CELL)
    this.rows = Math.round(gridH / CELL)
    this.blocked = new Uint8Array(this.cols * this.rows)
    this.rasterize(solids, radius, this.blocked)
  }

  /** 依據最新的障礙物足跡原地重建導航網格，確保既有模擬實體即時套用。 */
  rebuild(solids: Footprint[], radius = this.radius): void {
    this.rasterize(solids, radius, this.blocked)
  }

  private rasterize(solids: Footprint[], radius: number, out: Uint8Array): void {
    for (let cy = 0; cy < this.rows; cy++) {
      for (let cx = 0; cx < this.cols; cx++) {
        const gx = (cx + 0.5) * CELL
        const gy = (cy + 0.5) * CELL
        let b = gx < 0.3 || gy < 0.3 || gx > this.gridW - 0.3 || gy > this.gridH - 0.3
        if (!b) {
          for (const s of solids) {
            if (gx > s.gx - radius && gx < s.gx + s.w + radius && gy > s.gy - radius && gy < s.gy + s.d + radius) {
              b = true
              break
            }
          }
        }
        out[cy * this.cols + cx] = b ? 1 : 0
      }
    }
  }

  /** 計算每個門洞兩側同時可通行的細胞配對清單。 */
  private doorPassages(grid: Uint8Array): Array<Array<[number, number]>> {
    const gaps = getDoorGaps()
    return gaps.map((gap) => {
      const pairs: Array<[number, number]> = []
      if (gap.axis === 'y') {
        const cyA = this.cellY(gap.fixed - CELL * 0.5)
        const cyB = this.cellY(gap.fixed + CELL * 0.5)
        for (let cx = 0; cx < this.cols; cx++) {
          const gx = (cx + 0.5) * CELL
          if (gx <= gap.from || gx >= gap.to) continue
          const a = cyA * this.cols + cx
          const b = cyB * this.cols + cx
          if (grid[a] === 0 && grid[b] === 0) pairs.push([a, b])
        }
      } else {
        const cxA = this.cellX(gap.fixed - CELL * 0.5)
        const cxB = this.cellX(gap.fixed + CELL * 0.5)
        for (let cy = 0; cy < this.rows; cy++) {
          const gy = (cy + 0.5) * CELL
          if (gy <= gap.from || gy >= gap.to) continue
          const a = cy * this.cols + cxA
          const b = cy * this.cols + cxB
          if (grid[a] === 0 && grid[b] === 0) pairs.push([a, b])
        }
      }
      return pairs
    })
  }

  /** 使用與 A* 相同的 8 方向（不可切角）規則進行 BFS，回傳所有可達細胞標記。 */
  private bfsReachable(grid: Uint8Array, startIdx: number): Uint8Array {
    const n = this.cols * this.rows
    const visited = new Uint8Array(n)
    if (startIdx < 0 || startIdx >= n || grid[startIdx] !== 0) return visited

    const queue = new Int32Array(n)
    let head = 0
    let tail = 0
    visited[startIdx] = 1
    queue[tail++] = startIdx

    while (head < tail) {
      const cur = queue[head++]
      const cx = cur % this.cols
      const cy = Math.floor(cur / this.cols)
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue
          const nx = cx + dx
          const ny = cy + dy
          if (nx < 0 || ny < 0 || nx >= this.cols || ny >= this.rows) continue
          const ni = ny * this.cols + nx
          if (grid[ni] !== 0 || visited[ni]) continue
          // 對角移動時，兩個相鄰正交方向皆須暢通，避免角色切角穿牆
          if (dx !== 0 && dy !== 0 && (grid[cy * this.cols + nx] !== 0 || grid[ny * this.cols + cx] !== 0)) continue
          visited[ni] = 1
          queue[tail++] = ni
        }
      }
    }
    return visited
  }

  /**
   * 透過 BFS 檢查候選障礙物配置是否會堵死門洞或辦公桌座位。
   * 傳入 `baseSolids` 可自動對齊基準辦公室原本暢通的門洞與座位。
   */
  validateConnectivity(solids: Footprint[], baseSolids?: Footprint[], radius = this.radius): ConnectivityResult {
    const n = this.cols * this.rows
    const candGrid = new Uint8Array(n)
    this.rasterize(solids, radius, candGrid)

    const seatIndices = DESKS.map((d) => {
      const ax = this.cellX(d.seat.gx)
      const ay = this.cellY(d.seat.gy - 1.0)
      return ay * this.cols + ax
    })

    let activeSeats: number[]
    let activeDoorIndices: number[]

    if (baseSolids) {
      const baseGrid = new Uint8Array(n)
      this.rasterize(baseSolids, radius, baseGrid)
      const baseDoors = this.doorPassages(baseGrid)
      activeSeats = seatIndices.filter((idx) => baseGrid[idx] === 0)
      activeDoorIndices = baseDoors.map((pairs, i) => (pairs.length > 0 ? i : -1)).filter((i) => i >= 0)
    } else {
      activeSeats = seatIndices
      activeDoorIndices = getDoorGaps().map((_, i) => i)
    }

    for (const idx of activeSeats) {
      if (candGrid[idx] !== 0) return { ok: false, reason: 'seat' }
    }

    const candDoors = this.doorPassages(candGrid)
    for (const di of activeDoorIndices) {
      if (candDoors[di].length === 0) return { ok: false, reason: 'door' }
    }

    const startIdx = activeSeats[0] ?? -1
    if (startIdx < 0) return { ok: true }

    const visited = this.bfsReachable(candGrid, startIdx)
    for (const idx of activeSeats) {
      if (!visited[idx]) return { ok: false, reason: 'seat' }
    }
    for (const di of activeDoorIndices) {
      const passable = candDoors[di].some(([a, b]) => visited[a] && visited[b])
      if (!passable) return { ok: false, reason: 'door' }
    }
    return { ok: true }
  }

  /** 簡便版連通性檢查：確保所有門洞與座位皆可互相連通。 */
  checkConnectivity(solids: Footprint[], baseSolids?: Footprint[], radius = this.radius): boolean {
    return this.validateConnectivity(solids, baseSolids, radius).ok
  }

  cellX(gx: number): number {
    return Math.max(0, Math.min(this.cols - 1, Math.floor(gx / CELL)))
  }

  cellY(gy: number): number {
    return Math.max(0, Math.min(this.rows - 1, Math.floor(gy / CELL)))
  }

  isFree(cx: number, cy: number): boolean {
    return cx >= 0 && cy >= 0 && cx < this.cols && cy < this.rows && this.blocked[cy * this.cols + cx] === 0
  }

  isFreeAt(gx: number, gy: number): boolean {
    return this.isFree(this.cellX(gx), this.cellY(gy))
  }

  center(cx: number, cy: number): Pos {
    return { gx: (cx + 0.5) * CELL, gy: (cy + 0.5) * CELL }
  }

  /** 隨機挑選一個可通行的網格中心點，供場上無對應互動家具時散步使用。 */
  randomFree(rand: () => number = Math.random): Pos | null {
    const freeCells: number[] = []
    for (let i = 0; i < this.blocked.length; i++) {
      if (this.blocked[i] === 0) freeCells.push(i)
    }
    if (freeCells.length === 0) return null
    const pick = freeCells[Math.floor(rand() * freeCells.length)]
    return this.center(pick % this.cols, Math.floor(pick / this.cols))
  }

  /** Closest free cell centre to a position (ring search). */
  nearestFree(gx: number, gy: number): Pos | null {
    const x0 = this.cellX(gx)
    const y0 = this.cellY(gy)
    for (let r = 0; r < Math.max(this.cols, this.rows); r++) {
      let best: Pos | null = null
      let bestD = Infinity
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue
          if (!this.isFree(x0 + dx, y0 + dy)) continue
          const c = this.center(x0 + dx, y0 + dy)
          const d = (c.gx - gx) ** 2 + (c.gy - gy) ** 2
          if (d < bestD) {
            bestD = d
            best = c
          }
        }
      }
      if (best) return best
    }
    return null
  }

  /**
   * Shortest path (8 directions, no corner cutting) as cell centres, excluding the start cell.
   * `avoid` lists positions (other characters) whose cell is treated as blocked for this search.
   */
  findPath(from: Pos, to: Pos, avoid: Pos[] = []): Pos[] | null {
    const start = this.nearestFree(from.gx, from.gy)
    const goal = this.nearestFree(to.gx, to.gy)
    if (!start || !goal) return null
    const sx = this.cellX(start.gx)
    const sy = this.cellY(start.gy)
    const tx = this.cellX(goal.gx)
    const ty = this.cellY(goal.gy)
    if (sx === tx && sy === ty) return []

    const extra = new Set<number>()
    for (const a of avoid) extra.add(this.cellY(a.gy) * this.cols + this.cellX(a.gx))
    extra.delete(sy * this.cols + sx)
    extra.delete(ty * this.cols + tx)
    const ok = (x: number, y: number): boolean => this.isFree(x, y) && !extra.has(y * this.cols + x)

    const n = this.cols * this.rows
    const g = new Float32Array(n).fill(Infinity)
    const came = new Int32Array(n).fill(-1)
    const closed = new Uint8Array(n)
    const open: number[] = []
    const idx = (x: number, y: number): number => y * this.cols + x
    const h = (x: number, y: number): number => {
      const dx = Math.abs(x - tx)
      const dy = Math.abs(y - ty)
      return dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy)
    }
    const f = new Float32Array(n).fill(Infinity)
    g[idx(sx, sy)] = 0
    f[idx(sx, sy)] = h(sx, sy)
    open.push(idx(sx, sy))

    while (open.length) {
      let bi = 0
      for (let i = 1; i < open.length; i++) if (f[open[i]] < f[open[bi]]) bi = i
      const cur = open[bi]
      open[bi] = open[open.length - 1]
      open.pop()
      if (closed[cur]) continue
      closed[cur] = 1
      const cx = cur % this.cols
      const cy = Math.floor(cur / this.cols)
      if (cx === tx && cy === ty) {
        const out: Pos[] = []
        for (let c = cur; c !== -1 && c !== idx(sx, sy); c = came[c]) out.push(this.center(c % this.cols, Math.floor(c / this.cols)))
        return out.reverse()
      }
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue
          const nx = cx + dx
          const ny = cy + dy
          if (!ok(nx, ny)) continue
          if (dx !== 0 && dy !== 0 && (!ok(cx + dx, cy) || !ok(cx, cy + dy))) continue
          const ni = idx(nx, ny)
          if (closed[ni]) continue
          const ng = g[cur] + (dx !== 0 && dy !== 0 ? Math.SQRT2 : 1)
          if (ng < g[ni]) {
            g[ni] = ng
            f[ni] = ng + h(nx, ny)
            came[ni] = cur
            open.push(ni)
          }
        }
      }
    }
    return null
  }
}

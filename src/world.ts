// Composites one frame of the office: base layer + furniture sprites + characters, depth sorted.
// The result lives in `canvas` (office bitmap coordinates); the camera just blits it.

import { agentColor } from './board'
import type { BoardCard, BoardColumn } from './board'
import { bubbleFor, drawBubble, drawCharacter, drawConfetti, drawRing, drawTag, LOOKS, STATUS_COLOR } from './character'
import type { BubbleKind } from './character'
import { drawBox, drawPixelText, drawPlate, fillWallX, fillWallY, palette, project, shade, textWidth } from './gfx'
import { CURATED_ZONE_THEMES, ZONE_THEME_MAP } from './layout'
import type { Character, Sim } from './sim'
import { WHITEBOARD_RECT } from './scene'
import type { DynamicBoxPart, Office, Prop, SceneLight } from './scene'
import { weatherService } from './weather'
import type { WeatherState } from './weather'

export interface OfficeWindow {
  axis: 'x' | 'y'
  a: number
  b: number
  frame: string
}

export interface WallPosterItem {
  axis: 'x' | 'y'
  a: number
  b: number
  color: string
}

export interface WallWhiteboardRect {
  axis: 'x' | 'y'
  a: number
  b: number
  z0: number
  z1: number
}

export const DEFAULT_OFFICE_WINDOWS: OfficeWindow[] = [
  { axis: 'y', a: 1.1, b: 3.5, frame: '#eef1f7' },
  { axis: 'y', a: 7.2, b: 9.6, frame: '#eef1f7' },
  { axis: 'y', a: 11.5, b: 12.9, frame: '#eef1f7' },
  { axis: 'y', a: 18.2, b: 19.6, frame: '#eef1f7' },
  { axis: 'x', a: 3.9, b: 6.1, frame: '#c4cad8' }
]

const WIN_Z0 = 17.5
const WIN_Z1 = 33.5
const WIN_BAR_Z0 = 25.2
const WIN_BAR_Z1 = 26.2

const WALL_COLS: BoardColumn[] = ['backlog', 'ready', 'working', 'review']
const WALL_COL_MARKERS = ['#3b82f6', '#e85d4a', '#16a34a', '#8b5cf6']
const MAX_PER_COL = 6 // 每欄 2x3 張小方塊便利貼
const MAX_WALL_NOTES = WALL_COLS.length * MAX_PER_COL

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  const n = parseInt(clean, 16)
  if (!Number.isFinite(n)) return [110, 215, 255]
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function pointInConvexQuad(px: number, py: number, quad: Array<{ x: number; y: number }>): boolean {
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const a = quad[i]
    const b = quad[(i + 1) % 4]
    const cross = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x)
    if (cross === 0) continue
    const s = cross > 0 ? 1 : -1
    if (sign === 0) sign = s
    else if (sign !== s) return false
  }
  return true
}

export class World {
  readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  selectedId: string | null = null
  /** 目前白板上的所有卡片（用來在 MEETING 牆面白板即時繪製迷你彩色便條）。 */
  boardCards: BoardCard[] = []
  /** 滑鼠懸停在牆面白板上時高光外框。 */
  whiteboardHover = false
  private whiteboardQuad: Array<{ x: number; y: number }>
  private whiteboardRect: WallWhiteboardRect | null = { axis: 'y', ...WHITEBOARD_RECT }
  private customWindows: OfficeWindow[] | null = null
  private customPosters: WallPosterItem[] = []

  constructor(
    readonly office: Office,
    readonly sim: Sim
  ) {
    this.canvas = document.createElement('canvas')
    this.canvas.width = office.width
    this.canvas.height = office.height
    const ctx = this.canvas.getContext('2d')
    if (!ctx) throw new Error('2D canvas is not available')
    ctx.imageSmoothingEnabled = false
    this.ctx = ctx

    this.whiteboardQuad = this.computeWhiteboardQuad(this.whiteboardRect!)

    // 啟動即時天氣同步輪詢（失敗時會自動安全降級為晴天）
    weatherService.start()
  }

  private computeWhiteboardQuad(rect: WallWhiteboardRect): Array<{ x: number; y: number }> {
    const p = (g: number, z: number) => (rect.axis === 'y' ? project(g, 0, z) : project(0, g, z))
    const corners = [p(rect.a, rect.z1), p(rect.b, rect.z1), p(rect.b, rect.z0), p(rect.a, rect.z0)]
    return corners.map((pt) => ({ x: pt.x - this.office.minX, y: pt.y - this.office.minY }))
  }

  /** 更新動態窗戶清單（傳入 null 恢復非毛胚預設窗戶）。 */
  setWindows(windows: OfficeWindow[] | null): void {
    this.customWindows = windows
  }

  /** 更新動態牆面海報清單。 */
  setWallPosters(posters: WallPosterItem[]): void {
    this.customPosters = posters
  }

  /** 更新牆面白板位置（null 表示場上無白板）。 */
  setWhiteboardRect(rect: WallWhiteboardRect | null): void {
    this.whiteboardRect = rect
    this.whiteboardQuad = rect ? this.computeWhiteboardQuad(rect) : []
  }

  private activeWindows(): OfficeWindow[] {
    if (this.customWindows !== null) return this.customWindows
    return this.office.emptyShell ? [] : DEFAULT_OFFICE_WINDOWS
  }

  /** 測試點是否在 MEETING 房牆面白板命中區內（bitmap 座標）。 */
  hitTestWhiteboard(wx: number, wy: number): boolean {
    if (this.whiteboardQuad.length < 4) return false
    return pointInConvexQuad(wx, wy, this.whiteboardQuad)
  }

  /** Feet position of a character in bitmap coordinates. */
  feet(ch: Character): { x: number; y: number } {
    const p = project(ch.gx, ch.gy, 0)
    return { x: p.x - this.office.minX, y: p.y - this.office.minY }
  }

  /** The character under a bitmap-space point, nearest to the camera first. */
  hitTest(wx: number, wy: number): string | null {
    let best: Character | null = null
    for (const ch of this.sim.chars.values()) {
      const f = this.feet(ch)
      if (wx >= f.x - 8 && wx <= f.x + 8 && wy >= f.y - 28 && wy <= f.y + 3) {
        if (!best || ch.gx + ch.gy > best.gx + best.gy) best = ch
      }
    }
    return best ? best.info.id : null
  }

  private drawWallWhiteboard(): void {
    if (!this.whiteboardRect) return
    const { ctx, office } = this
    const { axis, a, b, z0, z1 } = this.whiteboardRect
    const fillWb = (a0: number, a1: number, zb0: number, zb1: number, color: string) => {
      if (axis === 'y') fillWallY(ctx, 0, a0, a1, zb0, zb1, color)
      else fillWallX(ctx, 0, a0, a1, zb0, zb1, color)
    }
    ctx.save()
    ctx.translate(-office.minX, -office.minY)
    // 若非預設白板（如自訂擺放或毛胚模式），畫出完整白板底框
    if (this.office.emptyShell || axis !== 'y' || a !== WHITEBOARD_RECT.a || b !== WHITEBOARD_RECT.b) {
      fillWb(a, b, z0, z1, '#9aa3b5')
      fillWb(a + 0.1, b - 0.1, z0 + 1.5, z1 - 1.5, '#f6f8fc')
      for (const frac of [0.25, 0.5, 0.75]) {
        const p = a + 0.14 + (b - a - 0.28) * frac
        fillWb(p, p + 0.04, z0 + 2.2, z1 - 2.2, '#dce2ee')
      }
    }

    // Hover 高光外框
    if (this.whiteboardHover) {
      fillWb(a - 0.08, b + 0.08, z0 - 0.8, z1 + 0.8, '#f0b35a')
      fillWb(a + 0.08, b - 0.08, z0 + 1.2, z1 - 1.2, '#f6f8fc')
      for (const frac of [0.25, 0.5, 0.75]) {
        const p = a + 0.14 + (b - a - 0.28) * frac
        fillWb(p, p + 0.04, 15.2, 29.8, '#dce2ee')
      }
    }

    // 活躍卡片：backlog / ready / working / review，繪製成短方塊迷你便利貼
    const active = this.boardCards.filter((c) => c.column !== 'done')
    const innerL = a + 0.18
    const innerW = b - a - 0.36
    const colW = innerW / WALL_COLS.length
    const noteW = 0.34
    const noteH = 3.1
    let drawn = 0

    WALL_COLS.forEach((col, ci) => {
      // 白板筆手畫欄位標題小橫線
      const hx0 = innerL + ci * colW + 0.14
      const hx1 = innerL + (ci + 1) * colW - 0.16
      fillWb(hx0, hx1, 29.0, 29.6, WALL_COL_MARKERS[ci])

      const colCards = active.filter((c) => c.column === col)
      const shown = colCards.slice(0, MAX_PER_COL)
      shown.forEach((card, idx) => {
        const subCol = idx % 2
        const row = Math.floor(idx / 2)
        const colColor = agentColor(card.agent)
        const jitterX = (row % 2 === 0 ? 0 : 0.03)
        const gx0 = innerL + ci * colW + 0.1 + subCol * 0.44 + jitterX
        const gx1 = gx0 + noteW
        const noteTop = 27.6 - row * 4.1 - (subCol === 1 ? 0.25 : 0)
        const noteBot = noteTop - noteH
        // 短方塊便利貼陰影 + 紙色 + 頂部膠條
        fillWb(gx0 + 0.03, gx1 + 0.03, noteBot - 0.35, noteTop - 0.35, 'rgba(20,24,33,0.2)')
        fillWb(gx0, gx1, noteBot, noteTop, colColor)
        fillWb(gx0, gx1, noteTop - 0.6, noteTop, shade(colColor, 0.84))
        // 待審核異常狀態小點（紅/黃）
        if (card.column === 'review' && (card.reviewStatus === 'blocked' || card.reviewStatus === 'waiting')) {
          const dotCol = card.reviewStatus === 'blocked' ? '#ef4444' : '#facc15'
          fillWb(gx1 - 0.12, gx1 - 0.02, noteTop - 1.2, noteTop - 0.3, dotCol)
        }
        if (card.orcaStatus) {
          const stateColor = card.orcaStatus === 'done' ? STATUS_COLOR.completed : STATUS_COLOR[card.orcaStatus]
          fillWb(gx0 + 0.03, gx0 + 0.13, noteBot + 0.25, noteBot + 0.95, stateColor)
        }
        drawn++
      })
    })

    const overflow = Math.max(0, active.length - drawn, active.length - MAX_WALL_NOTES)
    if (overflow > 0) {
      const label = `+${Math.min(overflow, 99)}`
      const anchor = axis === 'y' ? project(b - 0.35, 0, z0 + 2.5) : project(0, b - 0.35, z0 + 2.5)
      const tw = textWidth(label) + 4
      const lx = Math.round(anchor.x - tw)
      const ly = Math.round(anchor.y - 6)
      ctx.fillStyle = '#1d2230'
      ctx.fillRect(lx, ly, tw, 7)
      drawPixelText(ctx, label, lx + 2, ly + 1, '#ffd23f')
    }

    ctx.restore()
  }

  /** 依據目前天氣狀態與時間，計算雷雨閃電強度（0 表示無閃電）。 */
  private lightningLevel(state: WeatherState, nowSec: number): number {
    if (state.condition !== 'thunderstorm') return 0
    const cycle = nowSec % 7.5
    if (cycle < 0.08 || (cycle > 0.16 && cycle < 0.24)) return 1
    return 0
  }

  /** 在貼上 office.base 後繪製動態窗景（天色、雲/星月與整數像素雨滴），並裁切於窗框玻璃內。 */
  private drawWindows(state: WeatherState, nowSec: number): void {
    const { ctx, office } = this
    const flash = this.lightningLevel(state, nowSec)
    const isStorm = state.condition === 'thunderstorm'
    const isRain = state.condition === 'rain' || isStorm

    let skyLow = '#6fb9e6'
    let skyHigh = '#8ccdf2'
    if (isStorm) {
      skyLow = flash > 0 ? '#7b93c9' : '#202738'
      skyHigh = flash > 0 ? '#9ab0e0' : '#2c354c'
    } else if (state.timeOfDay === 'night') {
      skyLow = state.condition === 'rain' ? '#121a2e' : '#0f1830'
      skyHigh = state.condition === 'rain' ? '#0b1120' : '#080e1f'
    } else if (state.timeOfDay === 'dusk') {
      skyLow = isRain ? '#473e52' : '#735368'
      skyHigh = isRain ? '#2c293c' : '#3a3456'
    } else if (state.condition === 'rain') {
      skyLow = '#4b5d73'
      skyHigh = '#5e728a'
    } else if (state.condition === 'cloudy') {
      skyLow = '#75889c'
      skyHigh = '#8ea1b5'
    }

    const windows = this.activeWindows()
    if (windows.length === 0) return

    ctx.save()
    ctx.translate(-office.minX, -office.minY)

    windows.forEach((win, winIdx) => {
      const g0 = win.a + 0.12
      const g1 = win.b - 0.12
      const mid = (win.a + win.b) / 2
      const proj = (g: number, z: number) => (win.axis === 'y' ? project(g, 0, z) : project(0, g, z))
      const fillPane = (a0: number, a1: number, z0: number, z1: number, color: string) => {
        if (win.axis === 'y') fillWallY(ctx, 0, a0, a1, z0, z1, color)
        else fillWallX(ctx, 0, a0, a1, z0, z1, color)
      }

      const corners = [proj(g0, WIN_Z1), proj(g1, WIN_Z1), proj(g1, WIN_Z0), proj(g0, WIN_Z0)]
      // 先繪製外窗框，再裁切玻璃內部天空與雨滴
      fillPane(win.a, win.b, 16, 35, win.frame)
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      let maxY = -Infinity
      for (const p of corners) {
        if (p.x < minX) minX = p.x
        if (p.x > maxX) maxX = p.x
        if (p.y < minY) minY = p.y
        if (p.y > maxY) maxY = p.y
      }
      const bx0 = Math.floor(minX)
      const bx1 = Math.ceil(maxX)
      const by0 = Math.floor(minY)
      const by1 = Math.ceil(maxY)
      const bw = Math.max(1, bx1 - bx0)
      const bh = Math.max(1, by1 - by0)

      ctx.save()
      ctx.beginPath()
      ctx.moveTo(Math.round(corners[0].x), Math.round(corners[0].y))
      ctx.lineTo(Math.round(corners[1].x), Math.round(corners[1].y))
      ctx.lineTo(Math.round(corners[2].x), Math.round(corners[2].y))
      ctx.lineTo(Math.round(corners[3].x), Math.round(corners[3].y))
      ctx.closePath()
      ctx.clip()

      // 天空底色
      fillPane(g0, g1, WIN_Z0, WIN_Z1, skyLow)
      fillPane(g0, g1, 26, WIN_Z1, skyHigh)

      if (state.timeOfDay === 'day' && state.condition === 'clear') {
        fillPane(g0, Math.min(g1, g0 + 0.38), WIN_Z0, WIN_Z1, '#b6e2fa')
        // 緩慢飄動的像素白雲
        const cloudOffset = Math.floor((nowSec * 2 + winIdx * 11) % (bw + 12)) - 6
        ctx.fillStyle = '#eef8ff'
        ctx.fillRect(bx0 + cloudOffset, by0 + 4, 7, 2)
        ctx.fillRect(bx0 + cloudOffset + 1, by0 + 3, 4, 1)
      } else if (state.timeOfDay === 'dusk' && !isRain) {
        // 黃昏暮光雲帶
        fillPane(g0, g1, WIN_Z0, 21.5, '#9d6a6b')
        const cloudOffset = Math.floor((nowSec * 2 + winIdx * 9) % (bw + 12)) - 6
        ctx.fillStyle = '#c88c7e'
        ctx.fillRect(bx0 + cloudOffset, by0 + 5, 8, 2)
      } else if (state.timeOfDay === 'day' && state.condition === 'cloudy') {
        const cloudOffset = Math.floor((nowSec * 3 + winIdx * 9) % (bw + 14)) - 7
        ctx.fillStyle = '#c8d3e0'
        ctx.fillRect(bx0 + cloudOffset, by0 + 4, 9, 2)
        ctx.fillRect(bx0 + cloudOffset + 2, by0 + 3, 5, 1)
      } else if (state.timeOfDay === 'night' && !isRain) {
        // 夜晚星點與彎月（全數使用整數 fillRect）
        const starCount = state.condition === 'clear' ? 7 : 3
        for (let s = 0; s < starCount; s++) {
          const sx = bx0 + ((winIdx * 17 + s * 13 + 5) % bw)
          const sy = by0 + ((winIdx * 11 + s * 7 + 2) % Math.max(4, Math.floor(bh * 0.65)))
          const twinkle = Math.floor(nowSec * 2 + s + winIdx) % 3 !== 0
          ctx.fillStyle = twinkle ? '#fff9d6' : '#9eb2e6'
          ctx.fillRect(sx, sy, 1, 1)
        }
        if (winIdx === 1 && state.condition === 'clear') {
          const mp = proj(g0 + (g1 - g0) * 0.62, WIN_Z1 - 4)
          const mx = Math.round(mp.x) - 2
          const my = Math.round(mp.y) - 2
          ctx.fillStyle = '#fff0a6'
          ctx.fillRect(mx, my, 4, 4)
          ctx.fillStyle = skyHigh
          ctx.fillRect(mx + 2, my, 2, 3)
        }
      }

      // 窗內遠景建築剪影（維持低飽和深色剪影）
      const skylineColor =
        state.timeOfDay === 'night' || isStorm
          ? '#0b101d'
          : state.timeOfDay === 'dusk'
            ? '#2a2234'
            : isRain
              ? '#364457'
              : '#4a6b8a'
      const span = g1 - g0
      const segs = 4
      for (let s = 0; s < segs; s++) {
        const s0 = g0 + (span * s) / segs
        const s1 = g0 + (span * (s + 1)) / segs
        const hOff = ((winIdx * 7 + s * 5) % 4) + 1.5
        fillPane(s0, s1, WIN_Z0, WIN_Z0 + hOff, skylineColor)
        if ((state.timeOfDay === 'night' || state.timeOfDay === 'dusk') && (winIdx + s) % 2 === 0) {
          const lp = proj((s0 + s1) / 2, WIN_Z0 + hOff * 0.55)
          ctx.fillStyle = state.timeOfDay === 'dusk' ? '#f0b870' : '#ffe08a'
          ctx.fillRect(Math.round(lp.x), Math.round(lp.y), 1, 1)
          if (state.timeOfDay === 'night' && hOff >= 3) {
            const lp2 = proj((s0 + s1) / 2 + 0.08, WIN_Z0 + hOff * 0.25)
            ctx.fillStyle = '#ffcf6e'
            ctx.fillRect(Math.round(lp2.x), Math.round(lp2.y), 1, 1)
          }
        }
      }

      // 像素雨滴：嚴格使用整數 fillRect() 維持硬邊像素風格
      if (isRain) {
        const dropCount = isStorm ? 12 : 8
        const speed = isStorm ? 78 : 54
        const dropColor = isStorm ? '#b6d0ff' : state.isDay ? '#cde8ff' : '#7ca4db'
        ctx.fillStyle = dropColor
        for (let i = 0; i < dropCount; i++) {
          const seed = winIdx * 31 + i * 19
          const rx = bx0 + ((seed * 7 + Math.floor(nowSec * 12)) % bw)
          const span = bh + 8
          const ry = by0 - 4 + Math.floor((nowSec * speed + seed * 5) % span)
          ctx.fillRect(Math.round(rx), Math.round(ry), 1, 2)
          ctx.fillRect(Math.round(rx - 1), Math.round(ry + 2), 1, 2)
        }
      }

      // 重繪窗格十字框線，讓窗外天色與雨滴位於窗框後方
      fillPane(mid - 0.05, mid + 0.05, WIN_Z0, WIN_Z1, win.frame)
      fillPane(g0, g1, WIN_BAR_Z0, WIN_BAR_Z1, win.frame)

      ctx.restore()
    })

    ctx.restore()
  }

  /** 繪製家具化的牆面海報。 */
  private drawWallPosters(): void {
    if (this.customPosters.length === 0) return
    const { ctx, office } = this
    ctx.save()
    ctx.translate(-office.minX, -office.minY)
    for (const p of this.customPosters) {
      if (p.axis === 'y') {
        fillWallY(ctx, 0, p.a, p.b, 15, 31, '#f4f6fa')
        fillWallY(ctx, 0, p.a + 0.1, p.b - 0.1, 16.5, 29.5, p.color)
        fillWallY(ctx, 0, p.a + 0.25, p.b - 0.25, 22, 25, shade(p.color, 1.35))
        fillWallY(ctx, 0, p.a + 0.25, p.b - 0.45, 18, 19.2, '#fdfdfd')
      } else {
        fillWallX(ctx, 0, p.a, p.b, 15, 31, '#e8ecf4')
        fillWallX(ctx, 0, p.a + 0.1, p.b - 0.1, 16.5, 29.5, p.color)
        fillWallX(ctx, 0, p.a + 0.25, p.b - 0.25, 22, 25, shade(p.color, 1.35))
      }
    }
    ctx.restore()
  }

  /** 繪製家具上帶 emissive 或簡易動畫（blink/pulse/float）的動態部件。 */
  private drawDynamicParts(parts: DynamicBoxPart[], state: WeatherState, nowSec: number): void {
    const { ctx, office } = this
    const darkAmbient = state.timeOfDay !== 'day' || state.condition === 'rain' || state.condition === 'thunderstorm'
    ctx.save()
    ctx.translate(-office.minX, -office.minY)
    for (const p of parts) {
      let gz = p.gz
      if (p.anim === 'float') {
        gz += Math.round(Math.sin(nowSec * 2.5))
      }
      let drawColor = p.color
      if (p.anim === 'blink') {
        const on = Math.floor(nowSec * 1.6) % 2 === 0
        drawColor = on ? p.color : shade(p.color, 0.4)
      } else if (p.anim === 'pulse') {
        const wave = 0.5 + 0.5 * Math.sin(nowSec * 2.8)
        drawColor = shade(p.color, 0.78 + wave * 0.35)
      } else if (p.emissive && darkAmbient) {
        drawColor = shade(p.color, 1.18)
      }

      // 發光光暈統一交由環境濾鏡後的 drawNightLights() 繪製，避免被夜幕壓暗
      drawBox(ctx, p.gx, p.gy, gz, p.w, p.d, p.h, palette(drawColor))
    }
    ctx.restore()
  }

  /** 依目前時間與天氣僅對辦公室非透明像素疊加環境濾鏡，避免建築外出現矩形暗塊。 */
  private drawAmbientFilter(state: WeatherState, nowSec: number): void {
    const { ctx, office } = this
    const flash = this.lightningLevel(state, nowSec)
    let tint: string | null = null

    if (state.condition === 'thunderstorm') {
      tint = flash > 0 ? 'rgba(185, 210, 255, 0.18)' : 'rgba(8, 13, 34, 0.62)'
    } else if (state.timeOfDay === 'night') {
      tint = state.condition === 'rain' ? 'rgba(8, 15, 40, 0.58)' : 'rgba(8, 14, 38, 0.54)'
    } else if (state.timeOfDay === 'dusk') {
      tint = 'rgba(60, 26, 52, 0.24)'
    } else if (state.condition === 'rain') {
      tint = 'rgba(28, 46, 82, 0.22)'
    } else if (state.condition === 'cloudy') {
      tint = 'rgba(70, 88, 118, 0.10)'
    }

    if (!tint) return
    ctx.save()
    ctx.globalCompositeOperation = 'source-atop'
    ctx.fillStyle = tint
    ctx.fillRect(0, 0, office.width, office.height)
    ctx.restore()
  }

  /** 在環境濾鏡之後疊加螢幕、機櫃燈、立燈與動態發光部件的光暈，營造夜晚室內氛圍。 */
  private drawNightLights(state: WeatherState, nowSec: number): void {
    const isNight = state.timeOfDay === 'night' || state.condition === 'thunderstorm'
    const isDusk = state.timeOfDay === 'dusk'
    if (!isNight && !isDusk) return

    const strength = isNight ? 1 : 0.42
    const { ctx, office } = this

    const renderGlow = (light: SceneLight): void => {
      let mod = 1
      const seed = light.seed ?? 0
      if (light.kind === 'blink') {
        mod = Math.floor(nowSec * 1.8 + seed) % 3 === 0 ? 0.35 : 1
      } else if (light.kind === 'pulse') {
        mod = 0.65 + 0.35 * Math.sin(nowSec * 2.6 + seed)
      }
      const alpha = light.intensity * strength * mod
      if (alpha <= 0.01) return

      const p = project(light.gx, light.gy, light.gz)
      const cx = Math.round(p.x - office.minX)
      const cy = Math.round(p.y - office.minY)
      const [r, g, b] = hexToRgb(light.color)
      const rad = light.radius

      ctx.globalCompositeOperation = 'lighter'
      const grad = ctx.createRadialGradient(cx, cy, 1, cx, cy, rad)
      grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(alpha * 0.85).toFixed(3)})`)
      grad.addColorStop(0.45, `rgba(${r}, ${g}, ${b}, ${(alpha * 0.32).toFixed(3)})`)
      grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`)
      ctx.fillStyle = grad
      ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2)

      if (light.core) {
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(0.6, alpha * 1.1).toFixed(3)})`
        ctx.fillRect(
          Math.round(cx - light.core.w / 2),
          Math.round(cy - light.core.h / 2),
          light.core.w,
          light.core.h
        )
      }
    }

    ctx.save()
    for (const light of office.lights) renderGlow(light)
    for (const prop of office.props) {
      if (!prop.dynamicParts?.length) continue
      for (const p of prop.dynamicParts) {
        if (!p.emissive) continue
        const isLamp = p.w >= 0.3 && p.d >= 0.3
        renderGlow({
          gx: p.gx + p.w / 2,
          gy: p.gy + p.d / 2,
          gz: p.gz + p.h * 0.45,
          color: p.color,
          radius: isLamp ? 40 : 24,
          intensity: isLamp ? 0.52 : 0.4,
          kind: p.anim === 'blink' || p.anim === 'pulse' ? p.anim : 'steady',
          seed: Math.round((p.gx + p.gy) * 11 + p.gz)
        })
      }
    }

    // 夜晚微弱窗外月光與高樓燈火補亮，避免被暗幕壓暗
    if (isNight && state.condition !== 'thunderstorm') {
      ctx.globalCompositeOperation = 'lighter'
      const windows = this.activeWindows()
      windows.forEach((win, winIdx) => {
        const mid = (win.a + win.b) / 2
        const center = win.axis === 'y' ? project(mid, 0, 25) : project(0, mid, 25)
        const cx = Math.round(center.x - office.minX)
        const cy = Math.round(center.y - office.minY)
        const rad = 26
        const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, rad)
        grad.addColorStop(0, 'rgba(92, 136, 214, 0.16)')
        grad.addColorStop(1, 'rgba(92, 136, 214, 0)')
        ctx.fillStyle = grad
        ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2)

        if (winIdx === 1 && state.condition === 'clear') {
          const g0 = win.a + 0.12
          const g1 = win.b - 0.12
          const mg = g0 + (g1 - g0) * 0.62
          const mp = win.axis === 'y' ? project(mg, 0, WIN_Z1 - 4) : project(0, mg, WIN_Z1 - 4)
          const mx = Math.round(mp.x - office.minX) - 2
          const my = Math.round(mp.y - office.minY) - 2
          ctx.fillStyle = 'rgba(255, 240, 166, 0.5)'
          ctx.fillRect(mx, my, 2, 4)
          ctx.fillRect(mx + 2, my + 3, 2, 1)
        }
      })
    }
    ctx.restore()
  }

  compose(): void {
    const { ctx, office } = this
    if (this.canvas.width !== office.width || this.canvas.height !== office.height) {
      this.canvas.width = office.width
      this.canvas.height = office.height
      ctx.imageSmoothingEnabled = false
      if (this.whiteboardRect) this.whiteboardQuad = this.computeWhiteboardQuad(this.whiteboardRect)
    }
    const weather = weatherService.getState()
    const nowSec = (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000

    ctx.clearRect(0, 0, office.width, office.height)
    ctx.drawImage(office.base, 0, 0)
    this.drawWindows(weather, nowSec)
    this.drawWallPosters()
    this.drawWallWhiteboard()

    // Selection ring goes on the floor, under everything standing on it.
    const sel = this.selectedId ? this.sim.chars.get(this.selectedId) : undefined
    if (sel) {
      const f = this.feet(sel)
      drawRing(ctx, f.x, f.y, '#fdfdfd')
    }

    const props = office.props
    const slots: Character[][] = Array.from({ length: props.length + 1 }, () => [])
    for (const ch of this.sim.chars.values()) slots[slotFor(props, ch)].push(ch)

    for (let i = 0; i <= props.length; i++) {
      slots[i].sort((a, b) => a.gx + a.gy - (b.gx + b.gy))
      for (const ch of slots[i]) this.drawChar(ch)
      if (i < props.length) {
        const prop = props[i]
        ctx.drawImage(prop.sprite, prop.sx, prop.sy)
        if (prop.dynamicParts?.length) this.drawDynamicParts(prop.dynamicParts, weather, nowSec)
      }
    }

    this.drawAmbientFilter(weather, nowSec)
    this.drawNightLights(weather, nowSec)

    // Overlays: zone plates, bubbles, name tags and confetti stay readable on top.
    for (const z of office.zones) {
      if (z.labelHidden || !z.label.trim()) continue
      const theme = ZONE_THEME_MAP.get(z.themeId) ?? CURATED_ZONE_THEMES[0]
      const lx = z.labelPos?.gx ?? z.x + 1.2
      const ly = z.labelPos?.gy ?? z.y + 0.9
      const p = project(lx, ly, 0)
      drawPlate(ctx, z.label, p.x - office.minX, p.y - office.minY, theme.accent)
    }
    for (const ch of this.sim.chars.values()) {
      const f = this.feet(ch)
      const top = f.y - (ch.pose === 'sit' ? 24 : 26) - this.lift(ch)
      // 白板領取氣泡（💡）優先顯示，其次為狀態情緒氣泡或新進嫩芽氣泡
      const kind: BubbleKind | null = ch.boardBubble ?? bubbleFor(ch.mood) ?? (ch.info.details && ch.age < 6 ? 'new' : null)
      if (kind) drawBubble(ctx, f.x, top, kind, ch.t)
      if (ch.mood === 'celebrate') drawConfetti(ctx, f.x, f.y - this.lift(ch), ch.t)
      drawTag(ctx, ch.info.name, f.x, f.y + 4, STATUS_COLOR[ch.info.status], ch.info.id === this.selectedId)
    }
  }

  /**
   * Where the message above a character's head is anchored, in world pixels: just above the icon
   * bubble when it has one, else just above the head.
   */
  noteAnchor(ch: Character): { x: number; y: number } {
    const f = this.feet(ch)
    const top = f.y - (ch.pose === 'sit' ? 24 : 26) - this.lift(ch)
    const bubble = ch.boardBubble ?? bubbleFor(ch.mood) ?? (ch.info.details && ch.age < 6 ? 'new' : null)
    return { x: f.x, y: top - (bubble ? 18 : 3) }
  }

  private lift(ch: Character): number {
    if (ch.info.status !== 'celebrating' || ch.seated || ch.mode === 'walking') return 0
    return Math.round(Math.abs(Math.sin(ch.t * 7)) * 5)
  }

  private drawChar(ch: Character): void {
    const f = this.feet(ch)
    drawCharacter(this.ctx, f.x, f.y, LOOKS[ch.lookId], {
      pose: ch.pose,
      view: ch.view,
      flip: ch.flip,
      t: ch.t,
      mood: ch.mood,
      lift: this.lift(ch)
    })
  }
}

/**
 * Index of the prop this character must be drawn *before* (props.length = in front of everything).
 * Seated characters sort by the chair's depth key; walkers go behind the first prop whose far
 * corner is beyond them on both axes.
 */
function slotFor(props: Prop[], ch: Character): number {
  if (ch.seated) {
    const k = ch.seatKey
    for (let i = 0; i < props.length; i++) if (props[i].key > k) return i
    return props.length
  }
  for (let i = 0; i < props.length; i++) {
    const r = props[i].rect
    if (ch.gx < r.gx + r.w && ch.gy < r.gy + r.d) return i
  }
  return props.length
}

// Composites one frame of the office: base layer + furniture sprites + characters, depth sorted.
// The result lives in `canvas` (office bitmap coordinates); the camera just blits it.

import { agentColor } from './board'
import type { BoardCard, BoardColumn } from './board'
import { bubbleFor, drawBubble, drawCharacter, drawConfetti, drawRing, drawTag, LOOKS, STATUS_COLOR } from './character'
import type { BubbleKind } from './character'
import { drawPixelText, drawPlate, fillWallY, project, shade, textWidth } from './gfx'
import { ROOMS } from './rooms'
import type { Character, Sim } from './sim'
import { WHITEBOARD_RECT } from './scene'
import type { Office, Prop } from './scene'

const WALL_COLS: BoardColumn[] = ['backlog', 'ready', 'working', 'review']
const WALL_COL_MARKERS = ['#3b82f6', '#e85d4a', '#16a34a', '#8b5cf6']
const MAX_PER_COL = 6 // 每欄 2x3 張小方塊便利貼
const MAX_WALL_NOTES = WALL_COLS.length * MAX_PER_COL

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
  private readonly whiteboardQuad: Array<{ x: number; y: number }>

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

    const { a, b, z0, z1 } = WHITEBOARD_RECT
    const corners = [project(a, 0, z1), project(b, 0, z1), project(b, 0, z0), project(a, 0, z0)]
    this.whiteboardQuad = corners.map((p) => ({ x: p.x - office.minX, y: p.y - office.minY }))
  }

  /** 測試點是否在 MEETING 房牆面白板命中區內（bitmap 座標）。 */
  hitTestWhiteboard(wx: number, wy: number): boolean {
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
    const { ctx, office } = this
    const { a, b, z0, z1 } = WHITEBOARD_RECT
    ctx.save()
    ctx.translate(-office.minX, -office.minY)

    // Hover 高光外框
    if (this.whiteboardHover) {
      fillWallY(ctx, 0, a - 0.08, b + 0.08, z0 - 0.8, z1 + 0.8, '#f0b35a')
      fillWallY(ctx, 0, a + 0.08, b - 0.08, z0 + 1.2, z1 - 1.2, '#f6f8fc')
      for (const frac of [0.25, 0.5, 0.75]) {
        const x = a + 0.14 + (b - a - 0.28) * frac
        fillWallY(ctx, 0, x, x + 0.04, 15.2, 29.8, '#dce2ee')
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
      fillWallY(ctx, 0, hx0, hx1, 29.0, 29.6, WALL_COL_MARKERS[ci])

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
        fillWallY(ctx, 0, gx0 + 0.03, gx1 + 0.03, noteBot - 0.35, noteTop - 0.35, 'rgba(20,24,33,0.2)')
        fillWallY(ctx, 0, gx0, gx1, noteBot, noteTop, colColor)
        fillWallY(ctx, 0, gx0, gx1, noteTop - 0.6, noteTop, shade(colColor, 0.84))
        // 待審核異常狀態小點（紅/黃）
        if (card.column === 'review' && (card.reviewStatus === 'blocked' || card.reviewStatus === 'waiting')) {
          const dotCol = card.reviewStatus === 'blocked' ? '#ef4444' : '#facc15'
          fillWallY(ctx, 0, gx1 - 0.12, gx1 - 0.02, noteTop - 1.2, noteTop - 0.3, dotCol)
        }
        if (card.orcaStatus) {
          const stateColor = card.orcaStatus === 'done' ? STATUS_COLOR.completed : STATUS_COLOR[card.orcaStatus]
          fillWallY(ctx, 0, gx0 + 0.03, gx0 + 0.13, noteBot + 0.25, noteBot + 0.95, stateColor)
        }
        drawn++
      })
    })

    const overflow = Math.max(0, active.length - drawn, active.length - MAX_WALL_NOTES)
    if (overflow > 0) {
      const label = `+${Math.min(overflow, 99)}`
      const anchor = project(b - 0.35, 0, z0 + 2.5)
      const tw = textWidth(label) + 4
      const lx = Math.round(anchor.x - tw)
      const ly = Math.round(anchor.y - 6)
      ctx.fillStyle = '#1d2230'
      ctx.fillRect(lx, ly, tw, 7)
      drawPixelText(ctx, label, lx + 2, ly + 1, '#ffd23f')
    }

    ctx.restore()
  }

  compose(): void {
    const { ctx, office } = this
    ctx.clearRect(0, 0, office.width, office.height)
    ctx.drawImage(office.base, 0, 0)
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
      if (i < props.length) ctx.drawImage(props[i].sprite, props[i].sx, props[i].sy)
    }

    // Overlays: room plates, bubbles, name tags and confetti stay readable on top.
    for (const r of ROOMS) {
      const p = project(r.label.gx, r.label.gy, 0)
      drawPlate(ctx, r.name, p.x - office.minX, p.y - office.minY, r.accent)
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

// Agent characters and their behaviour. The simulation only needs a list of agents with a visual
// status; where that status comes from (demo data now, Orca events in Phase 4) is not its concern.

import { rng } from './gfx'
import { LOOKS } from './character'
import type { BubbleKind, Mood, Pose, VisualStatus } from './character'
import { DESKS, onDesksChange } from './rooms'
import type { DeskSlot, Rotation } from './rooms'
import type { NavGrid, Pos } from './nav'

/** 依桌子旋轉方向計算入座切入點的位移（預設在座位 -y 側 1 格）。 */
function seatApproachOffset(rotation: Rotation = 0): Pos {
  switch (rotation) {
    case 1:
      return { gx: 1.0, gy: 0 }
    case 2:
      return { gx: 0, gy: 1.0 }
    case 3:
      return { gx: -1.0, gy: 0 }
    default:
      return { gx: 0, gy: -1.0 }
  }
}

function seatFacing(rotation: Rotation = 0): { view: 'front' | 'back'; flip: boolean } {
  switch (rotation) {
    case 1:
      return { view: 'back', flip: true }
    case 2:
      return { view: 'back', flip: false }
    case 3:
      return { view: 'front', flip: false }
    default:
      return { view: 'front', flip: true }
  }
}

function riseFacing(rotation: Rotation = 0): { view: 'front' | 'back'; flip: boolean } {
  switch (rotation) {
    case 1:
      return { view: 'front', flip: false }
    case 2:
      return { view: 'front', flip: true }
    case 3:
      return { view: 'back', flip: true }
    default:
      return { view: 'back', flip: false }
  }
}

export const WHITEBOARD_SPOT: Pos = { gx: 15.75, gy: 0.75 }

export interface BoardMission {
  kind: 'pickup' | 'review'
  cardId: string
  phase: 'to_board' | 'pause' | 'to_desk'
  pauseLeft: number
  onAtBoard?: () => void
  onSeated?: () => void
}

export type Mode = 'seated' | 'standing' | 'walking' | 'sitting' | 'rising'

/** Extra facts about a real Orca agent, shown on the profile card. */
export interface AgentDetails {
  /** Terminal the agent runs in, when Orca reports one. */
  terminalId: string | null
  /** Workspace the agent belongs to (id as the workspace list gives it), when known. */
  workspaceId: string | null
  workspaceName: string
  kind: string
  title: string
  task: string
  /** Orca's own state name, shown next to the illustrative one. */
  orcaState: string
  /** Epoch ms when Orca says this state began. */
  since: number
}

export interface AgentInfo {
  id: string
  name: string
  status: VisualStatus
  deskId: string
  details?: AgentDetails
}

const SPEED = 2.4 // tiles per second
const TRANSITION = 0.35 // seconds to sit down / stand up

export function wantsDesk(status: VisualStatus): boolean {
  return (
    status === 'working' ||
    status === 'thinking' ||
    status === 'waiting' ||
    status === 'blocked' ||
    status === 'completed' ||
    status === 'failed'
  )
}

export class Character {
  gx = 0
  gy = 0
  mode: Mode = 'standing'
  path: Pos[] = []
  target: 'desk' | 'spot' | 'board' | null = null
  spot = -1
  /** 白板領取/回報任務動畫狀態。 */
  boardMission: BoardMission | null = null
  /** 白板停留時顯示的臨時氣泡（例如 💡）。 */
  boardBubble: BubbleKind | null = null
  view: 'front' | 'back' = 'front'
  flip = false
  t = 0
  /** Seconds since this character appeared (for the "new agent" sprout bubble). */
  age = 0
  waitT = 0
  rerouted = false
  idleT = 0
  moveT = 0
  from: Pos = { gx: 0, gy: 0 }
  to: Pos = { gx: 0, gy: 0 }

  constructor(
    public info: AgentInfo,
    public lookId: number,
    public desk: DeskSlot
  ) {
    this.t = Math.random() * 10 // desynchronise idle animations
  }

  /** Depth key just after the chair, used while sitting down / seated / getting up. */
  get seatKey(): number {
    const rot = this.desk.rotation ?? 0
    if (rot === 0) return this.desk.gx + this.desk.gy + 1.7 + 0.005
    const base = this.desk.seat.gx + this.desk.seat.gy + 0.8 + 0.005
    if (rot === 2) {
      const deskKey = this.desk.gx + (this.desk.w ?? 2) + this.desk.gy + (this.desk.d ?? 1)
      return Math.max(base, deskKey + 0.005)
    }
    return base
  }

  get seated(): boolean {
    return this.mode === 'seated' || this.mode === 'sitting' || this.mode === 'rising'
  }

  get pose(): Pose {
    if (this.mode === 'walking') return 'walk'
    if (this.mode === 'seated' || this.mode === 'sitting') return 'sit'
    return 'stand'
  }

  get mood(): Mood {
    switch (this.info.status) {
      case 'thinking':
        return 'think'
      case 'waiting':
        return 'wait'
      case 'blocked':
        return 'blocked'
      case 'completed':
        return 'done'
      case 'failed':
        return 'fail'
      case 'celebrating':
        return 'celebrate'
      default:
        return 'none'
    }
  }
}

export class Sim {
  readonly chars = new Map<string, Character>()
  private spotOwner: Array<string | null>
  private spots: Pos[]
  private rawHangouts: Pos[]
  private whiteboardSpot: Pos | null = WHITEBOARD_SPOT
  private readonly rand: () => number
  private unsubDesks: (() => void) | null = null

  constructor(
    private nav: NavGrid,
    private desks: DeskSlot[],
    hangouts: Pos[],
    seed = 7
  ) {
    this.rand = rng(seed)
    this.rawHangouts = hangouts.map((h) => ({ ...h }))
    this.spots = hangouts.map((h) => nav.nearestFree(h.gx, h.gy) ?? h)
    this.spotOwner = this.spots.map(() => null)
    if (desks === DESKS) {
      this.unsubDesks = onDesksChange(() => this.syncDesks())
    }
  }

  dispose(): void {
    this.unsubDesks?.()
    this.unsubDesks = null
  }

  get deskCount(): number {
    return this.desks.length
  }

  /** 動態更新白板站點（null 表示場上無白板）。 */
  setWhiteboardSpot(pos: Pos | null): void {
    this.whiteboardSpot = pos ? { ...pos } : null
  }

  /** 動態更新互動/閒置站點（依場上互動家具計算）。 */
  setHangouts(hangouts: Pos[]): void {
    this.rawHangouts = hangouts.map((h) => ({ ...h }))
    this.spots = hangouts.map((h) => this.nav.nearestFree(h.gx, h.gy) ?? h)
    this.spotOwner = this.spots.map(() => null)
    for (const ch of this.chars.values()) {
      if (ch.spot >= this.spots.length) ch.spot = -1
    }
  }

  /** 若場上家具覆蓋到角色所在格，自動推移至鄰近可行走空格。 */
  relocateBlockedCharacters(): void {
    for (const ch of this.chars.values()) {
      if (ch.seated || ch.mode === 'sitting' || ch.mode === 'rising') continue
      if (this.nav.isFreeAt(ch.gx, ch.gy)) continue
      const safe = this.nav.nearestFree(ch.gx, ch.gy)
      if (safe) {
        ch.gx = safe.gx
        ch.gy = safe.gy
      }
      if (ch.mode === 'walking') {
        ch.mode = 'standing'
        ch.path = []
      }
    }
  }

  /** 更新尋路網格，並重新對齊閒置點與受阻的行走路徑。 */
  setNav(nav: NavGrid): void {
    this.nav = nav
    this.spots = this.rawHangouts.map((h) => nav.nearestFree(h.gx, h.gy) ?? h)
    this.relocateBlockedCharacters()
    for (const ch of this.chars.values()) {
      if (ch.mode !== 'walking') continue
      if (ch.target === 'desk') this.goToDesk(ch)
      else if (ch.target === 'board') this.walkToWhiteboard(ch)
      else if (ch.target === 'spot') this.goToSpot(ch)
    }
  }

  /** 原地更新既有 DESKS 陣列後，同步所有角色的桌位與人數上限。 */
  syncDesks(): void {
    this.setDesks(this.desks)
  }

  /** 更新可用桌位清單：保留既有桌位並對齊移動/旋轉後的座位，移除超出上限且無桌可坐的角色。 */
  setDesks(desks: DeskSlot[]): void {
    if (desks !== this.desks) {
      this.dispose()
      this.desks = desks
      if (desks === DESKS) {
        this.unsubDesks = onDesksChange(() => this.syncDesks())
      }
    }
    const byId = new Map(desks.map((d) => [d.id, d]))
    const claimed = new Set<string>()
    const displaced: Character[] = []

    for (const ch of this.chars.values()) {
      const next = byId.get(ch.desk.id)
      if (next && !claimed.has(next.id)) {
        claimed.add(next.id)
        this.rebindDesk(ch, next)
      } else {
        displaced.push(ch)
      }
    }

    const free = desks.filter((d) => !claimed.has(d.id))
    let fi = 0
    for (const ch of displaced) {
      const fallback = free[fi++]
      if (!fallback) {
        this.remove(ch.info.id)
        continue
      }
      ch.info = { ...ch.info, deskId: fallback.id }
      this.rebindDesk(ch, fallback)
    }
  }

  private rebindDesk(ch: Character, next: DeskSlot): void {
    const prev = ch.desk
    ch.desk = next
    const moved =
      prev.seat.gx !== next.seat.gx || prev.seat.gy !== next.seat.gy || (prev.rotation ?? 0) !== (next.rotation ?? 0)
    if (!moved) return
    if (ch.mode === 'seated') {
      this.seat(ch)
    } else if (ch.mode === 'sitting') {
      ch.to = next.seat
      const facing = seatFacing(next.rotation)
      ch.view = facing.view
      ch.flip = facing.flip
    } else if (ch.mode === 'walking' && ch.target === 'desk') {
      this.goToDesk(ch)
    }
  }

  /** Add or update an agent. New agents appear instantly where their status says they should be. */
  upsert(info: AgentInfo, lookId?: number): Character | null {
    const existing = this.chars.get(info.id)
    if (existing) {
      existing.info = info
      if (existing.desk.id !== info.deskId) {
        const nextDesk = this.desks.find((d) => d.id === info.deskId)
        if (nextDesk) this.rebindDesk(existing, nextDesk)
      }
      return existing
    }
    const desk = this.desks.find((d) => d.id === info.deskId)
    if (!desk) return null
    const used = new Set([...this.chars.values()].map((c) => c.lookId))
    const free = LOOKS.findIndex((_, i) => !used.has(i))
    const ch = new Character(info, lookId ?? (free >= 0 ? free : this.chars.size % LOOKS.length), desk)
    this.chars.set(info.id, ch)
    if (wantsDesk(info.status)) {
      this.seat(ch)
    } else {
      const spot = this.pickSpot(ch)
      const p = spot >= 0 ? this.spots[spot] : this.approachFor(desk)
      ch.gx = p.gx
      ch.gy = p.gy
      ch.mode = 'standing'
      ch.idleT = 2 + this.rand() * 6
    }
    return ch
  }

  remove(id: string): void {
    const ch = this.chars.get(id)
    if (!ch) return
    this.releaseSpot(ch)
    this.chars.delete(id)
  }

  /**
   * 將原本坐在座位上的臨時小人原地無縫交接給真實啟動的 Agent：
   * 保留座標、姿勢、外型與座位，避免啟動後起身離座再重坐回去。
   */
  adopt(oldId: string, newInfo: AgentInfo): Character | null {
    const old = this.chars.get(oldId)
    if (!old) return null
    if (this.chars.has(newInfo.id) && newInfo.id !== oldId) {
      this.remove(oldId)
      return this.upsert(newInfo)
    }
    this.chars.delete(oldId)
    if (old.spot >= 0 && this.spotOwner[old.spot] === oldId) {
      this.spotOwner[old.spot] = newInfo.id
    }
    old.info = newInfo
    this.chars.set(newInfo.id, old)
    return old
  }

  clear(): void {
    this.chars.clear()
    this.spotOwner.fill(null)
  }

  setStatus(id: string, status: VisualStatus): void {
    const ch = this.chars.get(id)
    if (ch) ch.info = { ...ch.info, status }
  }

  /** Give an agent a different look; if another agent has it, they swap so looks stay unique. */
  setLook(id: string, lookId: number): void {
    const ch = this.chars.get(id)
    if (!ch) return
    const next = ((lookId % LOOKS.length) + LOOKS.length) % LOOKS.length
    for (const other of this.chars.values()) {
      if (other !== ch && other.lookId === next) other.lookId = ch.lookId
    }
    ch.lookId = next
  }

  /** 指派小人走到牆面白板站位格 (15.75, 0.75) 停留，完成領取任務或移入待審核。 */
  sendToWhiteboard(
    id: string,
    mission: Omit<BoardMission, 'phase' | 'pauseLeft'>,
    pauseSec = 1.5
  ): boolean {
    const ch = this.chars.get(id)
    if (!ch) return false
    ch.boardBubble = null
    ch.boardMission = { ...mission, phase: 'to_board', pauseLeft: pauseSec }
    if (ch.mode === 'seated' || ch.mode === 'sitting') {
      this.beginRise(ch)
    } else if (ch.mode !== 'rising') {
      this.walkToWhiteboard(ch)
    }
    return true
  }

  update(dt: number): void {
    for (const ch of this.chars.values()) this.step(ch, dt)
  }

  // --- behaviour -----------------------------------------------------------------------------

  private step(ch: Character, dt: number): void {
    ch.t += dt
    ch.age += dt
    const status = ch.info.status
    const mission = ch.boardMission
    switch (ch.mode) {
      case 'seated':
        if (mission?.phase === 'to_board') this.beginRise(ch)
        else if (!mission && status === 'idle') this.beginRise(ch)
        break
      case 'standing':
        if (mission) {
          if (mission.phase === 'to_board') {
            this.walkToWhiteboard(ch)
          } else if (mission.phase === 'pause') {
            mission.pauseLeft -= dt
            if (mission.pauseLeft <= 0) {
              ch.boardBubble = null
              mission.onAtBoard?.()
              if (mission.kind === 'pickup') {
                mission.phase = 'to_desk'
                this.goToDesk(ch)
              } else {
                ch.boardMission = null
              }
            }
          } else if (mission.phase === 'to_desk') {
            this.goToDesk(ch)
          }
        } else if (wantsDesk(status)) {
          this.goToDesk(ch)
        } else if (status === 'idle') {
          ch.idleT -= dt
          if (ch.spot < 0 || ch.idleT <= 0) this.goToSpot(ch)
        }
        break
      case 'walking':
        if (mission) {
          this.walk(ch, dt)
        } else if (ch.target === 'spot' && wantsDesk(status)) {
          this.goToDesk(ch)
        } else if (ch.target === 'desk' && status === 'idle') {
          this.goToSpot(ch)
        } else {
          this.walk(ch, dt)
        }
        break
      case 'sitting':
      case 'rising': {
        ch.moveT += dt
        const k = Math.min(1, ch.moveT / TRANSITION)
        ch.gx = ch.from.gx + (ch.to.gx - ch.from.gx) * k
        ch.gy = ch.from.gy + (ch.to.gy - ch.from.gy) * k
        if (k >= 1) {
          if (ch.mode === 'sitting') {
            ch.mode = 'seated'
            if (ch.boardMission?.phase === 'to_desk') {
              const cb = ch.boardMission.onSeated
              ch.boardMission = null
              cb?.()
            }
          } else {
            ch.mode = 'standing'
            ch.idleT = 0.4
            if (ch.boardMission?.phase === 'to_board') {
              this.walkToWhiteboard(ch)
            }
          }
        }
        break
      }
    }
  }

  private walkToWhiteboard(ch: Character): void {
    this.releaseSpot(ch)
    if (!this.whiteboardSpot) {
      this.arriveBoard(ch)
      return
    }
    const goal = this.nav.nearestFree(this.whiteboardSpot.gx, this.whiteboardSpot.gy) ?? this.whiteboardSpot
    const path = this.nav.findPath(ch, goal)
    if (!path) {
      this.arriveBoard(ch)
      return
    }
    ch.path = path
    ch.target = 'board'
    ch.mode = 'walking'
    if (!path.length) this.arriveBoard(ch)
  }

  private arriveBoard(ch: Character): void {
    ch.mode = 'standing'
    ch.target = null
    ch.path = []
    ch.view = 'back'
    ch.flip = false
    if (ch.boardMission) {
      ch.boardMission.phase = 'pause'
      if (ch.boardMission.kind === 'pickup') ch.boardBubble = 'idea'
    }
  }

  private seat(ch: Character): void {
    const facing = seatFacing(ch.desk.rotation)
    ch.gx = ch.desk.seat.gx
    ch.gy = ch.desk.seat.gy
    ch.mode = 'seated'
    ch.view = facing.view
    ch.flip = facing.flip
    ch.target = null
  }

  private approachFor(desk: DeskSlot): Pos {
    const off = seatApproachOffset(desk.rotation)
    return this.nav.nearestFree(desk.seat.gx + off.gx, desk.seat.gy + off.gy) ?? desk.seat
  }

  private approach(ch: Character): Pos {
    return this.approachFor(ch.desk)
  }

  private goToDesk(ch: Character): void {
    this.releaseSpot(ch)
    const path = this.nav.findPath(ch, this.approach(ch))
    if (!path) {
      this.seat(ch) // unreachable: never leave an agent stranded
      if (ch.boardMission?.phase === 'to_desk') {
        const cb = ch.boardMission.onSeated
        ch.boardMission = null
        cb?.()
      }
      return
    }
    ch.path = path
    ch.target = 'desk'
    ch.mode = 'walking'
    if (!path.length) this.arrive(ch)
  }

  private goToSpot(ch: Character): void {
    this.releaseSpot(ch)
    const spot = this.pickSpot(ch)
    if (spot < 0) {
      // 場上無對應互動家具時，於可行走空格隨機散步或原地進入 Idle
      const wander = this.nav.randomFree(this.rand)
      if (wander) {
        const path = this.nav.findPath(ch, wander)
        if (path && path.length > 0) {
          ch.path = path
          ch.target = 'spot'
          ch.mode = 'walking'
          return
        }
      }
      ch.mode = 'standing'
      ch.idleT = 3
      return
    }
    const path = this.nav.findPath(ch, this.spots[spot])
    if (!path) {
      this.releaseSpot(ch)
      ch.mode = 'standing'
      ch.idleT = 3
      return
    }
    ch.path = path
    ch.target = 'spot'
    ch.mode = 'walking'
    if (!path.length) this.arrive(ch)
  }

  private beginRise(ch: Character): void {
    const exit = this.approach(ch)
    // Stay in the chair while someone is walking through the spot we would step into.
    for (const o of this.chars.values()) {
      if (o !== ch && !o.seated && Math.hypot(o.gx - exit.gx, o.gy - exit.gy) < 0.8) return
    }
    const facing = riseFacing(ch.desk.rotation)
    ch.from = { gx: ch.gx, gy: ch.gy }
    ch.to = exit
    ch.moveT = 0
    ch.mode = 'rising'
    ch.view = facing.view
    ch.flip = facing.flip
  }

  private arrive(ch: Character): void {
    if (ch.target === 'board') {
      this.arriveBoard(ch)
      return
    }
    if (ch.target === 'desk') {
      const facing = seatFacing(ch.desk.rotation)
      ch.from = { gx: ch.gx, gy: ch.gy }
      ch.to = ch.desk.seat
      ch.moveT = 0
      ch.mode = 'sitting'
      ch.view = facing.view
      ch.flip = facing.flip
    } else {
      ch.mode = 'standing'
      ch.idleT = 6 + this.rand() * 8
      ch.view = 'front'
    }
    ch.target = null
    ch.path = []
  }

  private walk(ch: Character, dt: number): void {
    let remaining = SPEED * dt
    while (remaining > 0 && ch.path.length) {
      const next = ch.path[0]
      const dx = next.gx - ch.gx
      const dy = next.gy - ch.gy
      const dist = Math.hypot(dx, dy)
      if (dist < 1e-6) {
        ch.path.shift()
        continue
      }
      const step = Math.min(remaining, dist)
      const nx = ch.gx + (dx / dist) * step
      const ny = ch.gy + (dy / dist) * step
      if (this.blockedByOther(ch, nx, ny)) {
        ch.waitT += dt
        if (ch.waitT > 0.25 && !ch.rerouted) {
          // Try to go around whoever is in the way (e.g. use the other lane of an aisle).
          ch.rerouted = true
          const goal = ch.path[ch.path.length - 1]
          const others = [...this.chars.values()].filter((o) => o !== ch && !o.seated)
          const alt = this.nav.findPath(ch, goal, others)
          if (alt && alt.length) ch.path = alt
          return
        }
        if (ch.waitT < 1.6) return // otherwise wait for them to pass, and only then push through
      } else {
        ch.waitT = 0
        ch.rerouted = false
      }
      ch.gx = nx
      ch.gy = ny
      remaining -= step
      // isometric facing: screen dx = dgx - dgy, screen dy = dgx + dgy
      const sdx = dx - dy
      const sdy = dx + dy
      ch.view = sdy < -1e-6 ? 'back' : 'front'
      if (Math.abs(sdx) > 1e-6) ch.flip = sdx < 0
      if (step >= dist - 1e-6) ch.path.shift()
    }
    if (!ch.path.length) this.arrive(ch)
  }

  private blockedByOther(ch: Character, nx: number, ny: number): boolean {
    for (const o of this.chars.values()) {
      if (o === ch || o.seated) continue
      const dNew = Math.hypot(o.gx - nx, o.gy - ny)
      if (dNew < 0.5 && dNew < Math.hypot(o.gx - ch.gx, o.gy - ch.gy)) return true
    }
    return false
  }

  private pickSpot(ch: Character): number {
    const free: number[] = []
    this.spotOwner.forEach((owner, i) => {
      if (owner === null) free.push(i)
    })
    if (!free.length) return -1
    const i = free[Math.floor(this.rand() * free.length)]
    this.spotOwner[i] = ch.info.id
    ch.spot = i
    return i
  }

  private releaseSpot(ch: Character): void {
    if (ch.spot >= 0 && this.spotOwner[ch.spot] === ch.info.id) this.spotOwner[ch.spot] = null
    ch.spot = -1
  }
}

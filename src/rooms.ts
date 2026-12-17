// 辦公室格局資料與動態桌位計算。網格單位為 tile，預設尺寸為 GRID_W x GRID_H。
// 由 layout.ts 的 OfficeLayout 與 catalog.ts 的 FurnitureDef 驅動 DESKS 與內建配置。

import type { BoxPart, FurnitureDef } from './catalog'
import { DEFAULT_LAYOUT, rotateBox, rotateSeatOffset } from './layout'
import type { OfficeLayout, PlacedFurniture } from './layout'

export const GRID_W = 20
export const GRID_H = 14
export const WALL_H = 40
export const PARTITION_H = 14

export type Rotation = PlacedFurniture['rotation']
export type FurnitureCatalog = readonly FurnitureDef[] | ReadonlyMap<string, FurnitureDef> | Readonly<Record<string, FurnitureDef>>

export type RoomId = 'dev' | 'meeting' | 'server' | 'lounge' | 'pantry'

export interface Room {
  id: RoomId
  name: string
  x0: number
  y0: number
  x1: number
  y1: number
  floorA: string
  floorB: string
  accent: string
  /** 房間名牌浮動位置（網格座標，地板高度）。 */
  label: { gx: number; gy: number }
}

export const ROOMS: Room[] = [
  { id: 'dev', name: 'DEV ROOM', x0: 0, y0: 0, x1: 11, y1: 8, floorA: '#b98d5c', floorB: '#ae8454', accent: '#f0b35a', label: { gx: 3.2, gy: 7.15 } },
  { id: 'meeting', name: 'MEETING', x0: 11, y0: 0, x1: 20, y1: 8, floorA: '#4d8a92', floorB: '#468189', accent: '#6fd3de', label: { gx: 12.6, gy: 6.9 } },
  { id: 'server', name: 'SERVER', x0: 0, y0: 8, x1: 6, y1: 14, floorA: '#3a4152', floorB: '#343a4a', accent: '#7be08a', label: { gx: 3, gy: 13.1 } },
  { id: 'lounge', name: 'LOUNGE', x0: 6, y0: 8, x1: 16, y1: 14, floorA: '#6c5d93', floorB: '#645689', accent: '#c9a2ff', label: { gx: 11, gy: 13.3 } },
  { id: 'pantry', name: 'PANTRY', x0: 16, y0: 8, x1: 20, y1: 14, floorA: '#cdd1da', floorB: '#c3c8d2', accent: '#ffd36b', label: { gx: 18, gy: 13.3 } }
]

export function roomAt(gx: number, gy: number): Room {
  for (const r of ROOMS) {
    if (gx >= r.x0 && gx < r.x1 && gy >= r.y0 && gy < r.y1) return r
  }
  return ROOMS[0]
}

export interface DeskSlot {
  id: string
  roomId: RoomId
  /** 桌子左上角（網格座標）。 */
  gx: number
  gy: number
  /** 旋轉後的佔地寬度與深度（網格座標）。 */
  w?: number
  d?: number
  /** 順時針 90 度旋轉次數（0..3）。 */
  rotation?: Rotation
  /** 角色坐下位置（網格座標，已套用旋轉後的 seatOffset）。 */
  seat: { gx: number; gy: number }
}

/** 計算旋轉後的佔地尺寸。 */
export function rotatedFootprint(w: number, d: number, rotation: Rotation): { w: number; d: number } {
  return rotation % 2 === 0 ? { w, d } : { w: d, d: w }
}

/** 依順時針 90 度次數重複呼叫 rotateBox。 */
export function rotateBoxBy(box: BoxPart, footprintW: number, footprintD: number, rotation: Rotation): BoxPart {
  let cur = box
  let w = footprintW
  let d = footprintD
  for (let i = 0; i < rotation; i++) {
    cur = rotateBox(cur, w, d)
    ;[w, d] = [d, w]
  }
  return cur
}

/** 依順時針 90 度次數重複呼叫 rotateSeatOffset。 */
export function rotateSeatOffsetBy(
  offset: NonNullable<FurnitureDef['seatOffset']>,
  footprintW: number,
  footprintD: number,
  rotation: Rotation
): NonNullable<FurnitureDef['seatOffset']> {
  let cur = offset
  let w = footprintW
  let d = footprintD
  for (let i = 0; i < rotation; i++) {
    cur = rotateSeatOffset(cur, w, d)
    ;[w, d] = [d, w]
  }
  return cur
}

/** 從陣列、Map 或字典型錄中查詢家具定義。 */
export function resolveFurniture(catalog: FurnitureCatalog, id: string): FurnitureDef | undefined {
  if (catalog instanceof Map) return catalog.get(id)
  if (Array.isArray(catalog)) return catalog.find((item) => item.id === id)
  return (catalog as Readonly<Record<string, FurnitureDef>>)[id]
}

// --- 內建家具型錄與預設配置 ------------------------------------------------------------------

const DESK_BOXES: BoxPart[] = [
  { x: 0.2, y: 0.05, z: 2.5, w: 1.6, d: 0.1, h: 4.5, color: '#8a5f3a' }, // 擋板
  { x: 0.05, y: 0.05, z: 0, w: 0.2, d: 0.9, h: 7, color: '#8a5f3a' }, // 左側板
  { x: 1.75, y: 0.05, z: 0, w: 0.2, d: 0.9, h: 7, color: '#8a5f3a' }, // 右側板
  { x: 0, y: 0, z: 7, w: 2, d: 1, h: 2, color: '#d0a36b' }, // 桌面
  { x: 0.5, y: 0.4, z: 9, w: 0.35, d: 0.3, h: 1, color: '#2b2f3a' }, // 螢幕底座
  { x: 0.15, y: 0.35, z: 10, w: 1.0, d: 0.14, h: 7, color: '#2b2f3a' }, // 螢幕外框
  { x: 0.3, y: 0.68, z: 9, w: 0.8, d: 0.22, h: 0.6, color: '#e6e9f0' }, // 鍵盤
  { x: 1.15, y: 0.7, z: 9, w: 0.16, d: 0.16, h: 0.7, color: '#e6e9f0' }, // 滑鼠
  { x: 1.65, y: 0.55, z: 9, w: 0.2, d: 0.2, h: 1.6, color: '#e8eef5' }, // 馬克杯
  { x: 1.25, y: 0.2, z: 9, w: 0.4, d: 0.32, h: 0.5, color: '#f4f6fa' } // 筆記本
]

function makeChairDef(id: string, name: string, color: string): FurnitureDef {
  return {
    id,
    name,
    category: 'seating',
    w: 0.8,
    d: 0.8,
    boxes: [
      { x: 0, y: -0.02, z: 6, w: 0.8, d: 0.14, h: 9, color },
      { x: 0.3, y: 0.3, z: 0, w: 0.2, d: 0.2, h: 5, color: '#2b2f3a' },
      { x: 0, y: 0, z: 5, w: 0.8, d: 0.8, h: 1.6, color }
    ]
  }
}

function makeSofaDef(id: string, name: string, w: number, color: string): FurnitureDef {
  return {
    id,
    name,
    category: 'seating',
    w,
    d: 1.15,
    boxes: [
      { x: 0, y: 0, z: 0, w, d: 0.35, h: 13, color },
      { x: 0.3, y: 0.35, z: 0, w: w - 0.6, d: 0.8, h: 6, color },
      { x: 0, y: 0.35, z: 0, w: 0.3, d: 0.8, h: 9, color },
      { x: w - 0.3, y: 0.35, z: 0, w: 0.3, d: 0.8, h: 9, color }
    ]
  }
}

function makeStoolDef(id: string, name: string, color: string): FurnitureDef {
  return {
    id,
    name,
    category: 'seating',
    w: 0.55,
    d: 0.55,
    boxes: [
      { x: 0.18, y: 0.18, z: 0, w: 0.2, d: 0.2, h: 4, color: '#4a4f5c' },
      { x: 0, y: 0, z: 4, w: 0.55, d: 0.55, h: 1.4, color }
    ]
  }
}

/** 預設辦公室所使用的內建家具型錄（純 BoxPart 定義）。 */
export const BUILTIN_CATALOG: FurnitureDef[] = [
  {
    id: 'desk',
    name: 'Desk',
    category: 'desk',
    w: 2,
    d: 1,
    seatOffset: { x: 1.4, y: -0.5 },
    boxes: DESK_BOXES
  },
  {
    id: 'desk-console',
    name: 'Console Desk',
    category: 'desk',
    w: 2,
    d: 1,
    boxes: DESK_BOXES
  },
  makeChairDef('chair-coral', 'Chair (Coral)', '#e86d5a'),
  makeChairDef('chair-blue', 'Chair (Blue)', '#4f8fe0'),
  makeChairDef('chair-green', 'Chair (Green)', '#6bbf6f'),
  makeChairDef('chair-purple', 'Chair (Purple)', '#b07be0'),
  makeChairDef('chair-amber', 'Chair (Amber)', '#f0b35a'),
  makeChairDef('chair-teal', 'Chair (Teal)', '#4cc3c9'),
  makeChairDef('chair-mint', 'Chair (Mint)', '#7be08a'),
  {
    id: 'plant',
    name: 'Plant',
    category: 'decor',
    w: 0.84,
    d: 0.84,
    boxes: [
      { x: 0.12, y: 0.12, z: 0, w: 0.6, d: 0.6, h: 4.5, color: '#b5654a' },
      { x: 0.17, y: 0.17, z: 4.5, w: 0.5, d: 0.5, h: 5, color: '#3f9a4f' },
      { x: 0, y: 0, z: 8.5, w: 0.84, d: 0.84, h: 6, color: '#4fb35e' },
      { x: 0.16, y: 0.16, z: 14.5, w: 0.52, d: 0.52, h: 4, color: '#6bd07a' }
    ]
  },
  {
    id: 'bookshelf',
    name: 'Bookshelf',
    category: 'storage',
    w: 0.8,
    d: 2.2,
    boxes: [{ x: 0, y: 0, z: 0, w: 0.8, d: 2.2, h: 32, color: '#7a5230' }]
  },
  {
    id: 'rack',
    name: 'Server Rack',
    category: 'tech',
    w: 0.9,
    d: 1.1,
    boxes: [{ x: 0, y: 0, z: 0, w: 0.9, d: 1.1, h: 36, color: '#313744' }]
  },
  makeSofaDef('sofa-wide', 'Sofa (Wide)', 3.2, '#e0735c'),
  makeSofaDef('sofa-single', 'Sofa (Single)', 1.5, '#4f8fe0'),
  {
    id: 'coffee-table',
    name: 'Coffee Table',
    category: 'table',
    w: 1.4,
    d: 0.8,
    boxes: [{ x: 0, y: 0, z: 0, w: 1.4, d: 0.8, h: 3.5, color: '#d9c9a8' }]
  },
  {
    id: 'pool-table',
    name: 'Pool Table',
    category: 'lounge',
    w: 3.2,
    d: 1.8,
    boxes: [
      { x: 0.15, y: 0.15, z: 0, w: 2.9, d: 1.5, h: 5, color: '#3f2a1a' },
      { x: 0, y: 0, z: 5, w: 3.2, d: 1.8, h: 2.5, color: '#6a4429' }
    ]
  },
  {
    id: 'meeting-table',
    name: 'Meeting Table',
    category: 'table',
    w: 5,
    d: 2.2,
    boxes: [
      { x: 0.4, y: 0.5, z: 0, w: 0.4, d: 1.2, h: 6, color: '#4a4f5c' },
      { x: 4.2, y: 0.5, z: 0, w: 0.4, d: 1.2, h: 6, color: '#4a4f5c' },
      { x: 0, y: 0, z: 6, w: 5, d: 2.2, h: 2, color: '#ece6d9' },
      ...[0.8, 2.3, 3.8].flatMap((x): BoxPart[] => [
        { x, y: 0.55, z: 8, w: 0.7, d: 0.5, h: 0.5, color: '#aab2c2' },
        { x, y: 0.5, z: 8.5, w: 0.7, d: 0.06, h: 3.2, color: '#2b2f3a' }
      ]),
      { x: 2.2, y: 1.5, z: 8, w: 0.5, d: 0.5, h: 0.8, color: '#2b2f3a' }
    ]
  },
  {
    id: 'table-square',
    name: 'Square Table',
    category: 'table',
    w: 1.6,
    d: 1.6,
    boxes: [
      { x: 0.65, y: 0.65, z: 0, w: 0.3, d: 0.3, h: 5.5, color: '#4a4f5c' },
      { x: 0, y: 0, z: 5.5, w: 1.6, d: 1.6, h: 1.5, color: '#f0e4c8' }
    ]
  },
  makeStoolDef('stool-coral', 'Stool (Coral)', '#ff7a59'),
  makeStoolDef('stool-cyan', 'Stool (Cyan)', '#5bc0de'),
  makeStoolDef('stool-amber', 'Stool (Amber)', '#f0b35a'),
  {
    id: 'counter',
    name: 'Counter',
    category: 'pantry',
    w: 1.4,
    d: 0.9,
    boxes: [
      { x: 0, y: 0, z: 0, w: 1.4, d: 0.9, h: 10, color: '#8a93a8' },
      { x: -0.03, y: -0.03, z: 10, w: 1.46, d: 0.96, h: 1.2, color: '#e8ebf2' },
      { x: 0.2, y: 0.15, z: 11.2, w: 0.65, d: 0.6, h: 8, color: '#3a3f4c' },
      { x: 0.38, y: 0.3, z: 11.2, w: 0.25, d: 0.25, h: 2.2, color: '#f4f6fa' },
      { x: 0.85, y: 0.3, z: 11.2, w: 0.3, d: 0.3, h: 2, color: '#5bc0de' }
    ]
  },
  {
    id: 'fridge',
    name: 'Fridge',
    category: 'pantry',
    w: 0.9,
    d: 0.9,
    boxes: [{ x: 0, y: 0, z: 0, w: 0.9, d: 0.9, h: 36, color: '#d8dee9' }]
  }
]

const DESK_COLS = [1.5, 4.9, 8.3]
const DESK_ROWS = [2.5, 5.5]
const DESK_CHAIR_IDS = ['chair-coral', 'chair-blue', 'chair-green', 'chair-purple', 'chair-amber', 'chair-teal']

function place(id: string, furnitureId: string, x: number, y: number, rotation: Rotation = 0): PlacedFurniture {
  return { id, furnitureId, x, y, rotation }
}

/** 對應原始辦公室畫面的預設 OfficeLayout。 */
export const DEFAULT_OFFICE_LAYOUT: OfficeLayout = {
  w: GRID_W,
  d: GRID_H,
  furniture: [
    ...DESK_ROWS.flatMap((gy, r) =>
      DESK_COLS.flatMap((gx, c) => {
        const idx = r * DESK_COLS.length + c
        const num = String(idx + 1).padStart(2, '0')
        return [
          place(`desk-${num}`, 'desk', gx, gy),
          place(`desk-chair-${num}`, DESK_CHAIR_IDS[idx % DESK_CHAIR_IDS.length], gx + 1.0, gy - 0.9)
        ]
      })
    ),
    place('dev-bookshelf', 'bookshelf', 0.1, 1.0),
    place('dev-plant-1', 'plant', 0.45 - 0.12, 3.2 - 0.12),
    place('dev-plant-2', 'plant', 10.0 - 0.12, 0.5 - 0.12),
    place('dev-plant-3', 'plant', 0.4 - 0.12, 7.0 - 0.12),

    place('meeting-table-1', 'meeting-table', 13.2, 2.4),
    ...[14.0, 15.5, 17.0].flatMap((gx, i) => [
      place(`meeting-chair-top-${i + 1}`, 'chair-blue', gx, 1.35, 0),
      place(`meeting-chair-bot-${i + 1}`, 'chair-blue', gx, 4.75, 2)
    ]),
    place('meeting-plant-1', 'plant', 18.9 - 0.12, 0.6 - 0.12),
    place('meeting-plant-2', 'plant', 11.6 - 0.12, 6.9 - 0.12),

    ...[9.0, 10.3, 11.6, 12.9].map((gy, i) => place(`server-rack-${i + 1}`, 'rack', 0.1, gy)),
    place('server-desk', 'desk-console', 3.0, 12.4),
    place('server-chair', 'chair-mint', 4.0, 11.5),

    place('lounge-sofa-1', 'sofa-wide', 7.2, 8.4),
    place('lounge-coffee-table', 'coffee-table', 8.6, 10.5),
    place('lounge-pool-table', 'pool-table', 11.6, 10.6),
    place('lounge-sofa-2', 'sofa-single', 12.4, 8.4),
    place('lounge-plant-1', 'plant', 6.4 - 0.12, 13.0 - 0.12),
    place('lounge-plant-2', 'plant', 15.2 - 0.12, 13.1 - 0.12),

    place('pantry-fridge', 'fridge', 16.3, 8.35),
    place('pantry-counter', 'counter', 17.35, 8.35),
    place('pantry-table', 'table-square', 17.3, 11.0),
    place('pantry-stool-1', 'stool-coral', 16.5, 11.5),
    place('pantry-stool-2', 'stool-cyan', 19.0, 11.4),
    place('pantry-stool-3', 'stool-amber', 17.9, 12.9),
    place('pantry-plant-1', 'plant', 19.2 - 0.12, 13.0 - 0.12)
  ]
}

/** 取得預設配置；若 layout.ts 的 DEFAULT_LAYOUT 已填入且可由 catalog 解析，則優先採用。 */
export function resolveDefaultLayout(catalog: FurnitureCatalog = BUILTIN_CATALOG): OfficeLayout {
  if (DEFAULT_LAYOUT.furniture.length > 0 && DEFAULT_LAYOUT.furniture.some((item) => resolveFurniture(catalog, item.furnitureId))) {
    return DEFAULT_LAYOUT
  }
  return DEFAULT_OFFICE_LAYOUT
}

// --- 動態 DESKS 計算與同步 -------------------------------------------------------------------

/** 從 OfficeLayout 與家具型錄計算所有具 seatOffset 或 work 互動的桌位（含旋轉後座位座標）。 */
export function computeDesks(layout: OfficeLayout, catalog: FurnitureCatalog = BUILTIN_CATALOG): DeskSlot[] {
  const desks: DeskSlot[] = []
  for (const placed of layout.furniture) {
    const def = resolveFurniture(catalog, placed.furnitureId)
    if (!def) continue
    const rawSeat = def.seatOffset ?? (def.interaction?.type === 'work' ? def.interaction.standOffset : undefined)
    if (!rawSeat) continue
    const rot = placed.rotation
    const size = rotatedFootprint(def.w, def.d, rot)
    const offset = rotateSeatOffsetBy(rawSeat, def.w, def.d, rot)
    desks.push({
      id: placed.id,
      roomId: roomAt(placed.x + size.w / 2, placed.y + size.d / 2).id,
      gx: placed.x,
      gy: placed.y,
      w: size.w,
      d: size.d,
      rotation: rot,
      seat: { gx: placed.x + offset.x, gy: placed.y + offset.y }
    })
  }
  return desks
}

/** 從場上已擺放家具動態萃取互動站點（rest / drink / meet / admire），供角色閒置互動使用。 */
export function computeInteractionSpots(layout: OfficeLayout, catalog: FurnitureCatalog = BUILTIN_CATALOG): Array<{ gx: number; gy: number }> {
  const spots: Array<{ gx: number; gy: number }> = []
  for (const placed of layout.furniture) {
    const def = resolveFurniture(catalog, placed.furnitureId)
    if (!def?.interaction || def.interaction.type === 'none' || def.interaction.type === 'work') continue
    const raw = def.interaction.standOffset ?? { x: def.w / 2, y: def.d + 0.5 }
    const offset = rotateSeatOffsetBy(raw, def.w, def.d, placed.rotation)
    spots.push({ gx: placed.x + offset.x, gy: placed.y + offset.y })
  }
  return spots
}

type DesksListener = (desks: readonly DeskSlot[]) => void
const deskListeners = new Set<DesksListener>()

/** 監聽全域 DESKS 更新（回傳取消訂閱函式）。 */
export function onDesksChange(listener: DesksListener): () => void {
  deskListeners.add(listener)
  return () => {
    deskListeners.delete(listener)
  }
}

/** 作用中的桌位清單；透過 syncDesks() 原地更新以維持既有匯入端參考一致。 */
export const DESKS: DeskSlot[] = computeDesks(resolveDefaultLayout(), BUILTIN_CATALOG)

/** 依新 OfficeLayout 原地更新 DESKS 並通知所有訂閱者。 */
export function syncDesks(layout: OfficeLayout, catalog: FurnitureCatalog = BUILTIN_CATALOG): DeskSlot[] {
  const next = computeDesks(layout, catalog)
  DESKS.splice(0, DESKS.length, ...next)
  for (const listener of deskListeners) listener(DESKS)
  return DESKS
}

/** 閒置角色站立點（網格座標），每個點同一時間最多由一位角色使用。 */
export const HANGOUTS: Array<{ gx: number; gy: number }> = [
  { gx: 8.0, gy: 11.9 },
  { gx: 9.4, gy: 12.4 },
  { gx: 10.8, gy: 10.0 },
  { gx: 11.0, gy: 13.0 },
  { gx: 13.5, gy: 13.2 },
  { gx: 14.9, gy: 10.0 },
  { gx: 18.2, gy: 10.2 },
  { gx: 19.2, gy: 10.3 },
  { gx: 16.6, gy: 10.2 },
  { gx: 2.8, gy: 10.2 },
  { gx: 4.9, gy: 10.3 }
]

/** 低隔間牆的門洞區間：[from, to]。 */
export const DOORS = {
  /** gy = 8 隔間牆，沿 gx 的門洞 */
  gy8: [
    [3, 5],
    [8, 10],
    [13, 15],
    [18.8, 19.8]
  ] as Array<[number, number]>,
  /** gx = 11 隔間牆（dev | meeting），沿 gy 的門洞 */
  gx11: [[3, 5]] as Array<[number, number]>,
  /** gx = 6 隔間牆（server | lounge） */
  gx6: [[10.5, 12.5]] as Array<[number, number]>,
  /** gx = 16 隔間牆（lounge | pantry） */
  gx16: [[10.5, 12.5]] as Array<[number, number]>
}

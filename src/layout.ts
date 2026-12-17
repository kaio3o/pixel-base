import type { BoxPart, FurnitureDef } from './catalog'

export interface PlacedFurniture {
  id: string
  furnitureId: string
  x: number
  y: number
  /** Clockwise quarter-turns from the definition's original orientation. */
  rotation: 0 | 1 | 2 | 3
}

export type FloorMaterial = 'wood' | 'tile' | 'checker' | 'carpet' | 'grid' | 'solid'

export interface ZoneTheme {
  id: string
  name: string
  floorA: string
  floorB: string
  accent: string
}

/** 10 組調校好對比度的策展色盤（確保地板陰影與角色清晰度一致）。 */
export const CURATED_ZONE_THEMES: readonly ZoneTheme[] = [
  { id: 'warm-oak', name: '暖橡木', floorA: '#b98d5c', floorB: '#ae8454', accent: '#f0b35a' },
  { id: 'teal-slate', name: '青石板', floorA: '#4d8a92', floorB: '#468189', accent: '#6fd3de' },
  { id: 'server-dark', name: '機房深藍', floorA: '#3a4152', floorB: '#343a4a', accent: '#7be08a' },
  { id: 'lounge-plum', name: '休憩紫暮', floorA: '#6c5d93', floorB: '#645689', accent: '#c9a2ff' },
  { id: 'pantry-cream', name: '茶水淺灰', floorA: '#cdd1da', floorB: '#c3c8d2', accent: '#ffd36b' },
  { id: 'moss-green', name: '苔蘚綠', floorA: '#557a62', floorB: '#4d7059', accent: '#95e6a8' },
  { id: 'terracotta', name: '陶土暖橘', floorA: '#9c6354', floorB: '#915a4c', accent: '#ff9e7d' },
  { id: 'midnight-blue', name: '午夜靛藍', floorA: '#3e5273', floorB: '#374a69', accent: '#7db3ff' },
  { id: 'warm-sand', name: '暖沙石', floorA: '#a8997d', floorB: '#9d8e73', accent: '#f5d284' },
  { id: 'charcoal', name: '炭灰極簡', floorA: '#474c59', floorB: '#3f4450', accent: '#b8c0d4' }
] as const

export const ZONE_THEME_MAP: ReadonlyMap<string, ZoneTheme> = new Map(CURATED_ZONE_THEMES.map((t) => [t.id, t]))

export const STANDARD_OFFICE_SIZES = [
  { w: 20, d: 14, label: '20×14' },
  { w: 26, d: 18, label: '26×18' },
  { w: 32, d: 22, label: '32×22' }
] as const

export interface OfficeZone {
  id: string
  x: number
  y: number
  w: number
  d: number
  themeId: string
  material: FloorMaterial
  label: string
  labelHidden?: boolean
  labelPos?: { gx: number; gy: number }
}

export interface OfficeLayout {
  version?: number
  w: number
  d: number
  /** 毛胚空房開關：true 時略過預設硬裝潢（地毯、牆飾、預設名牌）。 */
  emptyShell?: boolean
  zones?: OfficeZone[]
  furniture: PlacedFurniture[]
}

/** 預設區域配置（對應原本 20x14 五大區塊）。 */
export const DEFAULT_ZONES: OfficeZone[] = [
  { id: 'zone-dev', x: 0, y: 0, w: 11, d: 8, themeId: 'warm-oak', material: 'checker', label: 'DEV ROOM', labelPos: { gx: 3.2, gy: 7.15 } },
  { id: 'zone-meeting', x: 11, y: 0, w: 9, d: 8, themeId: 'teal-slate', material: 'checker', label: 'MEETING', labelPos: { gx: 12.6, gy: 6.9 } },
  { id: 'zone-server', x: 0, y: 8, w: 6, d: 6, themeId: 'server-dark', material: 'grid', label: 'SERVER', labelPos: { gx: 3, gy: 13.1 } },
  { id: 'zone-lounge', x: 6, y: 8, w: 10, d: 6, themeId: 'lounge-plum', material: 'carpet', label: 'LOUNGE', labelPos: { gx: 11, gy: 13.3 } },
  { id: 'zone-pantry', x: 16, y: 8, w: 4, d: 6, themeId: 'pantry-cream', material: 'tile', label: 'PANTRY', labelPos: { gx: 18, gy: 13.3 } }
]

/** The initial empty office floor, measured in grid units. */
export const DEFAULT_LAYOUT: OfficeLayout = {
  version: 2,
  w: 20,
  d: 14,
  emptyShell: false,
  zones: DEFAULT_ZONES.map((z) => ({ ...z, labelPos: z.labelPos ? { ...z.labelPos } : undefined })),
  furniture: []
}

/** Rotate a box clockwise inside its furniture footprint, keeping x/y non-negative. */
export function rotateBox(box: BoxPart, _footprintW: number, footprintD: number): BoxPart {
  return {
    ...box,
    x: footprintD - box.y - box.d,
    y: box.x,
    w: box.d,
    d: box.w
  }
}

/** Rotate a seat point clockwise inside its furniture footprint, keeping x/y non-negative. */
export function rotateSeatOffset(
  offset: NonNullable<FurnitureDef['seatOffset']>,
  _footprintW: number,
  footprintD: number
): NonNullable<FurnitureDef['seatOffset']> {
  return { x: footprintD - offset.y, y: offset.x }
}

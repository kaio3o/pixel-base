/** 家具局部簡易動畫類型。 */
export type BoxAnim = 'blink' | 'pulse' | 'float'

/** 家具互動類型。 */
export type FurnitureInteractionType = 'work' | 'rest' | 'drink' | 'meet' | 'admire' | 'none'

/** 牆面掛件吸附方向：wall-x 貼左後外牆 (gx = 0)，wall-y 貼右後外牆 (gy = 0)。 */
export type WallMount = 'wall-x' | 'wall-y'

/** A cuboid component of a furniture definition, in grid units. */
export interface BoxPart {
  x: number
  y: number
  z: number
  w: number
  d: number
  h: number
  color: string
  /** 夜晚或陰雨時自動發出局部微光。 */
  emissive?: boolean
  /** 宣告式簡易動畫（無需撰寫腳本）。 */
  anim?: BoxAnim
}

/** 家具與角色的互動規格。 */
export interface FurnitureInteraction {
  type: FurnitureInteractionType
  /** 角色站立或坐下的局部座標偏移（未旋轉前）。 */
  standOffset?: { x: number; y: number }
  /** 角色互動時的面向（未指定則依旋轉推算）。 */
  facing?: 'front' | 'back'
}

/** A reusable piece of furniture that can be placed in an office layout. */
export interface FurnitureDef {
  id: string
  name: string
  category: string
  w: number
  d: number
  boxes: BoxPart[]
  walkable?: boolean
  seatOffset?: { x: number; y: number }
  /** 牆面掛件設定：僅能貼齊外牆移動且不佔用地面碰撞格。 */
  mount?: WallMount
  /** 角色互動行為定義。 */
  interaction?: FurnitureInteraction
  isCustom?: boolean
}

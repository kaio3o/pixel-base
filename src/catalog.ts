/** A cuboid component of a furniture definition, in grid units. */
export interface BoxPart {
  x: number
  y: number
  z: number
  w: number
  d: number
  h: number
  color: string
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
  isCustom?: boolean
}

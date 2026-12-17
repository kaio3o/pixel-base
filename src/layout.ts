import type { BoxPart, FurnitureDef } from './catalog'

export interface PlacedFurniture {
  id: string
  furnitureId: string
  x: number
  y: number
  /** Clockwise quarter-turns from the definition's original orientation. */
  rotation: 0 | 1 | 2 | 3
}

export interface OfficeLayout {
  w: number
  d: number
  furniture: PlacedFurniture[]
}

/** The initial empty office floor, measured in grid units. */
export const DEFAULT_LAYOUT: OfficeLayout = {
  w: 20,
  d: 14,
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

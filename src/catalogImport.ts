import type { BoxPart, FurnitureDef } from './catalog'

export const CUSTOM_CATALOG_STORAGE_KEY = 'pixel-base.custom-catalog'

export interface ParseCustomFurnitureOptions {
  /** 內建家具 ID 清單，用於檢查匯入 ID 是否與內建家具衝突 */
  builtInIds?: Iterable<string>
}

export interface ParseCustomFurnitureResult {
  items: FurnitureDef[]
  errors: string[]
}

export interface SaveCustomFurnitureResult {
  ok: boolean
  errors: string[]
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isPositiveNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0
}

/** 驗證色碼是否為合法的十六進位格式（#RGB、#RGBA、#RRGGBB、#RRGGBBAA） */
export function isValidHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value.trim())
}

function validateBoxPart(raw: unknown, itemLabel: string, boxIndex: number): { box?: BoxPart; errors: string[] } {
  const prefix = `${itemLabel} 的第 ${boxIndex + 1} 個方塊`
  if (!isPlainObject(raw)) {
    return { errors: [`${prefix}必須為物件`] }
  }

  const errors: string[] = []
  const coordKeys = ['x', 'y', 'z'] as const
  for (const key of coordKeys) {
    if (!isFiniteNumber(raw[key])) {
      errors.push(`${prefix}的座標欄位 ${key} 必須為有效數字`)
    }
  }

  const sizeKeys = ['w', 'd', 'h'] as const
  for (const key of sizeKeys) {
    if (!isPositiveNumber(raw[key])) {
      errors.push(`${prefix}的尺寸欄位 ${key} 必須為正數`)
    }
  }

  if (!isValidHexColor(raw.color)) {
    errors.push(`${prefix}的色碼 color 格式不合法（需為 #RGB、#RGBA、#RRGGBB 或 #RRGGBBAA）`)
  }

  if (errors.length > 0) {
    return { errors }
  }

  return {
    box: {
      x: raw.x as number,
      y: raw.y as number,
      z: raw.z as number,
      w: raw.w as number,
      d: raw.d as number,
      h: raw.h as number,
      color: (raw.color as string).trim()
    },
    errors: []
  }
}

function validateFurnitureItem(
  raw: unknown,
  index: number,
  builtInIdSet: Set<string>,
  seenIds: Set<string>
): { item?: FurnitureDef; errors: string[] } {
  const itemLabel = `第 ${index + 1} 筆家具`
  if (!isPlainObject(raw)) {
    return { errors: [`${itemLabel}必須為物件`] }
  }

  const errors: string[] = []

  const id = isNonEmptyString(raw.id) ? raw.id.trim() : ''
  if (!id) {
    errors.push(`${itemLabel}缺少必填欄位 id（需為非空字串）`)
  } else {
    if (builtInIdSet.has(id)) {
      errors.push(`${itemLabel}的 ID「${id}」與內建家具衝突`)
    }
    if (seenIds.has(id)) {
      errors.push(`${itemLabel}的 ID「${id}」在匯入資料中重複`)
    }
  }

  const name = isNonEmptyString(raw.name) ? raw.name.trim() : ''
  if (!name) {
    errors.push(`${itemLabel}缺少必填欄位 name（需為非空字串）`)
  }

  const category = isNonEmptyString(raw.category) ? raw.category.trim() : ''
  if (!category) {
    errors.push(`${itemLabel}缺少必填欄位 category（需為非空字串）`)
  }

  if (!isPositiveNumber(raw.w)) {
    errors.push(`${itemLabel}的寬度 w 必須為正數`)
  }
  if (!isPositiveNumber(raw.d)) {
    errors.push(`${itemLabel}的深度 d 必須為正數`)
  }

  const validBoxes: BoxPart[] = []
  if (!Array.isArray(raw.boxes) || raw.boxes.length === 0) {
    errors.push(`${itemLabel}的 boxes 必須為至少包含一個方塊的陣列`)
  } else {
    raw.boxes.forEach((boxRaw, boxIdx) => {
      const boxResult = validateBoxPart(boxRaw, itemLabel, boxIdx)
      if (boxResult.errors.length > 0) {
        errors.push(...boxResult.errors)
      } else if (boxResult.box) {
        validBoxes.push(boxResult.box)
      }
    })
  }

  if (raw.walkable !== undefined && typeof raw.walkable !== 'boolean') {
    errors.push(`${itemLabel}的 walkable 欄位若提供，必須為布林值`)
  }

  let seatOffset: FurnitureDef['seatOffset']
  if (raw.seatOffset !== undefined) {
    if (!isPlainObject(raw.seatOffset) || !isFiniteNumber(raw.seatOffset.x) || !isFiniteNumber(raw.seatOffset.y)) {
      errors.push(`${itemLabel}的 seatOffset 欄位若提供，必須包含有效數字 x 與 y`)
    } else {
      seatOffset = { x: raw.seatOffset.x, y: raw.seatOffset.y }
    }
  }

  if (id) {
    seenIds.add(id)
  }

  if (errors.length > 0) {
    return { errors }
  }

  const def: FurnitureDef = {
    id,
    name,
    category,
    w: raw.w as number,
    d: raw.d as number,
    boxes: validBoxes,
    isCustom: true
  }

  if (raw.walkable !== undefined) {
    def.walkable = raw.walkable as boolean
  }
  if (seatOffset !== undefined) {
    def.seatOffset = seatOffset
  }

  return { item: def, errors: [] }
}

/**
 * 解析並驗證使用者匯入的自訂家具 JSON 字串。
 * 支援單一 FurnitureDef 物件或 FurnitureDef 陣列。
 * 驗證失敗時回傳繁體中文錯誤陣列，不會拋出例外。
 */
export function parseCustomFurnitureJson(
  rawJson: string,
  options?: ParseCustomFurnitureOptions
): ParseCustomFurnitureResult {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return { items: [], errors: ['匯入內容不可為空'] }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch (err) {
    const detail = err instanceof Error ? err.message : '未知解析錯誤'
    return { items: [], errors: [`JSON 格式錯誤：${detail}`] }
  }

  let rawList: unknown[]
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return { items: [], errors: ['匯入的家具陣列不可為空'] }
    }
    rawList = parsed
  } else if (isPlainObject(parsed)) {
    rawList = [parsed]
  } else {
    return { items: [], errors: ['匯入的 JSON 根節點必須為家具物件或家具陣列'] }
  }

  const builtInIdSet = new Set<string>(options?.builtInIds ?? [])
  const seenIds = new Set<string>()
  const items: FurnitureDef[] = []
  const errors: string[] = []

  rawList.forEach((rawItem, idx) => {
    const result = validateFurnitureItem(rawItem, idx, builtInIdSet, seenIds)
    if (result.errors.length > 0) {
      errors.push(...result.errors)
    } else if (result.item) {
      items.push(result.item)
    }
  })

  return { items, errors }
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch {
    return null
  }
  return null
}

/**
 * 從 localStorage 讀取並驗證自訂家具清單。
 * 若無資料或發生例外，不會拋出錯誤。
 */
export function loadCustomFurniture(
  storageKey: string = CUSTOM_CATALOG_STORAGE_KEY,
  options?: ParseCustomFurnitureOptions
): ParseCustomFurnitureResult {
  const storage = getStorage()
  if (!storage) {
    return { items: [], errors: ['目前環境不支援 localStorage，無法讀取自訂家具'] }
  }

  try {
    const raw = storage.getItem(storageKey)
    if (!raw || raw.trim().length === 0) {
      return { items: [], errors: [] }
    }
    return parseCustomFurnitureJson(raw, options)
  } catch {
    return { items: [], errors: ['讀取 localStorage 中的自訂家具資料失敗'] }
  }
}

/**
 * 將自訂家具清單寫入 localStorage，並確保每筆資料皆標記 isCustom: true。
 * 發生例外時回傳繁體中文錯誤陣列，不會拋出錯誤。
 */
export function saveCustomFurniture(
  items: FurnitureDef[],
  storageKey: string = CUSTOM_CATALOG_STORAGE_KEY
): SaveCustomFurnitureResult {
  const storage = getStorage()
  if (!storage) {
    return { ok: false, errors: ['目前環境不支援 localStorage，無法儲存自訂家具'] }
  }

  try {
    const normalized = items.map((item) => ({ ...item, isCustom: true }))
    storage.setItem(storageKey, JSON.stringify(normalized))
    return { ok: true, errors: [] }
  } catch (err) {
    const detail = err instanceof Error ? err.message : '未知寫入錯誤'
    return { ok: false, errors: [`儲存自訂家具至 localStorage 失敗：${detail}`] }
  }
}

/**
 * 清除 localStorage 中的自訂家具資料。不會拋出例外。
 */
export function clearCustomFurniture(storageKey: string = CUSTOM_CATALOG_STORAGE_KEY): boolean {
  const storage = getStorage()
  if (!storage) return false

  try {
    storage.removeItem(storageKey)
    return true
  } catch {
    return false
  }
}

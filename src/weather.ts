// Open-Meteo 即時天氣同步與狀態管理模組（免金鑰），支援手動覆寫與離線安全降級。

export type WeatherCondition = 'clear' | 'cloudy' | 'rain' | 'thunderstorm'

export type TimeOfDay = 'day' | 'dusk' | 'night'

export type WeatherDebugPreset =
  | 'clear'
  | 'dusk'
  | 'cloudy'
  | 'rain'
  | 'night'
  | 'thunderstorm'
  | '晴天'
  | '黃昏'
  | '陰雨'
  | '夜晚'
  | '雷雨'

export interface WeatherLocation {
  name: string
  latitude: number
  longitude: number
  mode: 'manual' | 'auto'
  detail?: string
}

export interface WeatherSearchResult {
  name: string
  admin1: string
  country: string
  latitude: number
  longitude: number
}

export interface WeatherJsonFetcher {
  fetchForecast(latitude: number, longitude: number, timeoutMs: number): Promise<unknown>
  searchLocations(query: string, timeoutMs: number): Promise<unknown>
}

export interface WeatherState {
  condition: WeatherCondition
  isDay: boolean
  timeOfDay: TimeOfDay
  weatherCode: number
  precipitationMm: number | null
  location: WeatherLocation
  loading: boolean
  isOverride: boolean
  overridePreset: WeatherDebugPreset | null
  lastUpdated: number | null
  lastError: string | null
}

export interface WeatherOptions {
  latitude?: number
  longitude?: number
  /** 輪詢間隔（毫秒），會自動限制在 15 至 30 分鐘之間，預設 20 分鐘。 */
  pollIntervalMs?: number
  /** 單次請求逾時（毫秒），預設 8000 毫秒。 */
  timeoutMs?: number
}

const MIN_POLL_MS = 15 * 60 * 1000
const MAX_POLL_MS = 30 * 60 * 1000
const DEFAULT_POLL_MS = 20 * 60 * 1000
const DEFAULT_TIMEOUT_MS = 8000

// 預設座標：台北（免授權即可取得穩定天氣資料）
const DEFAULT_LAT = 25.033
const DEFAULT_LON = 121.5654
const DEFAULT_LOCATION_NAME = '台北'
const LOCATION_STORAGE_KEY = 'pixel-base.weather-location.v1'

export const QUICK_WEATHER_LOCATIONS: ReadonlyArray<{ name: string; latitude: number; longitude: number; detail: string }> = [
  { name: '基隆', latitude: 25.1283, longitude: 121.7419, detail: '台灣' },
  { name: '台北', latitude: 25.033, longitude: 121.5654, detail: '台灣' },
  { name: '新北', latitude: 25.012, longitude: 121.4657, detail: '台灣' },
  { name: '桃園', latitude: 24.9936, longitude: 121.301, detail: '台灣' },
  { name: '新竹', latitude: 24.8138, longitude: 120.9675, detail: '台灣' },
  { name: '台中', latitude: 24.1477, longitude: 120.6736, detail: '台灣' },
  { name: '嘉義', latitude: 23.48, longitude: 120.4491, detail: '台灣' },
  { name: '台南', latitude: 22.9999, longitude: 120.2269, detail: '台灣' },
  { name: '高雄', latitude: 22.6273, longitude: 120.3014, detail: '台灣' },
  { name: '宜蘭', latitude: 24.757, longitude: 121.753, detail: '台灣' },
  { name: '花蓮', latitude: 23.9872, longitude: 121.6016, detail: '台灣' },
  { name: '台東', latitude: 22.7583, longitude: 121.1444, detail: '台灣' }
]

const DEFAULT_LIVE_STATE: {
  condition: WeatherCondition
  isDay: boolean | null
  weatherCode: number
  precipitationMm: number | null
} = {
  condition: 'clear',
  isDay: null,
  weatherCode: 0,
  precipitationMm: null
}

const PRESET_MAP: Record<WeatherDebugPreset, { condition: WeatherCondition; isDay: boolean; timeOfDay: TimeOfDay; weatherCode: number }> = {
  clear: { condition: 'clear', isDay: true, timeOfDay: 'day', weatherCode: 0 },
  dusk: { condition: 'clear', isDay: true, timeOfDay: 'dusk', weatherCode: 1 },
  cloudy: { condition: 'cloudy', isDay: true, timeOfDay: 'day', weatherCode: 3 },
  rain: { condition: 'rain', isDay: true, timeOfDay: 'day', weatherCode: 63 },
  night: { condition: 'clear', isDay: false, timeOfDay: 'night', weatherCode: 0 },
  thunderstorm: { condition: 'thunderstorm', isDay: false, timeOfDay: 'night', weatherCode: 95 },
  晴天: { condition: 'clear', isDay: true, timeOfDay: 'day', weatherCode: 0 },
  黃昏: { condition: 'clear', isDay: true, timeOfDay: 'dusk', weatherCode: 1 },
  陰雨: { condition: 'rain', isDay: true, timeOfDay: 'day', weatherCode: 63 },
  夜晚: { condition: 'clear', isDay: false, timeOfDay: 'night', weatherCode: 0 },
  雷雨: { condition: 'thunderstorm', isDay: false, timeOfDay: 'night', weatherCode: 95 }
}

/** 依本地時間與 isDay（null 表示尚無 API 資料，純依本地時間）推算日間 / 黃昏 / 夜晚時段。 */
export function resolveTimeOfDay(isDay: boolean | null, now = new Date()): TimeOfDay {
  if (isDay === false) return 'night'
  const minutes = now.getHours() * 60 + now.getMinutes()
  // 05:30 - 06:15 與 17:00 - 18:30 視為晨昏過渡時段
  if ((minutes >= 5 * 60 + 30 && minutes <= 6 * 60 + 15) || (minutes >= 17 * 60 && minutes <= 18 * 60 + 30)) {
    return 'dusk'
  }
  // 尚無 API 的 is_day 時，依本地時間判定夜晚（18:31 - 05:29）
  if (isDay === null && (minutes < 5 * 60 + 30 || minutes > 18 * 60 + 30)) {
    return 'night'
  }
  return 'day'
}

function isSameLocalDay(aMs: number, bMs: number): boolean {
  const a = new Date(aMs)
  const b = new Date(bMs)
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** 依時間與天氣取得外部背景色（夜晚明顯更深沉以區分晝夜）。 */
export function backdropColorFor(state: Pick<WeatherState, 'condition' | 'timeOfDay'>): string {
  if (state.timeOfDay === 'night') {
    return state.condition === 'rain' || state.condition === 'thunderstorm' ? '#070b14' : '#090e1a'
  }
  if (state.condition === 'rain' || state.condition === 'thunderstorm') return '#18202c'
  if (state.timeOfDay === 'dusk') return '#201829'
  if (state.condition === 'cloudy') return '#1d2533'
  return '#232c3c'
}

/** 將 WMO weather_code 與即時降水量（mm）轉換為簡化的畫面天氣狀態。 */
export function parseWeatherCode(code: number, precipitationMm = 0): WeatherCondition {
  const validCode = Number.isFinite(code) ? code : 0
  if (validCode >= 95) return 'thunderstorm'
  if ((validCode >= 51 && validCode <= 67) || (validCode >= 80 && validCode <= 82)) return 'rain'
  if (Number.isFinite(precipitationMm) && precipitationMm > 0) return 'rain'
  if (
    validCode === 2 ||
    validCode === 3 ||
    validCode === 45 ||
    validCode === 48 ||
    (validCode >= 71 && validCode <= 77) ||
    validCode === 85 ||
    validCode === 86
  ) {
    return 'cloudy'
  }
  return 'clear'
}

function defaultAutoLocation(lat = DEFAULT_LAT, lon = DEFAULT_LON, name = DEFAULT_LOCATION_NAME, detail = '預設'): WeatherLocation {
  return { name, latitude: lat, longitude: lon, mode: 'auto', detail }
}

function isValidCoord(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && lat >= -90 && lat <= 90 && Number.isFinite(lon) && lon >= -180 && lon <= 180
}

function loadSavedLocation(): WeatherLocation | null {
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) return null
    const raw = globalThis.localStorage.getItem(LOCATION_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<WeatherLocation>
    if (
      parsed &&
      parsed.mode === 'manual' &&
      typeof parsed.name === 'string' &&
      parsed.name.trim() &&
      typeof parsed.latitude === 'number' &&
      typeof parsed.longitude === 'number' &&
      isValidCoord(parsed.latitude, parsed.longitude)
    ) {
      return {
        name: parsed.name.trim().slice(0, 40),
        latitude: parsed.latitude,
        longitude: parsed.longitude,
        mode: 'manual',
        detail: typeof parsed.detail === 'string' ? parsed.detail.trim().slice(0, 60) : undefined
      }
    }
  } catch {
    // 忽略儲存區讀取錯誤
  }
  return null
}

function saveLocation(loc: WeatherLocation | null): void {
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) return
    if (loc === null || loc.mode !== 'manual') {
      globalThis.localStorage.removeItem(LOCATION_STORAGE_KEY)
    } else {
      globalThis.localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify(loc))
    }
  } catch {
    // 忽略儲存區寫入錯誤
  }
}

async function browserFetchJson(url: string, timeoutMs: number): Promise<unknown> {
  if (typeof fetch !== 'function') throw new Error('目前環境不支援 fetch')
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  try {
    const res = await fetch(url, { method: 'GET', signal: controller?.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as unknown
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') throw new Error('連線逾時')
    throw err
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId)
  }
}

function parseSearchResults(payload: unknown): WeatherSearchResult[] {
  const list =
    payload && typeof payload === 'object' && Array.isArray((payload as { results?: unknown }).results)
      ? ((payload as { results: unknown[] }).results as unknown[])
      : []
  const out: WeatherSearchResult[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const name = typeof r.name === 'string' ? r.name.trim() : ''
    const lat = typeof r.latitude === 'number' ? r.latitude : NaN
    const lon = typeof r.longitude === 'number' ? r.longitude : NaN
    if (!name || !isValidCoord(lat, lon)) continue
    out.push({
      name,
      admin1: typeof r.admin1 === 'string' ? r.admin1.trim() : '',
      country: typeof r.country === 'string' ? r.country.trim() : '',
      latitude: lat,
      longitude: lon
    })
  }
  return out
}

function clampPollInterval(ms: number): number {
  return Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, ms))
}

export class WeatherService {
  private location: WeatherLocation
  private readonly pollIntervalMs: number
  private readonly timeoutMs: number
  private fetcher: WeatherJsonFetcher | null = null

  private live = { ...DEFAULT_LIVE_STATE }
  private overridePreset: WeatherDebugPreset | null = null
  private lastUpdated: number | null = null
  private lastError: string | null = null
  private timerId: ReturnType<typeof setInterval> | null = null
  private inFlight = false
  private pendingRefresh = false
  private sunriseMs: number | null = null
  private sunsetMs: number | null = null
  private readonly listeners = new Set<(state: WeatherState) => void>()

  constructor(options: WeatherOptions = {}) {
    const saved = options.latitude === undefined && options.longitude === undefined ? loadSavedLocation() : null
    if (saved) {
      this.location = saved
    } else if (options.latitude !== undefined && options.longitude !== undefined && isValidCoord(options.latitude, options.longitude)) {
      this.location = defaultAutoLocation(options.latitude, options.longitude, '自訂座標', '')
    } else {
      this.location = defaultAutoLocation()
    }
    this.pollIntervalMs = clampPollInterval(options.pollIntervalMs ?? DEFAULT_POLL_MS)
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  /** 注入自訂網路代理（例如 Orca Worker 代抓），避免 sandboxed panel 擋掉外網。 */
  setFetcher(fetcher: WeatherJsonFetcher | null): void {
    this.fetcher = fetcher
  }

  /** 訂閱天氣/時間狀態更新。 */
  subscribe(listener: (state: WeatherState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(): void {
    const st = this.getState()
    for (const fn of this.listeners) fn(st)
  }

  private requestGeolocation(): void {
    if (this.location.mode !== 'auto') return
    if (typeof navigator === 'undefined' || !navigator.geolocation) return
    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (this.location.mode !== 'auto') return
          const { latitude, longitude } = pos.coords
          if (isValidCoord(latitude, longitude)) {
            this.location = defaultAutoLocation(latitude, longitude, '目前位置', '定位')
            this.notify()
            void this.refresh()
          }
        },
        () => {
          // 使用者未授權定位或環境不支援時靜默維持目前預設座標
        },
        { timeout: 5000, maximumAge: 30 * 60 * 1000 }
      )
    } catch {
      // 忽略不支援的環境
    }
  }

  /** 啟動定期輪詢並立即嘗試抓取真實地理座標（僅自動模式）與即時天氣。 */
  start(): void {
    if (this.timerId !== null) return
    this.requestGeolocation()
    void this.refresh()
    this.timerId = setInterval(() => {
      void this.refresh()
    }, this.pollIntervalMs)
  }

  /** 停止定期輪詢。 */
  stop(): void {
    if (this.timerId === null) return
    clearInterval(this.timerId)
    this.timerId = null
  }

  /** 更新查詢經緯度並立即重新抓取。 */
  setCoordinates(latitude: number, longitude: number): void {
    if (!isValidCoord(latitude, longitude)) return
    this.location = { ...this.location, latitude, longitude }
    void this.refresh()
  }

  /** 手動設定地點並儲存至 localStorage，立即重新抓取天氣。 */
  setLocation(loc: { name: string; latitude: number; longitude: number; detail?: string }): void {
    const name = loc.name.trim().slice(0, 40)
    if (!name || !isValidCoord(loc.latitude, loc.longitude)) return
    this.location = {
      name,
      latitude: loc.latitude,
      longitude: loc.longitude,
      mode: 'manual',
      detail: loc.detail?.trim() || undefined
    }
    saveLocation(this.location)
    this.lastError = null
    this.notify()
    void this.refresh()
  }

  /** 切回自動定位（失敗時降級回預設台北），並清除手動設定。 */
  useAutoLocation(): void {
    this.location = defaultAutoLocation()
    saveLocation(null)
    this.lastError = null
    this.notify()
    this.requestGeolocation()
    void this.refresh()
  }

  /** 設定手動覆寫模式（Debug Override）；傳入 null 則恢復即時天氣。 */
  setDebugOverride(preset: WeatherDebugPreset | null): void {
    if (preset === null) {
      this.overridePreset = null
      this.notify()
      return
    }
    if (preset in PRESET_MAP) {
      this.overridePreset = preset
      this.notify()
    }
  }

  private resolveLiveTimeOfDay(): TimeOfDay {
    const nowMs = Date.now()
    if (this.sunsetMs !== null && this.sunriseMs !== null && isSameLocalDay(this.sunriseMs, nowMs)) {
      // 真實日落前 45 分鐘至日落後 20 分鐘、或日出前後 25 分鐘視為黃昏/晨昏過渡
      if (nowMs >= this.sunsetMs - 45 * 60_000 && nowMs <= this.sunsetMs + 20 * 60_000) return 'dusk'
      if (nowMs >= this.sunriseMs - 25 * 60_000 && nowMs <= this.sunriseMs + 25 * 60_000) return 'dusk'
      if (nowMs > this.sunsetMs + 20 * 60_000 || nowMs < this.sunriseMs - 25 * 60_000) return 'night'
      return 'day'
    }
    const staleApi = this.lastUpdated !== null && !isSameLocalDay(this.lastUpdated, nowMs)
    return resolveTimeOfDay(staleApi ? null : this.live.isDay)
  }

  /** 取得目前生效的天氣狀態（若有手動覆寫則優先回傳覆寫狀態）。 */
  getState(): WeatherState {
    const location = { ...this.location }
    if (this.overridePreset !== null) {
      const overridden = PRESET_MAP[this.overridePreset]
      return {
        condition: overridden.condition,
        isDay: overridden.isDay,
        timeOfDay: overridden.timeOfDay,
        weatherCode: overridden.weatherCode,
        precipitationMm: this.live.precipitationMm,
        location,
        loading: this.inFlight,
        isOverride: true,
        overridePreset: this.overridePreset,
        lastUpdated: this.lastUpdated,
        lastError: this.lastError
      }
    }
    const timeOfDay = this.resolveLiveTimeOfDay()
    return {
      condition: this.live.condition,
      isDay: timeOfDay !== 'night',
      timeOfDay,
      weatherCode: this.live.weatherCode,
      precipitationMm: this.live.precipitationMm,
      location,
      loading: this.inFlight,
      isOverride: false,
      overridePreset: null,
      lastUpdated: this.lastUpdated,
      lastError: this.lastError
    }
  }

  private async fetchForecastPayload(lat: number, lon: number): Promise<unknown> {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(String(lat))}` +
      `&longitude=${encodeURIComponent(String(lon))}` +
      `&current=weather_code,is_day,precipitation,rain,showers&daily=sunrise,sunset&timezone=auto&forecast_days=1`

    let workerErr: unknown = null
    if (this.fetcher) {
      try {
        return await this.fetcher.fetchForecast(lat, lon, this.timeoutMs)
      } catch (err) {
        workerErr = err
      }
    }
    try {
      return await browserFetchJson(url, this.timeoutMs)
    } catch (directErr) {
      const code = (workerErr as { code?: string } | null)?.code
      if (code === 'unknown_method') {
        throw new Error('外掛 Worker 尚未重載，且面板無法直接連線 Open-Meteo')
      }
      if (workerErr instanceof Error && code !== 'unavailable') {
        throw workerErr
      }
      throw directErr
    }
  }

  /** 透過 Open-Meteo Geocoding API 搜尋城市（優先走 Worker 代理）。 */
  async searchLocations(query: string): Promise<WeatherSearchResult[]> {
    const trimmed = query.trim().slice(0, 80)
    if (!trimmed) return []
    const url =
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}` +
      `&count=6&language=zh&format=json`

    let workerErr: unknown = null
    if (this.fetcher) {
      try {
        return parseSearchResults(await this.fetcher.searchLocations(trimmed, this.timeoutMs))
      } catch (err) {
        workerErr = err
      }
    }
    try {
      return parseSearchResults(await browserFetchJson(url, this.timeoutMs))
    } catch (directErr) {
      const code = (workerErr as { code?: string } | null)?.code
      if (code === 'unknown_method') {
        throw new Error('請先重新載入外掛以啟用 Worker 搜尋')
      }
      if (workerErr instanceof Error && code !== 'unavailable') {
        throw workerErr
      }
      throw directErr
    }
  }

  /** 從 Open-Meteo 抓取即時 weather_code、降水量、is_day 與日出日落時間；失敗時安全降級並通知 UI。 */
  async refresh(): Promise<WeatherState> {
    if (this.inFlight) {
      this.pendingRefresh = true
      return this.getState()
    }
    this.inFlight = true
    this.pendingRefresh = false
    this.notify()

    const { latitude, longitude } = this.location
    try {
      const payload = (await this.fetchForecastPayload(latitude, longitude)) as {
        current?: {
          weather_code?: unknown
          is_day?: unknown
          precipitation?: unknown
          rain?: unknown
          showers?: unknown
        }
        daily?: { sunrise?: unknown[]; sunset?: unknown[] }
      }
      const rawCode = payload?.current?.weather_code
      const rawIsDay = payload?.current?.is_day

      if (typeof rawCode !== 'number' || !Number.isFinite(rawCode)) {
        throw new Error('無效的 weather_code 格式')
      }

      const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
      const hasPrecip =
        typeof payload?.current?.precipitation === 'number' ||
        typeof payload?.current?.rain === 'number' ||
        typeof payload?.current?.showers === 'number'
      const precipitationMm = hasPrecip
        ? Math.max(num(payload?.current?.precipitation), num(payload?.current?.rain), num(payload?.current?.showers))
        : null

      const rawSunrise = payload?.daily?.sunrise?.[0]
      const rawSunset = payload?.daily?.sunset?.[0]
      this.sunriseMs = typeof rawSunrise === 'string' && Number.isFinite(Date.parse(rawSunrise)) ? Date.parse(rawSunrise) : null
      this.sunsetMs = typeof rawSunset === 'string' && Number.isFinite(Date.parse(rawSunset)) ? Date.parse(rawSunset) : null

      this.live = {
        weatherCode: rawCode,
        condition: parseWeatherCode(rawCode, precipitationMm ?? 0),
        isDay: rawIsDay === 0 ? false : true,
        precipitationMm
      }
      this.lastUpdated = Date.now()
      this.lastError = null
    } catch (err) {
      if (this.lastUpdated === null) {
        this.live = { ...DEFAULT_LIVE_STATE }
      }
      this.lastError = err instanceof Error ? err.message : '天氣資料抓取失敗'
    } finally {
      this.inFlight = false
      this.notify()
      if (this.pendingRefresh) {
        this.pendingRefresh = false
        void this.refresh()
      }
    }

    return this.getState()
  }
}

export const weatherService = new WeatherService()

// 提供瀏覽器 DevTools 快速切換 Debug Override 的全域介面
declare global {
  interface Window {
    __pixelWeather?: {
      setOverride: (preset: WeatherDebugPreset | null) => WeatherState
      getState: () => WeatherState
      refresh: () => Promise<WeatherState>
    }
  }
}

if (typeof window !== 'undefined') {
  window.__pixelWeather = {
    setOverride: (preset) => {
      weatherService.setDebugOverride(preset)
      return weatherService.getState()
    },
    getState: () => weatherService.getState(),
    refresh: () => weatherService.refresh()
  }
}

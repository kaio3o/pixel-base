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

export interface WeatherState {
  condition: WeatherCondition
  isDay: boolean
  timeOfDay: TimeOfDay
  weatherCode: number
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

const DEFAULT_LIVE_STATE = {
  condition: 'clear' as WeatherCondition,
  isDay: true,
  weatherCode: 0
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

/** 依本地時間與 isDay 推算日間 / 黃昏 / 夜晚時段。 */
export function resolveTimeOfDay(isDay: boolean, now = new Date()): TimeOfDay {
  if (!isDay) return 'night'
  const minutes = now.getHours() * 60 + now.getMinutes()
  // 17:00 - 18:30 視為黃昏過渡時段
  if (minutes >= 17 * 60 && minutes <= 18 * 60 + 30) return 'dusk'
  return 'day'
}

/** 依時間與天氣取得低飽和深色外部背景色。 */
export function backdropColorFor(state: Pick<WeatherState, 'condition' | 'timeOfDay'>): string {
  if (state.timeOfDay === 'night') return '#141821'
  if (state.condition === 'rain' || state.condition === 'thunderstorm') return '#181E24'
  if (state.timeOfDay === 'dusk') return '#231E29'
  if (state.condition === 'cloudy') return '#1A202A'
  return '#1E2430'
}

/** 將 WMO weather_code 轉換為簡化的畫面天氣狀態。 */
export function parseWeatherCode(code: number): WeatherCondition {
  if (!Number.isFinite(code)) return 'clear'
  if (code >= 95) return 'thunderstorm'
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain'
  if (code === 2 || code === 3 || code === 45 || code === 48 || (code >= 71 && code <= 77) || code === 85 || code === 86) {
    return 'cloudy'
  }
  return 'clear'
}

function clampPollInterval(ms: number): number {
  return Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, ms))
}

export class WeatherService {
  private latitude: number
  private longitude: number
  private readonly pollIntervalMs: number
  private readonly timeoutMs: number

  private live = { ...DEFAULT_LIVE_STATE }
  private overridePreset: WeatherDebugPreset | null = null
  private lastUpdated: number | null = null
  private lastError: string | null = null
  private timerId: ReturnType<typeof setInterval> | null = null
  private inFlight = false

  constructor(options: WeatherOptions = {}) {
    this.latitude = options.latitude ?? DEFAULT_LAT
    this.longitude = options.longitude ?? DEFAULT_LON
    this.pollIntervalMs = clampPollInterval(options.pollIntervalMs ?? DEFAULT_POLL_MS)
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  /** 啟動定期輪詢並立即嘗試抓取一次即時天氣。 */
  start(): void {
    if (this.timerId !== null) return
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
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return
    this.latitude = latitude
    this.longitude = longitude
    void this.refresh()
  }

  /** 設定手動覆寫模式（Debug Override）；傳入 null 則恢復即時天氣。 */
  setDebugOverride(preset: WeatherDebugPreset | null): void {
    if (preset === null) {
      this.overridePreset = null
      return
    }
    if (preset in PRESET_MAP) {
      this.overridePreset = preset
    }
  }

  /** 取得目前生效的天氣狀態（若有手動覆寫則優先回傳覆寫狀態）。 */
  getState(): WeatherState {
    if (this.overridePreset !== null) {
      const overridden = PRESET_MAP[this.overridePreset]
      return {
        condition: overridden.condition,
        isDay: overridden.isDay,
        timeOfDay: overridden.timeOfDay,
        weatherCode: overridden.weatherCode,
        isOverride: true,
        overridePreset: this.overridePreset,
        lastUpdated: this.lastUpdated,
        lastError: this.lastError
      }
    }
    return {
      condition: this.live.condition,
      isDay: this.live.isDay,
      timeOfDay: resolveTimeOfDay(this.live.isDay),
      weatherCode: this.live.weatherCode,
      isOverride: false,
      overridePreset: null,
      lastUpdated: this.lastUpdated,
      lastError: this.lastError
    }
  }

  /** 從 Open-Meteo 抓取即時 weather_code 與 is_day；失敗時安全降級不拋錯。 */
  async refresh(): Promise<WeatherState> {
    if (this.inFlight || typeof fetch !== 'function') {
      return this.getState()
    }
    this.inFlight = true

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timeoutId = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null

    try {
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(String(this.latitude))}` +
        `&longitude=${encodeURIComponent(String(this.longitude))}&current=weather_code,is_day`

      const res = await fetch(url, {
        method: 'GET',
        signal: controller?.signal
      })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`)
      }

      const payload = (await res.json()) as {
        current?: { weather_code?: unknown; is_day?: unknown }
      }
      const rawCode = payload?.current?.weather_code
      const rawIsDay = payload?.current?.is_day

      if (typeof rawCode !== 'number' || !Number.isFinite(rawCode)) {
        throw new Error('無效的 weather_code 格式')
      }

      this.live = {
        weatherCode: rawCode,
        condition: parseWeatherCode(rawCode),
        isDay: rawIsDay === 0 ? false : true
      }
      this.lastUpdated = Date.now()
      this.lastError = null
    } catch (err) {
      // 若尚未成功取得過即時資料，安全降級回預設晴天狀態；已有資料則保留或維持安全預設
      if (this.lastUpdated === null) {
        this.live = { ...DEFAULT_LIVE_STATE }
      }
      this.lastError = err instanceof Error ? err.message : '天氣資料抓取失敗'
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId)
      this.inFlight = false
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

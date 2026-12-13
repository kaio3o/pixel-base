// "Needs you": the agents that are waiting for the person or blocked, longest first.
//
// Real data only: Orca's own `waiting` and `blocked` states and the time Orca says they began.

export interface NeedSource {
  key: string
  name: string
  kind: string
  /** Orca's state: only `waiting` and `blocked` need the person. */
  raw: string
  /** Epoch ms the state began. */
  since: number
  terminalId: string | null
}

export interface NeedRow {
  id: string
  name: string
  kind: string
  state: 'waiting' | 'blocked'
  since: number
  /** "<1m", "4m", "1h 5m". */
  waited: string
  /** Why it needs the person, in one short phrase. */
  label: string
  terminalId: string | null
}

/** Minute resolution, so a row does not redraw every second. */
export function formatWait(ms: number): string {
  const mins = Math.floor(Math.max(0, ms) / 60000)
  if (mins < 1) return '<1m'
  if (mins < 60) return `${mins}m`
  return `${Math.floor(mins / 60)}h ${mins % 60}m`
}

/** The agents that need the person, the one that has waited longest first. */
export function needsYou(items: NeedSource[], now: number): NeedRow[] {
  const rows: NeedRow[] = []
  for (const it of items) {
    if (it.raw !== 'waiting' && it.raw !== 'blocked') continue
    rows.push({
      id: it.key,
      name: it.name,
      kind: it.kind,
      state: it.raw,
      since: it.since,
      waited: formatWait(now - it.since),
      label: it.raw === 'blocked' ? 'blocked' : 'waiting for you',
      terminalId: it.terminalId
    })
  }
  return rows.sort((a, b) => a.since - b.since || a.name.localeCompare(b.name))
}

/** "2 need you", "1 needs you": the chip's words. */
export function needsLabel(count: number): string {
  return `${count} ${count === 1 ? 'needs' : 'need'} you`
}

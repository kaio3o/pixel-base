// The "needs you" chip in the title bar and the list it opens: the agents that are waiting for the
// person or blocked, longest first. It only draws what main.ts hands it; nothing here talks to Orca.

import { STATUS_COLOR } from './character'
import { kindLabel } from './usage'
import { needsLabel } from './needs'
import type { NeedRow } from './needs'

export interface NeedsHandlers {
  /** Show this agent's character and profile. */
  select(id: string): void
  /** Show this agent's terminal in Orca (only called for rows with a terminal). */
  focus(row: NeedRow): void
}

function html(parent: Element, tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  parent.appendChild(node)
  return node
}

export class NeedsChip {
  private readonly title: HTMLElement
  private readonly chip: HTMLButtonElement
  private readonly text: HTMLElement
  private readonly list: HTMLElement
  private readonly ul: HTMLElement
  private key = ''
  private known = new Set<string>()
  private pulseTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly handlers: NeedsHandlers) {
    const need = (id: string): HTMLElement => {
      const node = document.getElementById(id)
      if (!node) throw new Error(`missing #${id}`)
      return node
    }
    this.title = need('title')
    this.chip = need('needs') as HTMLButtonElement
    this.text = need('needsText')
    this.list = need('needsList')
    this.ul = need('needsUl')
    this.chip.addEventListener('click', () => this.setOpen(this.list.hidden))
    // A click anywhere else closes the list.
    document.addEventListener('pointerdown', (e) => {
      if (this.list.hidden) return
      const t = e.target as Node
      if (!this.list.contains(t) && !this.chip.contains(t)) this.setOpen(false)
    })
  }

  get open(): boolean {
    return !this.list.hidden
  }

  setOpen(open: boolean): void {
    this.list.hidden = !open || this.chip.hidden
    this.chip.setAttribute('aria-expanded', String(!this.list.hidden))
  }

  close(): void {
    this.setOpen(false)
  }

  /** `canFocus`: rows with a terminal get a Focus button (live Orca agents only, never demo ones). */
  render(rows: NeedRow[], canFocus: boolean): void {
    const key = JSON.stringify([rows.map((r) => [r.id, r.name, r.kind, r.state, r.waited, r.terminalId !== null]), canFocus])
    if (key === this.key) return
    this.key = key

    const blocked = rows.some((r) => r.state === 'blocked')
    this.chip.hidden = rows.length === 0
    this.title.classList.toggle('has-needs', rows.length > 0)
    this.chip.classList.toggle('waiting', !blocked)
    this.text.textContent = needsLabel(rows.length)
    this.chip.title = rows.length ? 'Agents waiting for you or blocked, longest first' : ''
    if (rows.length === 0) this.setOpen(false)

    // A new agent needing the person makes the dot pulse a few times (not every minute: only on arrival).
    const arrived = rows.some((r) => !this.known.has(r.id))
    this.known = new Set(rows.map((r) => r.id))
    if (arrived) {
      this.chip.classList.remove('pulse')
      void this.chip.offsetWidth // restart the animation
      this.chip.classList.add('pulse')
      clearTimeout(this.pulseTimer)
      this.pulseTimer = setTimeout(() => this.chip.classList.remove('pulse'), 3800)
    }

    this.ul.replaceChildren()
    for (const r of rows) {
      const li = html(this.ul, 'li', 'nrow')
      const btn = html(li, 'button', 'nb') as HTMLButtonElement
      btn.type = 'button'
      btn.title = `Show ${r.name}`
      const top = html(btn, 'span', 'nt')
      html(top, 'b', 'nn', r.name)
      if (r.kind) html(top, 'span', 'badge', kindLabel(r.kind))
      const st = html(btn, 'span', 'ns', `${r.label} · ${r.waited}`)
      st.style.setProperty('--dot', STATUS_COLOR[r.state])
      btn.addEventListener('click', () => {
        this.close()
        this.handlers.select(r.id)
      })
      if (canFocus) {
        const f = html(li, 'button', 'nf', 'Focus') as HTMLButtonElement
        f.type = 'button'
        f.disabled = !r.terminalId
        f.title = r.terminalId ? 'Show this agent’s terminal in Orca' : 'Orca did not report a terminal for this agent'
        f.addEventListener('click', () => this.handlers.focus(r))
      }
    }
  }
}

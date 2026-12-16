// 零依賴 shadcn/ui 風格自訂下拉選單，無痛接管原生 <select> 並保留 .value 與 change 事件相容。

const CHEVRON_SVG = `<svg class="cs-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`
const CHECK_SVG = `<svg class="cs-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`

let uidSeq = 0
let activeInstance: CustomSelect | null = null

export function closeActiveCustomSelect(): boolean {
  if (!activeInstance) return false
  activeInstance.close(true)
  return true
}

export class CustomSelect {
  private readonly select: HTMLSelectElement
  private readonly trigger: HTMLButtonElement
  private readonly dotEl: HTMLSpanElement
  private readonly labelEl: HTMLSpanElement
  private readonly menu: HTMLDivElement
  private readonly menuId: string
  private readonly observer: MutationObserver
  private optionEls: HTMLButtonElement[] = []
  private activeIndex = -1
  private isOpen = false

  constructor(select: HTMLSelectElement) {
    this.select = select
    this.menuId = `cs-menu-${++uidSeq}`

    // 隱藏原生 select，保留 DOM 以便 form / label / .value 正常運作
    this.select.classList.add('cs-native')
    this.select.tabIndex = -1
    this.select.setAttribute('aria-hidden', 'true')

    // 建立 Trigger 按鈕
    this.trigger = document.createElement('button')
    this.trigger.type = 'button'
    this.trigger.className = 'cs-trigger'
    this.trigger.setAttribute('role', 'combobox')
    this.trigger.setAttribute('aria-haspopup', 'listbox')
    this.trigger.setAttribute('aria-expanded', 'false')
    this.trigger.setAttribute('aria-controls', this.menuId)

    // 連接原本的 <label for="...">
    if (this.select.id) {
      const label = document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(this.select.id)}"]`)
      if (label) {
        if (!label.id) label.id = `${this.select.id}-lbl`
        this.trigger.setAttribute('aria-labelledby', label.id)
        label.addEventListener('click', (e) => {
          e.preventDefault()
          this.trigger.focus()
          this.toggle()
        })
      }
    }

    const content = document.createElement('span')
    content.className = 'cs-trigger-content'

    this.dotEl = document.createElement('span')
    this.dotEl.className = 'cs-dot'
    this.dotEl.hidden = true

    this.labelEl = document.createElement('span')
    this.labelEl.className = 'cs-label'

    content.append(this.dotEl, this.labelEl)
    this.trigger.append(content)
    this.trigger.insertAdjacentHTML('beforeend', CHEVRON_SVG)

    this.select.insertAdjacentElement('afterend', this.trigger)

    // 建立浮層選單（掛在 body 避免被 dialog overflow 裁切）
    this.menu = document.createElement('div')
    this.menu.id = this.menuId
    this.menu.className = 'cs-menu'
    this.menu.setAttribute('role', 'listbox')
    this.menu.hidden = true
    document.body.append(this.menu)

    // 綁定事件
    this.trigger.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.toggle()
    })

    this.trigger.addEventListener('keydown', (e) => this.onKeyDown(e))
    this.menu.addEventListener('keydown', (e) => this.onKeyDown(e))

    // 監聽原生 select 的子節點變更（例如動態 populateModels / populateProjects）
    this.observer = new MutationObserver(() => this.sync())
    this.observer.observe(this.select, { childList: true, subtree: true, characterData: true, attributes: true })

    this.sync()
  }

  sync(): void {
    const opts = Array.from(this.select.options)
    const currentVal = this.select.value
    const selectedOpt = opts.find((o) => o.value === currentVal) ?? opts[0]

    this.trigger.disabled = this.select.disabled
    this.labelEl.textContent = selectedOpt?.textContent?.trim() || '請選擇…'
    this.trigger.title = this.labelEl.textContent

    const dotColor = selectedOpt?.dataset.dot || ''
    if (dotColor) {
      this.dotEl.style.background = dotColor
      this.dotEl.hidden = false
    } else {
      this.dotEl.hidden = true
    }

    if (this.isOpen) {
      this.renderOptions()
      this.positionMenu()
    }
  }

  toggle(): void {
    if (this.isOpen) this.close(true)
    else this.open()
  }

  open(): void {
    if (this.select.disabled || this.isOpen) return
    if (activeInstance && activeInstance !== this) {
      activeInstance.close(false)
    }
    this.isOpen = true
    activeInstance = this
    this.trigger.setAttribute('aria-expanded', 'true')
    this.trigger.classList.add('is-open')

    this.renderOptions()
    this.menu.hidden = false
    this.positionMenu()

    // 捲動到目前選中項
    const selectedIdx = this.optionEls.findIndex((el) => el.getAttribute('aria-selected') === 'true')
    this.setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0, true)

    window.addEventListener('pointerdown', this.onOutsidePointerDown, true)
    window.addEventListener('resize', this.onViewportChange)
    window.addEventListener('scroll', this.onViewportChange, true)
  }

  close(restoreFocus: boolean): void {
    if (!this.isOpen) return
    this.isOpen = false
    if (activeInstance === this) activeInstance = null
    this.trigger.setAttribute('aria-expanded', 'false')
    this.trigger.classList.remove('is-open')
    this.menu.hidden = true

    window.removeEventListener('pointerdown', this.onOutsidePointerDown, true)
    window.removeEventListener('resize', this.onViewportChange)
    window.removeEventListener('scroll', this.onViewportChange, true)

    if (restoreFocus && this.trigger.isConnected) {
      this.trigger.focus()
    }
  }

  private renderOptions(): void {
    this.menu.replaceChildren()
    this.optionEls = []
    const opts = Array.from(this.select.options)
    const currentVal = this.select.value

    opts.forEach((opt, idx) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'cs-option'
      btn.setAttribute('role', 'option')
      btn.dataset.value = opt.value
      const isSelected = opt.value === currentVal
      btn.setAttribute('aria-selected', isSelected ? 'true' : 'false')
      if (opt.disabled) btn.disabled = true

      const left = document.createElement('span')
      left.className = 'cs-option-left'

      if (opt.dataset.dot) {
        const dot = document.createElement('span')
        dot.className = 'cs-dot'
        dot.style.background = opt.dataset.dot
        left.append(dot)
      }

      const txt = document.createElement('span')
      txt.className = 'cs-option-text'
      txt.textContent = opt.textContent?.trim() || ''
      left.append(txt)

      btn.append(left)
      if (isSelected) {
        btn.insertAdjacentHTML('beforeend', CHECK_SVG)
      }

      btn.addEventListener('pointerenter', () => {
        if (!btn.disabled) this.setActiveIndex(idx, false)
      })
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!btn.disabled) this.selectValue(opt.value)
      })

      this.menu.append(btn)
      this.optionEls.push(btn)
    })
  }

  private selectValue(value: string): void {
    const changed = this.select.value !== value
    this.select.value = value
    this.sync()
    this.close(true)
    if (changed) {
      this.select.dispatchEvent(new Event('change', { bubbles: true }))
    }
  }

  private setActiveIndex(index: number, scrollIntoView: boolean): void {
    if (this.optionEls.length === 0) {
      this.activeIndex = -1
      return
    }
    const clamped = Math.max(0, Math.min(this.optionEls.length - 1, index))
    this.activeIndex = clamped
    this.optionEls.forEach((el, i) => {
      el.classList.toggle('is-active', i === clamped)
    })
    if (scrollIntoView) {
      this.optionEls[clamped]?.scrollIntoView({ block: 'nearest' })
    }
  }

  private positionMenu(): void {
    const rect = this.trigger.getBoundingClientRect()
    const gap = 6
    const maxH = 248
    const minW = Math.max(rect.width, 160)
    const spaceBelow = window.innerHeight - rect.bottom - gap - 10
    const spaceAbove = rect.top - gap - 10

    this.menu.style.minWidth = `${Math.round(minW)}px`
    this.menu.style.maxWidth = `${Math.min(Math.max(rect.width + 80, 320), window.innerWidth - 20)}px`

    const menuHeight = Math.min(this.menu.scrollHeight || maxH, maxH)
    const openUp = spaceBelow < Math.min(menuHeight, 160) && spaceAbove > spaceBelow
    const availableH = Math.max(100, Math.min(maxH, openUp ? spaceAbove : spaceBelow))
    this.menu.style.maxHeight = `${Math.round(availableH)}px`

    const actualH = Math.min(this.menu.scrollHeight, availableH)
    const top = openUp ? Math.max(10, rect.top - actualH - gap) : Math.min(window.innerHeight - actualH - 10, rect.bottom + gap)
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - minW - 10))

    this.menu.style.top = `${Math.round(top)}px`
    this.menu.style.left = `${Math.round(left)}px`
    this.menu.dataset.side = openUp ? 'top' : 'bottom'
  }

  private readonly onOutsidePointerDown = (e: PointerEvent): void => {
    const target = e.target as Node | null
    if (!target) return
    if (this.trigger.contains(target) || this.menu.contains(target)) return
    this.close(false)
  }

  private readonly onViewportChange = (e: Event): void => {
    if (!this.isOpen) return
    // 若是在選單自身內部的捲動，不關閉也不重算
    if (e.target instanceof Node && this.menu.contains(e.target)) return
    this.positionMenu()
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (!this.isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        this.open()
      }
      return
    }

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        this.setActiveIndex((this.activeIndex + 1) % this.optionEls.length, true)
        break
      case 'ArrowUp':
        e.preventDefault()
        this.setActiveIndex((this.activeIndex - 1 + this.optionEls.length) % this.optionEls.length, true)
        break
      case 'Home':
        e.preventDefault()
        this.setActiveIndex(0, true)
        break
      case 'End':
        e.preventDefault()
        this.setActiveIndex(this.optionEls.length - 1, true)
        break
      case 'Enter':
      case ' ': {
        e.preventDefault()
        const target = this.optionEls[this.activeIndex]
        if (target && !target.disabled) {
          this.selectValue(target.dataset.value ?? '')
        }
        break
      }
      case 'Escape':
        e.preventDefault()
        e.stopPropagation()
        this.close(true)
        break
      case 'Tab':
        this.close(false)
        break
    }
  }
}

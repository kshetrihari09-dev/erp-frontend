/**
 * Test helper: jsdom has no layout, so give the invoice items container a believable one.
 *   container (.pos-table-wrap): top 100, height 300, sticky header 40 → visible rows area is y 140…400
 *   every <tr data-row-id> is 50px tall, stacked in DOM order; scrollHeight = header + rows·50
 * scrollTo() on an element is recorded (and clamped like a browser would), and window.scrollTo / scrollIntoView are spied on
 * so tests can prove the page itself is never scrolled. Also provides a controllable matchMedia for the breakpoint.
 */
import { vi } from 'vitest'

const TOP = 100, HEIGHT = 300, HEADER = 40, ROW = 50

export function installScrollGeometry() {
  const tops = new WeakMap<Element, number>()
  const scrollTo = vi.fn()
  const windowScrollTo = vi.fn(), scrollIntoView = vi.fn()
  const proto = HTMLElement.prototype as any
  const saved = {
    rect: proto.getBoundingClientRect, scrollTo: proto.scrollTo, scrollIntoView: (Element.prototype as any).scrollIntoView,
    winScrollTo: window.scrollTo,
    scrollTop: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop'),
    clientHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight'),
    scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight'),
  }
  // the INNER wrap holds the table and is the scroller; the page's outer `.pos-table-wrap.pos-desktop-only` is just a frame
  const isWrap = (el: Element) => !!el.classList?.contains('pos-table-wrap') && !el.classList.contains('pos-desktop-only')
  const rowCount = (wrap: Element) => wrap.querySelectorAll('tbody > tr[data-row-id]').length
  const maxTop = (wrap: Element) => Math.max(0, HEADER + rowCount(wrap) * ROW - HEIGHT)
  const rect = (top: number, h: number) => ({ top, bottom: top + h, height: h, left: 0, right: 800, width: 800, x: 0, y: top, toJSON() {} })

  proto.getBoundingClientRect = function (this: HTMLElement) {
    if (isWrap(this)) return rect(TOP, HEIGHT)
    if (this.tagName === 'THEAD') return rect(TOP, HEADER)
    const wrap = this.closest?.('.pos-table-wrap:not(.pos-desktop-only)')
    if (wrap && this.tagName === 'TR' && this.hasAttribute('data-row-id')) {
      const idx = Array.from(this.parentElement!.children).indexOf(this)
      return rect(TOP + HEADER + idx * ROW - (tops.get(wrap) ?? 0), ROW)
    }
    return saved.rect.call(this)
  }
  Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, get() { return tops.get(this) ?? 0 }, set(v) { tops.set(this, v) } })
  Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get() { return isWrap(this) ? HEIGHT : 0 } })
  Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get() { return isWrap(this) ? HEADER + rowCount(this) * ROW : 0 } })
  proto.scrollTo = function (this: HTMLElement, arg: ScrollToOptions) {
    scrollTo.call(this, arg)
    tops.set(this, Math.min(Math.max(0, Number(arg.top)), maxTop(this)))
  }
  ;(Element.prototype as any).scrollIntoView = scrollIntoView
  window.scrollTo = windowScrollTo as any

  return {
    scrollTo, windowScrollTo, scrollIntoView,
    scrollTopOf: (el: Element) => tops.get(el) ?? 0,
    setScrollTop: (el: Element, v: number) => tops.set(el, v),
    /** y-range a row currently occupies, as the user would see it */
    rowRange: (row: Element) => { const r = (row as HTMLElement).getBoundingClientRect(); return [r.top, r.bottom] as const },
    visibleRange: [TOP + HEADER, TOP + HEIGHT] as const,
    restore() {
      proto.getBoundingClientRect = saved.rect; proto.scrollTo = saved.scrollTo
      ;(Element.prototype as any).scrollIntoView = saved.scrollIntoView; window.scrollTo = saved.winScrollTo
      for (const k of ['scrollTop', 'clientHeight', 'scrollHeight'] as const) {
        if (saved[k]) Object.defineProperty(Element.prototype, k, saved[k]!); else delete (Element.prototype as any)[k]
      }
    },
  }
}

/** window.matchMedia driven by a settable viewport width; fires `change` listeners like a real browser when it is crossed. */
export function installMatchMedia(initialWidth: number) {
  let width = initialWidth
  const lists = new Set<{ query: string; mql: any; listeners: Set<() => void>; last: boolean }>()
  const test = (q: string) => { const m = /min-width:\s*(\d+)px/.exec(q); return m ? width >= Number(m[1]) : false }
  const original = window.matchMedia
  const removed = vi.fn()
  window.matchMedia = ((query: string) => {
    const entry: any = { query, listeners: new Set<() => void>() }
    entry.mql = {
      get matches() { return test(query) }, media: query,
      addEventListener: (_: string, cb: () => void) => entry.listeners.add(cb),
      removeEventListener: (_: string, cb: () => void) => { removed(); entry.listeners.delete(cb) },
      addListener: (cb: () => void) => entry.listeners.add(cb), removeListener: (cb: () => void) => entry.listeners.delete(cb),
    }
    entry.last = test(query); lists.add(entry)
    return entry.mql
  }) as any
  return {
    setWidth(w: number) {
      width = w
      for (const e of lists) { const now = test(e.query); if (now !== e.last) { e.last = now; e.listeners.forEach(cb => cb()) } }
    },
    removed,
    listenerCount: () => Array.from(lists).reduce((n, e) => n + e.listeners.size, 0),
    restore() { window.matchMedia = original },
  }
}

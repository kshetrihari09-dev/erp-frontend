/**
 * ProductSearchCell — where the portaled product list (.psc-dropdown / ul.psc-list) is placed.
 * The list must always be fully usable inside the window on tablet/desktop widths; phones keep their old placement.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('@/offline/OfflineProvider', () => ({ useOffline: () => ({ isOnline: true }) }))
vi.mock('@/services/api', async (orig) => {
  const actual: any = await orig()
  return { ...actual, productsAPI: { ...actual.productsAPI, search: () => Promise.resolve({ data: { data: [] } }) } }
})

import ProductSearchCell from './ProductSearchCell'

let rect = { top: 600, bottom: 636, left: 100, width: 300 }
const realRect = HTMLElement.prototype.getBoundingClientRect
const win = (w: number, h: number) => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: w }); Object.defineProperty(window, 'innerHeight', { configurable: true, value: h }) }

beforeEach(() => {
  rect = { top: 600, bottom: 636, left: 100, width: 300 }
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList?.contains('psc-root')) return { ...rect, right: rect.left + rect.width, height: rect.bottom - rect.top, x: rect.left, y: rect.top, toJSON() {} } as DOMRect
    return realRect.call(this)
  }
})
afterEach(() => { HTMLElement.prototype.getBoundingClientRect = realRect })

const open = () => {
  render(<ProductSearchCell value="" products={[]} onChange={() => {}} />)
  fireEvent.click(document.querySelector('.psc-trigger')!)
  return document.querySelector('.psc-dropdown') as HTMLElement
}
const px = (v: string) => (v === '' ? null : parseFloat(v))

describe('desktop / tablet widths (≥768px)', () => {
  test('room below → opens right under the cell, as it always did', () => {
    win(1440, 1300); rect = { top: 899, bottom: 935, left: 100, width: 300 }
    const d = open()
    expect(px(d.style.top)).toBe(939); expect(d.style.bottom).toBe('')
    expect(px(d.style.maxHeight)).toBe(270)
  })

  test('cell near the bottom of the window → the list flips ABOVE it and stays fully on screen', () => {
    win(1440, 800); rect = { top: 715, bottom: 751, left: 100, width: 300 }
    const d = open()
    expect(d.style.top).toBe('')
    expect(px(d.style.bottom)).toBe(800 - 715 + 4)                    // anchored just above the cell
    const h = px(d.style.maxHeight)!
    expect(h).toBeLessThanOrEqual(270)
    expect(715 - 4 - h).toBeGreaterThanOrEqual(0)                     // top edge inside the window
  })

  test('little room on both sides → height is capped to the roomier side, never taller than the room', () => {
    win(1280, 400); rect = { top: 150, bottom: 186, left: 100, width: 300 }      // 202 below, 138 above
    const d = open()
    expect(px(d.style.top)).toBe(190)
    expect(px(d.style.maxHeight)).toBe(400 - 186 - 4 - 8)             // exactly the room below (202)
  })

  test('the list itself is capped inside the dropdown so its own scrollbar is the one that works', () => {
    win(1440, 800); rect = { top: 715, bottom: 751, left: 100, width: 300 }
    open()
    const list = document.querySelector('.psc-list') as HTMLElement
    expect(px(list.style.maxHeight)).toBeLessThanOrEqual(260)
    expect(px(list.style.maxHeight)).toBeGreaterThan(0)
  })

  test('never wider than the window: a cell near the right edge shifts the list left', () => {
    win(1024, 800); rect = { top: 100, bottom: 136, left: 900, width: 100 }      // list is ≥ 280px wide
    const d = open()
    expect(px(d.style.left)! + px(d.style.width)!).toBeLessThanOrEqual(1024 - 8)
  })

  test('stays glued to the cell when the table scrolls while it is open (and re-evaluates the side)', () => {
    win(1440, 800); rect = { top: 300, bottom: 336, left: 100, width: 300 }
    const d = open()
    expect(px(d.style.top)).toBe(340)
    rect = { top: 715, bottom: 751, left: 100, width: 300 }              // the cell moved down the screen
    act(() => { window.dispatchEvent(new Event('scroll')) })
    expect(d.style.top).toBe(''); expect(px(d.style.bottom)).toBe(89)
  })
})

describe('phones (<768px) are unchanged', () => {
  test.each([375, 414, 767])('%ipx: top-anchored under the cell with no extra height rules (the CSS 50vh cap applies as before)', (w) => {
    win(w, 700); rect = { top: 640, bottom: 676, left: 12, width: 200 }
    const d = open()
    expect(px(d.style.top)).toBe(680)
    expect(d.style.bottom).toBe(''); expect(d.style.maxHeight).toBe('')
    expect((document.querySelector('.psc-list') as HTMLElement).style.maxHeight).toBe('')
  })
})

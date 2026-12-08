/**
 * Auto-scroll to the selected invoice row — Sales page, desktop/laptop only.
 * Real InvoiceRowsTable + useRowAutoScroll; layout is faked by test/scrollGeometry.ts (jsdom has none).
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, waitFor } from '@testing-library/react'
import { useState } from 'react'
import InvoiceRowsTable, { newRow, type InvoiceRow } from '@/components/forms/InvoiceRowsTable'
import { revealRowInContainer, useRowAutoScroll, DESKTOP_MIN_WIDTH_PX } from './useRowAutoScroll'
import { installScrollGeometry, installMatchMedia } from '@/test/scrollGeometry'

vi.mock('@/offline/OfflineProvider', () => ({ useOffline: () => ({ isOnline: true, enqueueOfflineSale: vi.fn() }) }))

let geo: ReturnType<typeof installScrollGeometry>
let mm: ReturnType<typeof installMatchMedia>
beforeEach(() => { geo = installScrollGeometry(); mm = installMatchMedia(1440) })
afterEach(() => { geo.restore(); mm.restore() })

const filled = (n: number): InvoiceRow[] => Array.from({ length: n }, (_, i) => ({ ...newRow(), _id: i + 1, product_id: `p${i + 1}`, product_name: `Product ${i + 1}`, qty: 1, rate: 10, amount: 10 }))
const blank = (id: number): InvoiceRow => ({ ...newRow(), _id: id })

let api!: { setRows: (f: (r: InvoiceRow[]) => InvoiceRow[]) => void; setFlash: (id?: number) => void }
function Harness({ initial, enabled = true }: { initial: InvoiceRow[]; enabled?: boolean }) {
  const [rows, setRows] = useState(initial)
  const [flash, setFlash] = useState<number | undefined>(undefined)
  api = { setRows: f => setRows(f), setFlash }
  return <InvoiceRowsTable rows={rows} products={[]} onChange={setRows} onProductsChange={() => {}} flashRowId={flash} autoScrollToSelected={enabled} />
}
const wrap = (c: HTMLElement) => c.querySelector('.pos-table-wrap') as HTMLElement
const rowEl = (c: HTMLElement, id: number) => c.querySelector(`tr[data-row-id="${id}"]`) as HTMLElement
const frames = () => act(async () => { await new Promise(r => setTimeout(r, 60)) })
const pick = (id: number, product = `p${id}`) => act(() => api.setRows(rs => rs.map(r => r._id === id ? { ...r, product_id: product, product_name: product } : r)))
const inView = (el: Element) => { const [t, b] = geo.rowRange(el); const [vt, vb] = geo.visibleRange; return t >= vt - 0.5 && b <= vb + 0.5 }

describe('revealRowInContainer (pure geometry)', () => {
  const setup = (rows = 10) => {
    const { container } = render(<Harness initial={filled(rows)} />)
    return { w: wrap(container), c: container }
  }

  test('row already fully visible → nothing happens', () => {
    const { w, c } = setup()
    expect(revealRowInContainer(w, rowEl(c, 2))).toBe(false)
    expect(geo.scrollTo).not.toHaveBeenCalled()
  })

  test('row below the fold → scrolls just far enough (plus a small margin), smoothly, on the container only', () => {
    const { w, c } = setup()
    const row = rowEl(c, 8)                                     // y 490…540, viewport bottom is 400
    expect(revealRowInContainer(w, row)).toBe(true)
    expect(geo.scrollTo).toHaveBeenCalledTimes(1)
    expect(geo.scrollTo.mock.contexts[0]).toBe(w)
    expect(geo.scrollTo.mock.calls[0][0]).toEqual({ top: 144, behavior: 'smooth' })   // 540 − 400 + 4
    expect(inView(row)).toBe(true)
  })

  test('row above the viewport, or hidden under the sticky header → scrolls up to show it fully', () => {
    const { w, c } = setup()
    geo.setScrollTop(w, 200)
    expect(revealRowInContainer(w, rowEl(c, 1))).toBe(true)
    expect(geo.scrollTo.mock.calls[0][0]).toEqual({ top: 0, behavior: 'smooth' })        // row 1 sat at y −60: up by 204 → clamped to the top
    expect(inView(rowEl(c, 1))).toBe(true)
    // partially under the header (top edge hidden by 20px)
    geo.scrollTo.mockClear(); geo.setScrollTop(w, 70)           // row 2 spans 190-70=120…170 → 20px under the 140px header line
    expect(revealRowInContainer(w, rowEl(c, 2))).toBe(true)
    expect(inView(rowEl(c, 2))).toBe(true)
  })

  test('the next (blank) row is revealed too when both fit; if both cannot fit, the selected row wins', () => {
    const { w, c } = setup(10)
    const row = rowEl(c, 8), next = rowEl(c, 9)
    revealRowInContainer(w, row, { extendTo: next })
    expect(inView(row)).toBe(true); expect(inView(next)).toBe(true)
  })

  test('nothing to scroll (all rows fit) → no-op', () => {
    const { w, c } = setup(3)
    expect(revealRowInContainer(w, rowEl(c, 3))).toBe(false)
    expect(geo.scrollTo).not.toHaveBeenCalled()
  })
})

describe('triggers', () => {
  test('picking a product on the blank last row scrolls the container to it (and its next row); the browser window is never scrolled', async () => {
    const { container } = render(<Harness initial={[...filled(8), blank(100)]} />)
    await frames(); expect(geo.scrollTo).not.toHaveBeenCalled()              // mounting scrolls nothing
    act(() => api.setRows(rs => rs.map(r => r._id === 100 ? { ...r, product_id: 'pNew', product_name: 'New' } : r).concat(blank(101))))
    await waitFor(() => expect(geo.scrollTo).toHaveBeenCalledTimes(1))
    expect(geo.scrollTo.mock.contexts[0]).toBe(wrap(container))
    expect(geo.scrollTo.mock.calls[0][0].behavior).toBe('smooth')
    expect(inView(rowEl(container, 100))).toBe(true); expect(inView(rowEl(container, 101))).toBe(true)
    expect(geo.windowScrollTo).not.toHaveBeenCalled(); expect(geo.scrollIntoView).not.toHaveBeenCalled()
  })

  test('adding several products one after another reveals each new row, once each', async () => {
    const { container } = render(<Harness initial={[...filled(6), blank(100)]} />)
    let nextId = 101
    for (let i = 0; i < 4; i++) {
      const id = i === 0 ? 100 : nextId - 1
      act(() => api.setRows(rs => rs.map(r => r._id === id ? { ...r, product_id: `n${i}`, product_name: `n${i}` } : r).concat(i < 3 ? [blank(nextId++)] : [])))
      await frames()
      expect(inView(rowEl(container, id))).toBe(true)
    }
    expect(geo.scrollTo.mock.calls.length).toBeLessThanOrEqual(4)
    expect(geo.windowScrollTo).not.toHaveBeenCalled()
  })

  test('a product picked on a row that is already visible does not scroll anything', async () => {
    render(<Harness initial={[...filled(2), blank(100), ...filled(0)]} />)
    await frames()
    pick(100); await frames()
    expect(geo.scrollTo).not.toHaveBeenCalled()
  })

  test('changing the product on an existing row (search / history / dropdown) scrolls to it when it is out of view', async () => {
    const { container } = render(<Harness initial={filled(10)} />)
    pick(9, 'other'); await waitFor(() => expect(geo.scrollTo).toHaveBeenCalledTimes(1))
    expect(inView(rowEl(container, 9))).toBe(true)
  })

  test('selecting a product that is already on the invoice (scan re-selects it: the row flashes) reveals that row', async () => {
    const { container } = render(<Harness initial={filled(10)} />)
    act(() => geo.setScrollTop(wrap(container), 240))                           // user is looking at the bottom
    act(() => api.setFlash(1))
    await waitFor(() => expect(geo.scrollTo).toHaveBeenCalledTimes(1))
    expect(inView(rowEl(container, 1))).toBe(true)
    act(() => api.setFlash(undefined)); await frames()                           // the flash clearing is not a selection
    expect(geo.scrollTo).toHaveBeenCalledTimes(1)
  })

  test('editing quantity / rate / bonus, or deleting a row, never scrolls — even when the user has scrolled elsewhere', async () => {
    const { container } = render(<Harness initial={filled(10)} />)
    act(() => geo.setScrollTop(wrap(container), 120))                           // the user scrolled by hand
    act(() => api.setRows(rs => rs.map(r => r._id === 9 ? { ...r, qty: 7, amount: 70 } : r))); await frames()
    act(() => api.setRows(rs => rs.map(r => r._id === 10 ? { ...r, rate: 55, bonus: 2, cc_pct: 3 } : r))); await frames()
    act(() => api.setRows(rs => rs.filter(r => r._id !== 5))); await frames()
    expect(geo.scrollTo).not.toHaveBeenCalled()
    expect(geo.scrollTopOf(wrap(container))).toBe(120)                          // manual position untouched
  })

  test('re-rendering with identical products (new array, same data) does not scroll again', async () => {
    render(<Harness initial={[...filled(9), blank(100)]} />)
    pick(100); await waitFor(() => expect(geo.scrollTo).toHaveBeenCalledTimes(1))
    for (let i = 0; i < 5; i++) { act(() => api.setRows(rs => rs.map(r => ({ ...r })))); await frames() }
    expect(geo.scrollTo).toHaveBeenCalledTimes(1)
  })

  test('autoScrollToSelected off (Purchase / Receive) → never scrolls, even on a desktop', async () => {
    render(<Harness initial={filled(10)} enabled={false} />)
    pick(9, 'x'); act(() => api.setFlash(10)); await frames()
    expect(geo.scrollTo).not.toHaveBeenCalled()
  })
})

describe('desktop / laptop only', () => {
  test('breakpoint is the app\'s existing desktop layout start (1200px)', () => { expect(DESKTOP_MIN_WIDTH_PX).toBe(1200) })

  test.each([1920, 1440, 1280, 1200])('%ipx wide (desktop / laptop): scrolls', async (w) => {
    mm.setWidth(w)
    render(<Harness initial={filled(10)} />)
    pick(9, 'x'); await waitFor(() => expect(geo.scrollTo).toHaveBeenCalledTimes(1))
  })

  test.each([1199, 1024, 768, 414, 375])('%ipx wide (tablet / phone): never scrolls, selection itself still works', async (w) => {
    mm.setWidth(w)
    const { container } = render(<Harness initial={filled(10)} />)
    pick(9, 'changed'); act(() => api.setFlash(10)); await frames()
    expect(geo.scrollTo).not.toHaveBeenCalled(); expect(geo.windowScrollTo).not.toHaveBeenCalled(); expect(geo.scrollIntoView).not.toHaveBeenCalled()
    expect(rowEl(container, 9)).toBeTruthy()
  })

  test('resizing the window across the breakpoint switches it off and on live, with no stale listeners', async () => {
    const { unmount } = render(<Harness initial={filled(12)} />)
    pick(9, 'a'); await waitFor(() => expect(geo.scrollTo).toHaveBeenCalledTimes(1))
    act(() => mm.setWidth(1024)); geo.scrollTo.mockClear()                      // shrink to tablet
    pick(11, 'b'); await frames(); expect(geo.scrollTo).not.toHaveBeenCalled()
    act(() => mm.setWidth(1600))                                                // back to desktop
    pick(12, 'c'); await waitFor(() => expect(geo.scrollTo).toHaveBeenCalledTimes(1))
    unmount()
    expect(mm.listenerCount()).toBe(0)                                          // media-query listener released
  })
})

describe('async rows and cleanup', () => {
  function Probe({ ids, products }: { ids: number[]; products: Record<number, string> }) {
    const ref = { current: document.getElementById('probe-wrap') as HTMLElement | null }
    useRowAutoScroll({ enabled: true, containerRef: { get current() { return ref.current ?? document.getElementById('probe-wrap') } } as any, rows: ids.map(id => ({ _id: id, product_id: products[id] || '' })) })
    return null
  }
  const dom = () => {
    document.body.innerHTML = '<div class="pos-table-wrap" id="probe-wrap"><table><thead><tr><th>h</th></tr></thead><tbody id="tb"></tbody></table></div>'
    const tb = document.getElementById('tb')!
    const add = (id: number) => { const tr = document.createElement('tr'); tr.setAttribute('data-row-id', String(id)); tb.appendChild(tr) }
    for (let i = 1; i <= 8; i++) add(i)
    return { add }
  }

  test('a row that renders a moment AFTER its product was set is still revealed (waits for it, then stops watching)', async () => {
    const { add } = dom()
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
    const { rerender } = render(<Probe ids={[1, 2, 3, 4, 5, 6, 7, 8]} products={{}} />)
    rerender(<Probe ids={[1, 2, 3, 4, 5, 6, 7, 8, 9]} products={{ 9: 'late' }} />)       // state says row 9 has a product; its <tr> is not in the DOM yet
    await act(async () => { await new Promise(r => setTimeout(r, 60)) })
    expect(geo.scrollTo).not.toHaveBeenCalled()
    await act(async () => { add(9); await new Promise(r => setTimeout(r, 60)) })          // loading finished → row appears
    await waitFor(() => expect(geo.scrollTo).toHaveBeenCalledTimes(1))
    expect(disconnect).toHaveBeenCalled()
    disconnect.mockRestore()
  })

  test('unmounting while still waiting releases the observer and never scrolls afterwards', async () => {
    const { add } = dom()
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
    const { rerender, unmount } = render(<Probe ids={[1, 2, 3, 4, 5, 6, 7, 8]} products={{}} />)
    rerender(<Probe ids={[1, 2, 3, 4, 5, 6, 7, 8, 9]} products={{ 9: 'late' }} />)
    await act(async () => { await new Promise(r => setTimeout(r, 40)) })
    unmount()
    expect(disconnect).toHaveBeenCalled()
    add(9); await new Promise(r => setTimeout(r, 60))
    expect(geo.scrollTo).not.toHaveBeenCalled()
    disconnect.mockRestore()
  })

  test('a newer selection replaces a pending one (never two reveals racing)', async () => {
    const { container } = render(<Harness initial={filled(12)} />)
    pick(9, 'a'); pick(12, 'b')                                                           // two picks before the frame fires
    await frames()
    expect(geo.scrollTo).toHaveBeenCalledTimes(1)
    expect(inView(rowEl(container, 12))).toBe(true)
  })
})

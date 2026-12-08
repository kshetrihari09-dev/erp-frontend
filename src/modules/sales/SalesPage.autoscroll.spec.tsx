/**
 * Sales page — auto-scroll to the selected product, end to end on the real page.
 * Scans and manual edits go through the real SalesPage + InvoiceRowsTable; only HTTP, the scanner input and the customer
 * picker are stubs (same approach as SalesPage.navigation.spec.tsx), and layout is faked (test/scrollGeometry.ts).
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { installScrollGeometry, installMatchMedia } from '@/test/scrollGeometry'

const h = vi.hoisted(() => ({ scan: (_p: any) => {} }))
const PRODUCTS: any[] = Array.from({ length: 12 }, (_, i) => ({ id: `p${i + 1}`, name: `Product ${i + 1}`, item_code: `P${i + 1}`, unit: 'Strip', sales_rate: 10 + i, mrp: 20, current_stock: 100 }))

vi.mock('@/components/forms/UnifiedProductInput', async () => {
  const React = await import('react')
  return { default: React.forwardRef((props: any, ref: any) => {
    h.scan = props.onProductResolved
    React.useImperativeHandle(ref, () => ({ focus() {}, focusSilently() {} }))
    return null
  }) }
})
vi.mock('@/components/forms/CustomerSelect', () => ({ default: () => null }))
vi.mock('@/components/scanner/ProductNotFoundDialog', () => ({ default: () => null }))
vi.mock('@/components/cloudStorage/AutoCloudBackup', () => ({ default: () => null }))
vi.mock('@/modules/creditRisk/CreditRiskBillingCheck', () => ({ CreditRiskBillingCheck: () => null }))
vi.mock('@/components/forms/FiscalYearHint', () => ({ default: () => null, useFiscalYearCheck: () => ({ ok: true, loading: false }) }))
vi.mock('@/utils/beep', () => ({ playSuccessBeep: vi.fn(), playErrorBeep: vi.fn() }))
vi.mock('@/offline/OfflineProvider', () => ({ useOffline: () => ({ isOnline: true, enqueueOfflineSale: vi.fn() }) }))
vi.mock('@/services/api', async (orig) => {
  const actual: any = await orig()
  const ok = (data: any, extra: any = {}) => Promise.resolve({ data: { success: true, data, ...extra } })
  return {
    ...actual,
    salesAPI: { ...actual.salesAPI, list: () => ok([], { pagination: { total: 0, page: 1, limit: 20, totalPages: 1 } }), get: () => ok(null) },
    partiesAPI: { ...actual.partiesAPI, customers: () => ok([]) },
    productsAPI: { ...actual.productsAPI, list: () => ok(PRODUCTS), search: () => ok(PRODUCTS) },
    stockAPI: { ...actual.stockAPI, batches: () => ok([]), productHistory: () => ok([]) },
  }
})

import SalesPage from './SalesPage'

let geo: ReturnType<typeof installScrollGeometry>
let mm: ReturnType<typeof installMatchMedia>
beforeEach(() => {
  geo = installScrollGeometry(); mm = installMatchMedia(1440)
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return document.body } })
})
afterEach(() => { geo.restore(); mm.restore() })

const renderPage = () => render(<MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SalesPage /></QueryClientProvider></MemoryRouter>)
const wrapOf = (c: HTMLElement) => c.querySelector('.pos-desktop-only .pos-table-wrap') as HTMLElement      // the inner wrap that holds the <table>
const rowsOf = (c: HTMLElement) => Array.from(wrapOf(c).querySelectorAll('tbody > tr[data-row-id]')) as HTMLElement[]
const scan = (p: any) => act(() => { h.scan(p) })
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 120)) })
const inView = (el: Element) => { const [t, b] = geo.rowRange(el); const [vt, vb] = geo.visibleRange; return t >= vt - 0.5 && b <= vb + 0.5 }

describe('Sales page auto-scroll (desktop / laptop)', () => {
  test('scanning product after product keeps the newest row in view; only the items container scrolls, smoothly', async () => {
    const { container } = renderPage(); await settle()
    for (const p of PRODUCTS.slice(0, 9)) { scan(p); await settle() }
    const rows = rowsOf(container)
    expect(rows.length).toBeGreaterThanOrEqual(9)
    expect(geo.scrollTo).toHaveBeenCalled()
    for (const ctx of geo.scrollTo.mock.contexts) expect(ctx).toBe(wrapOf(container))
    for (const [arg] of geo.scrollTo.mock.calls) expect(arg.behavior).toBe('smooth')
    expect(inView(rows[8])).toBe(true)                                    // the 9th product, newly added at the bottom
    expect(geo.windowScrollTo).not.toHaveBeenCalled(); expect(geo.scrollIntoView).not.toHaveBeenCalled()
  })

  test('the first few products fit on screen → no scrolling at all; scrolling only starts once rows go out of view', async () => {
    renderPage(); await settle()
    for (const p of PRODUCTS.slice(0, 3)) { scan(p); await settle() }
    expect(geo.scrollTo).not.toHaveBeenCalled()
  })

  test('re-scanning a product that is already on the invoice brings its row back into view', async () => {
    const { container } = renderPage(); await settle()
    for (const p of PRODUCTS.slice(0, 9)) { scan(p); await settle() }
    const first = rowsOf(container)[0]
    expect(inView(first)).toBe(false)                                     // scrolled away from the top
    geo.scrollTo.mockClear()
    scan(PRODUCTS[0]); await settle()
    expect(geo.scrollTo).toHaveBeenCalledTimes(1)
    expect(inView(first)).toBe(true)
  })

  test('editing quantity and rate afterwards does not scroll, and keeps the user\'s own scroll position', async () => {
    const { container } = renderPage(); await settle()
    for (const p of PRODUCTS.slice(0, 9)) { scan(p); await settle() }
    act(() => geo.setScrollTop(wrapOf(container), 60))
    geo.scrollTo.mockClear()
    const qty = rowsOf(container)[7].querySelector('.pos-qty-input') as HTMLInputElement
    fireEvent.change(qty, { target: { value: '12' } }); await settle()
    const rateInput = Array.from(rowsOf(container)[6].querySelectorAll('input')).find(i => i.type === 'number' && i !== qty) as HTMLInputElement | undefined
    if (rateInput) { fireEvent.change(rateInput, { target: { value: '33' } }); await settle() }
    expect(geo.scrollTo).not.toHaveBeenCalled()
    expect(geo.scrollTopOf(wrapOf(container))).toBe(60)
  })

  test('resizing from laptop to tablet width stops auto-scrolling immediately, and back again starts it', async () => {
    const { container } = renderPage(); await settle()
    for (const p of PRODUCTS.slice(0, 7)) { scan(p); await settle() }
    act(() => mm.setWidth(1024)); geo.scrollTo.mockClear()
    for (const p of PRODUCTS.slice(7, 10)) { scan(p); await settle() }
    expect(geo.scrollTo).not.toHaveBeenCalled()
    act(() => mm.setWidth(1366))
    scan(PRODUCTS[10]); await settle()
    expect(geo.scrollTo).toHaveBeenCalled()
    expect(rowsOf(container).length).toBeGreaterThanOrEqual(11)
  })
})

describe('tablet and phone layouts behave exactly as before', () => {
  test.each([1199, 1024, 768, 414, 375])('%ipx: products are added as usual, nothing is ever scrolled', async (w) => {
    mm.setWidth(w)
    const { container } = renderPage(); await settle()
    for (const p of PRODUCTS.slice(0, 10)) { scan(p); await settle() }
    scan(PRODUCTS[0]); await settle()                                      // re-scan too
    expect(rowsOf(container).length).toBeGreaterThanOrEqual(10)            // selection / adding rows unaffected
    expect(geo.scrollTo).not.toHaveBeenCalled(); expect(geo.windowScrollTo).not.toHaveBeenCalled(); expect(geo.scrollIntoView).not.toHaveBeenCalled()
  })
})

describe('desktop CSS', () => {
  test('the bounded height + sticky header exist only inside a ≥1200px media query scoped to the Sales table', async () => {
    const css = (await import('node:fs')).readFileSync('src/styles/globals.css', 'utf8')
    const block = css.slice(css.indexOf('INVOICE ITEMS: OWN SCROLL AREA ON DESKTOP'))
    const media = block.slice(block.indexOf('@media'))
    expect(media.startsWith('@media (min-width: 1200px)')).toBe(true)
    const inner = media.slice(media.indexOf('{') + 1)
    expect(inner).toMatch(/\.pos-theme\.sales-two-step \.pos-desktop-only \.pos-table-wrap\s*\{[^}]*max-height:[^}]*overflow-y:\s*auto/)
    expect(inner).toMatch(/\.pos-table thead th\s*\{[^}]*position:\s*sticky/)
    // nothing about this feature outside that media query
    expect(block.slice(0, block.indexOf('@media'))).not.toMatch(/max-height|position:\s*sticky/)
  })
})

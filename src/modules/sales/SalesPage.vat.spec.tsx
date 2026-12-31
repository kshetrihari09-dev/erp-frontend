/**
 * Sales page — every product row has a VAT % field (starts from the product, editable) and the summary shows the VAT included.
 *
 * Drives the REAL SalesPage, InvoiceRowsTable, BatchSelect, BatchSelectionPopup and ProductHistoryPopup. Replaced: the HTTP layer
 * (products / batches / history), the scanner input and customer picker (stubs that hand the page exactly what the real ones do),
 * and jsdom's missing layout (`offsetParent`, which BatchSelect uses to tell the on-screen row from its hidden twin).
 */
import { describe, test, expect, vi, beforeEach, beforeAll } from 'vitest'
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const h = vi.hoisted(() => ({
  scan: (_p: any) => {}, pickCustomer: (_id: string) => {},
  batchCalls: vi.fn(), historyCalls: vi.fn(),
}))

const P1: any = { id: 'p1', name: 'Taxed Syrup', item_code: 'P1', unit: 'Bottle', sales_rate: 113, mrp: 113, tax_rate: 13, current_stock: 100 }
const P2: any = { id: 'p2', name: 'Amoxicillin 250', item_code: 'P2', unit: 'Strip', sales_rate: 20, mrp: 20, current_stock: 100 }
const P3: any = { id: 'p3', name: 'Cetirizine 10', item_code: 'P3', unit: 'Strip', sales_rate: 5, mrp: 5, current_stock: 100 }
const CUST: any = { id: 'c1', name: 'Delta Medical', code: 'C1', type: 'customer' }
const batchesOf = (pid: string) => ['A', 'B'].map((x, i) => ({ id: `${pid}-${x}`, product_id: pid, batch_no: `${pid.toUpperCase()}-${x}`, expiry_date: `2028-0${i + 1}-01`, qty_available: 50, unit_cost: 5, mrp: 10 }))

vi.mock('@/components/forms/UnifiedProductInput', async () => {
  const React = await import('react')
  return { default: React.forwardRef((props: any, ref: any) => {
    h.scan = props.onProductResolved
    React.useImperativeHandle(ref, () => ({ focus() {}, focusSilently() {} }))
    return null
  }) }
})
vi.mock('@/components/forms/CustomerSelect', () => ({ default: (props: any) => { h.pickCustomer = props.onChange; return <span data-testid="cust">{props.value || 'none'}</span> } }))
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
    partiesAPI: { ...actual.partiesAPI, customers: () => ok([CUST]) },
    productsAPI: { ...actual.productsAPI, list: () => ok([P1, P2, P3]), search: (q: string) => ok([P1, P2, P3].filter(p => p.name.toLowerCase().includes(String(q).toLowerCase()))) },
    stockAPI: {
      ...actual.stockAPI,
      batches: (params: any) => { h.batchCalls(params.product_id); return ok(batchesOf(params.product_id)) },
      productHistory: (params: any) => { h.historyCalls(params.product_id); return ok([{ date: '2026-11-18', invoice_no: 'INV-1', qty: 5, rate: 9, amount: 45, batch_no: 'X' }]) },
    },
  }
})

import SalesPage from './SalesPage'
import { fmt } from '@/utils'

beforeAll(() => {
  // jsdom has no layout: report every element as "on screen" so BatchSelect's visibility check behaves as in a browser
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return document.body } })
})

const renderPage = () => render(
  <MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SalesPage /></QueryClientProvider></MemoryRouter>,
)
const vatInputs = () => screen.getAllByLabelText('VAT % of Taxed Syrup') as HTMLInputElement[]

describe('Sale VAT field', () => {
  test('a product row starts with the product VAT, can be changed, and the summary shows the VAT included in the total', async () => {
    renderPage()
    act(() => { h.scan(P1) })
    await waitFor(() => expect(vatInputs().length).toBeGreaterThan(0))
    vatInputs().forEach(i => expect(i.value).toBe('13'))
    const inline = vatInputs()[0]                                                        // the desktop table's own column, not a note
    expect(inline.closest('td')).not.toBeNull()
    expect(screen.getAllByRole('columnheader', { name: 'VAT %' }).length).toBe(1)
    const heads = screen.getAllByRole('columnheader').map(h => h.textContent?.trim())
    expect(heads.indexOf('VAT %')).toBe(heads.indexOf('Rate') + 1)                       // Rate | VAT % | C.C %
    expect(heads.indexOf('C.C %')).toBe(heads.indexOf('VAT %') + 1)
    await waitFor(() => expect(screen.getAllByText(fmt(13)).length).toBeGreaterThan(0))   // 113 × 13 / 113 = 13.00 VAT inside the rate

    fireEvent.change(vatInputs()[0], { target: { value: '5' } })
    await waitFor(() => vatInputs().forEach(i => expect(i.value).toBe('5')))
    await waitFor(() => expect(screen.getAllByText(fmt(5.38)).length).toBeGreaterThan(0))   // 113 × 5 / 105

    fireEvent.change(vatInputs()[0], { target: { value: '150' } })                       // never above 100
    await waitFor(() => expect(vatInputs()[0].value).toBe('100'))
    fireEvent.change(vatInputs()[0], { target: { value: '' } })                          // blank = no VAT
    await waitFor(() => expect(screen.queryAllByText(fmt(5.38))).toHaveLength(0))
  })
})

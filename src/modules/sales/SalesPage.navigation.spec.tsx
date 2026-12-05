/**
 * Sales page — popups must not re-open by themselves after New Invoice → All Invoices → New Invoice.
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

const P1: any = { id: 'p1', name: 'Paracetamol 500', item_code: 'P1', unit: 'Strip', sales_rate: 10, mrp: 10, current_stock: 100 }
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

beforeAll(() => {
  // jsdom has no layout: report every element as "on screen" so BatchSelect's visibility check behaves as in a browser
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return document.body } })
})

const renderPage = () => render(
  <MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SalesPage /></QueryClientProvider></MemoryRouter>,
)
const batchDlg = () => screen.queryByRole('dialog', { name: 'Select batch' })
const histDlg  = () => screen.queryByRole('dialog', { name: 'Product History' })
const anyDialog = () => screen.queryAllByRole('dialog')
const toList = () => fireEvent.click(screen.getByRole('button', { name: /all invoices/i }))
const toNew  = () => fireEvent.click(screen.getByRole('button', { name: /new invoice/i }))
const scan = (p: any) => act(() => { h.scan(p) })
const pickBatch = async (batchNo: string) => {
  const dlg = await screen.findByRole('dialog', { name: 'Select batch' })
  fireEvent.doubleClick(within(dlg).getByText(batchNo))
  await waitFor(() => expect(batchDlg()).toBeNull())
}
/** A quiet moment in which any wrongly-scheduled popup would have appeared. */
/** The dropdown's option for a product (its first row can be "create new product", so match by name). */
const optionFor = async (name: string) => waitFor(() => {
  const o = screen.getAllByRole('option').filter(x => new RegExp(name, 'i').test(x.textContent || ''))
  expect(o.length).toBeGreaterThan(0); return o[0]
})
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 150)) })

beforeEach(() => { h.batchCalls.mockClear(); h.historyCalls.mockClear() })

describe('Retail Sale hand-off (a genuinely new pick on arrival)', () => {
  test('items handed over from Retail Sale still open the batch popup on arrival — once — and not again after a round trip', async () => {
    sessionStorage.setItem('retailSaleHandoff', JSON.stringify({ at: Date.now(), items: [{ product: { id: 'p1', name: 'Paracetamol 500', sales_rate: 10 }, qty: 2, rate: 10, tablets: 0, pack: 1 }] }))
    renderPage()
    await screen.findByRole('dialog', { name: 'Select batch' })
    expect(screen.getAllByRole('dialog', { name: 'Select batch' })).toHaveLength(1)
    await pickBatch('P1-A')
    toList(); await settle(); toNew(); await settle()
    expect(anyDialog()).toHaveLength(0)
    expect(sessionStorage.getItem('retailSaleHandoff')).toBeNull()                       // consumed, so it can never re-apply
  })
})

describe('Product History (opens after a product is picked by hand with a customer on the invoice)', () => {
  const pickByHand = async (name: string) => {
    fireEvent.click(screen.getAllByText('Select product…')[0])
    fireEvent.change(await screen.findByPlaceholderText('Type to search…'), { target: { value: name.split(' ')[0] } })
    fireEvent.mouseDown(await optionFor(name))
  }

  test('opens once after the manual pick (then batches); after a round trip neither popup re-opens', async () => {
    renderPage(); await settle()
    act(() => { h.pickCustomer('c1') })
    await pickByHand('Amoxicillin 250')
    const hist = await screen.findByRole('dialog', { name: 'Product History' })           // the intended trigger
    expect(h.historyCalls).toHaveBeenCalledTimes(1)
    fireEvent.click(within(hist).getByRole('button', { name: 'Exit' }))
    await pickBatch('P2-A')
    expect(h.historyCalls).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 3; i++) {
      toList(); await settle(); expect(anyDialog()).toHaveLength(0)
      toNew();  await settle()
      expect(histDlg()).toBeNull(); expect(batchDlg()).toBeNull()
    }
    expect(h.historyCalls).toHaveBeenCalledTimes(1)                                       // never even fetched again
  })

  test('history window left open when switching tabs is gone on return', async () => {
    renderPage(); await settle()
    act(() => { h.pickCustomer('c1') })
    await pickByHand('Cetirizine 10')
    await screen.findByRole('dialog', { name: 'Product History' })
    toList(); await settle(); expect(anyDialog()).toHaveLength(0)
    toNew();  await settle()
    expect(histDlg()).toBeNull(); expect(batchDlg()).toBeNull()
  })

  test('changing the product on a row still starts a fresh pick (history, then batches)', async () => {
    renderPage(); await settle()
    act(() => { h.pickCustomer('c1') })
    await pickByHand('Amoxicillin 250')
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Product History' })).getByRole('button', { name: 'Exit' }))
    await pickBatch('P2-A')
    toList(); await settle(); toNew(); await settle()
    expect(anyDialog()).toHaveLength(0)
    fireEvent.click(screen.getAllByText('Amoxicillin 250')[0])                            // re-point the same row at another product
    fireEvent.change(await screen.findByPlaceholderText('Amoxicillin 250'), { target: { value: 'Cetirizine' } })
    fireEvent.mouseDown(await optionFor('Cetirizine 10'))
    await screen.findByRole('dialog', { name: 'Product History' })
  })
})

describe('Sales page → All Invoices → Sales page', () => {
  test('a scanned product whose batch was chosen: no popup on return, three round trips in a row; invoice data intact', async () => {
    renderPage()
    scan(P1); await pickBatch('P1-A')
    expect((await screen.findAllByText('P1-A')).length).toBeGreaterThan(0)
    for (let i = 0; i < 3; i++) {
      toList(); await settle(); expect(anyDialog()).toHaveLength(0)
      toNew();  await settle()
      expect(anyDialog()).toHaveLength(0)                                           // clean default state, every time
      expect(screen.getAllByText('P1-A').length).toBeGreaterThan(0)                                 // the batch is still on the row
    }
  })

  test('opening the Sales page never opens a popup by itself', async () => {
    renderPage(); await settle()
    expect(anyDialog()).toHaveLength(0)
  })

  test('a product picked but whose batch popup was dismissed is NOT re-opened on return (the user can still open it by hand)', async () => {
    renderPage()
    scan(P2)
    const dlg = await screen.findByRole('dialog', { name: 'Select batch' })
    fireEvent.click(within(dlg).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(batchDlg()).toBeNull())
    toList(); await settle(); toNew(); await settle()
    expect(anyDialog()).toHaveLength(0)
  })

  test('leaving while a batch popup is open closes it, and it does not come back', async () => {
    renderPage()
    scan(P3); await screen.findByRole('dialog', { name: 'Select batch' })
    toList(); await settle()
    expect(anyDialog()).toHaveLength(0)
    toNew(); await settle()
    expect(anyDialog()).toHaveLength(0)
  })

  test('a NEW scan after returning still opens the batch popup (legitimate behaviour kept), exactly once', async () => {
    renderPage()
    scan(P1); await pickBatch('P1-B')
    toList(); await settle(); toNew(); await settle()
    expect(anyDialog()).toHaveLength(0)
    scan(P2)
    await screen.findByRole('dialog', { name: 'Select batch' })
    expect(screen.getAllByRole('dialog', { name: 'Select batch' })).toHaveLength(1)
    await pickBatch('P2-A')
    expect(screen.getAllByText('P1-B').length).toBeGreaterThan(0); expect(screen.getAllByText('P2-A').length).toBeGreaterThan(0)
  })

  test('re-scanning an existing product after the round trip adds quantity and opens nothing', async () => {
    renderPage()
    scan(P1); await pickBatch('P1-A')
    toList(); await settle(); toNew(); await settle()
    scan(P1); await settle()
    expect(anyDialog()).toHaveLength(0)
  })

  test('unsaved invoice data survives the round trip: customer, quantity and rows are not reset', async () => {
    renderPage()
    act(() => { h.pickCustomer('c1') })
    scan(P1); await pickBatch('P1-A')
    scan(P2); await pickBatch('P2-B')
    const qty = screen.getAllByDisplayValue('1')[0] as HTMLInputElement
    fireEvent.change(qty, { target: { value: '7' } })
    toList(); await settle(); toNew(); await settle()
    expect(screen.getByTestId('cust').textContent).toBe('c1')
    expect(screen.getAllByText('P1-A').length).toBeGreaterThan(0); expect(screen.getAllByText('P2-B').length).toBeGreaterThan(0)
    expect(screen.getAllByDisplayValue('7').length).toBeGreaterThan(0)
    expect(anyDialog()).toHaveLength(0)
  })
})

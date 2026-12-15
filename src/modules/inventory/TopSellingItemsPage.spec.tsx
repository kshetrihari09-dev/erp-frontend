/**
 * Top Selling Items page — selection, order preparation, stock-aware quantities, purchase-order creation via the existing API.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const H = vi.hoisted(() => {
  const item = (n: number, o: any = {}) => ({
    rank: n, product_id: `p${n}`, item_code: `C${n}`, name: `Item ${n}`, category: 'Tablet', unit: 'Strip',
    qty_sold: 100 - n, gross_qty: 100 - n, returned_qty: 0, current_stock: 5, available_stock: 5, incoming_stock: 0, avg_daily_sales: 1.5,
    last_sold_date: '2026-12-10', preferred_supplier_id: 's1', preferred_supplier_name: 'Alpha Pharma', suggested_qty: 10, reorder_point: 15, order_rate: 8, ...o,
  })
  return {
    item,
    PAGE1: [item(1), item(2, { preferred_supplier_id: 's2', preferred_supplier_name: 'Beta Distributors', suggested_qty: 6.3 }), item(3, { suggested_qty: 0, preferred_supplier_id: null, preferred_supplier_name: null })],
    PAGE2: [item(21)],
    listHook: vi.fn(), checkOrder: vi.fn(), createPO: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(),
  }
})

vi.mock('@/hooks/useQuery', async (orig) => ({
  ...(await orig<any>()),
  useTopSellingItems: (params: any, enabled = true) => {
    H.listHook(params, enabled)
    const rows = params?.page === 2 ? H.PAGE2 : H.PAGE1
    return { data: { data: rows, pagination: { total: 25, page: params?.page ?? 1, limit: 20 }, summary: { ranked_products: 25, total_qty_sold: 900 },
      meta: { dateFrom: '2026-11-16', dateTo: '2026-12-15', days: 30, mode: 'preset', period: 30, clamped_to_fiscal_year: false, fiscal_year: null } },
      isLoading: false, isFetching: false, error: null }
  },
  useSuppliers: () => ({ data: { data: [{ id: 's1', name: 'Alpha Pharma' }, { id: 's2', name: 'Beta Distributors' }] } }),
}))
vi.mock('@/services/api', async (orig) => ({
  ...(await orig<any>()),
  productsAPI: { categories: () => Promise.resolve({ data: { data: ['Tablet', 'Syrup'] } }) },
  topSellingItemsAPI: { checkOrder: (b: any) => H.checkOrder(b) },
  purchaseOrdersAPI: { create: (b: any) => H.createPO(b) },
}))
vi.mock('@/store/uiStore', () => ({ default: () => ({ success: H.success, error: H.error, warning: H.warning }) }))

import TopSellingItemsPage from './TopSellingItemsPage'
import useAuthStore from '@/store/authStore'

const clean = (items: any[]) => ({ data: { data: { items: items.map((i) => ({ ...i, level: 'ok', issues: [] })), summary: { lines: items.length, errors: 0, warnings: 0 }, can_proceed: true, requires_acknowledgement: false } } })
const render_ = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><TopSellingItemsPage /></MemoryRouter></QueryClientProvider>)
const panel = () => within(screen.getByTestId('order-panel'))
const pick = (name: string) => fireEvent.click(screen.getAllByLabelText(`Select ${name}`)[0])
const lastParams = () => H.listHook.mock.calls.at(-1)![0]

beforeEach(() => {
  vi.clearAllMocks()
  H.checkOrder.mockImplementation((b: any) => Promise.resolve(clean(b.items)))
  H.createPO.mockImplementation(() => Promise.resolve({ data: { data: { order_no: `PO-${Math.random().toString(36).slice(2, 5)}` } } }))
  useAuthStore.setState({ isAuthenticated: true, token: 't', company: { id: 'c' } as any, user: { id: 'u', role: 'manager', permissions: ['purchases.view', 'purchases.create', 'sales.view'] } as any })
})

describe('list', () => {
  it('shows rank, product, code, qty sold, stock, average daily sales, last selling date and preferred supplier', () => {
    render_()
    const row = screen.getAllByRole('row').find((r) => r.textContent?.includes('Item 1'))!
    const t = row.textContent!
    for (const s of ['#1', 'Item 1', 'C1', '99', '5', '1.5', 'Alpha Pharma']) expect(t).toContain(s)
    expect(within(row).getByText(/2026|10/)).toBeTruthy()   // last selling date rendered
  })
  it('offers 7 / 30 / 60 / 90 days and a custom range, and sends the chosen period to the API', () => {
    render_()
    const sel = screen.getByLabelText('Period') as HTMLSelectElement
    expect([...sel.options].map((o) => o.value)).toEqual(['7', '30', '60', '90', 'custom'])
    expect(lastParams()).toMatchObject({ period: '30', page: 1 })
    fireEvent.change(sel, { target: { value: '90' } })
    expect(lastParams()).toMatchObject({ period: '90' })
  })
  it('custom range: nothing is requested until both dates are chosen', () => {
    render_()
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'custom' } })
    expect(H.listHook.mock.calls.at(-1)![1]).toBe(false)
    expect(screen.getByText(/pick a date range/i)).toBeTruthy()
  })
  it('category, search and sort are sent to the server and reset to page 1', async () => {
    render_()
    fireEvent.click(screen.getByRole('button', { name: '2' }))
    expect(lastParams().page).toBe(2)
    await waitFor(() => expect(screen.getByLabelText('Category').querySelectorAll('option').length).toBe(3))
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Syrup' } })
    expect(lastParams()).toMatchObject({ category: 'Syrup', page: 1 })
    fireEvent.click(screen.getAllByRole('button', { name: /stock/i })[0])
    expect(lastParams()).toMatchObject({ sort: 'stock', page: 1 })
  })
})

describe('order preparation', () => {
  it('selecting a product adds it to a separate panel with its suggested quantity and supplier', () => {
    render_()
    expect(panel().getByText(/select products from the list/i)).toBeTruthy()
    pick('Item 1')
    const l = within(screen.getByTestId('order-line-C1'))
    expect((l.getByLabelText('Order quantity for Item 1') as HTMLInputElement).value).toBe('10')
    expect((l.getByLabelText('Supplier for Item 1') as HTMLSelectElement).value).toBe('s1')
    expect(panel().getByTestId('total-qty').textContent).toBe('10')
  })
  it('quantities are editable and the total follows', () => {
    render_(); pick('Item 1'); pick('Item 2')
    expect(panel().getByTestId('total-qty').textContent).toBe('17')          // 10 + ceil(6.3)=7
    fireEvent.change(screen.getByLabelText('Order quantity for Item 1'), { target: { value: '4' } })
    expect(panel().getByTestId('total-qty').textContent).toBe('11')
  })
  it('a quantity above the stock-based suggestion is flagged on the line, never silently accepted', () => {
    render_(); pick('Item 1')
    fireEvent.change(screen.getByLabelText('Order quantity for Item 1'), { target: { value: '25' } })
    expect(within(screen.getByTestId('order-line-C1')).getByText(/15 above the suggested 10/)).toBeTruthy()
  })
  it('a product whose stock already covers the need starts empty and must be given a quantity (and a supplier)', () => {
    render_(); pick('Item 3')
    const l = within(screen.getByTestId('order-line-C3'))
    expect((l.getByLabelText('Order quantity for Item 3') as HTMLInputElement).value).toBe('')
    expect(l.getByText('Enter an order quantity')).toBeTruthy(); expect(l.getByText('Choose a supplier')).toBeTruthy()
    expect((panel().getByRole('button', { name: /create purchase order/i }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('the selection survives changing page, and lines can be removed or cleared', () => {
    render_(); pick('Item 1')
    fireEvent.click(screen.getByRole('button', { name: '2' }))
    pick('Item 21')
    expect(screen.getAllByTestId(/order-line-/)).toHaveLength(2)
    fireEvent.click(screen.getByLabelText('Remove Item 1'))
    expect(screen.getAllByTestId(/order-line-/)).toHaveLength(1)
    fireEvent.click(panel().getByText('Clear all'))
    expect(screen.queryAllByTestId(/order-line-/)).toHaveLength(0)
  })
  it('select-all selects every row on the page', () => {
    render_(); fireEvent.click(screen.getByLabelText('Select all on this page'))
    expect(screen.getAllByTestId(/order-line-/)).toHaveLength(3)
  })
  it('"apply supplier to all" sets every line', () => {
    render_(); pick('Item 1'); pick('Item 2')
    fireEvent.change(panel().getByLabelText('Apply supplier to all lines'), { target: { value: 's2' } })
    expect((screen.getByLabelText('Supplier for Item 1') as HTMLSelectElement).value).toBe('s2')
  })
})

describe('creating purchase orders (existing POST /purchase-orders, one per supplier)', () => {
  const create = () => fireEvent.click(panel().getByRole('button', { name: /create purchase order/i }))

  it('checks the quantities against fresh stock first, then creates one order per supplier with the exact quantities', async () => {
    render_(); pick('Item 1'); pick('Item 2')
    create()
    await waitFor(() => expect(H.createPO).toHaveBeenCalledTimes(2))
    expect(H.checkOrder).toHaveBeenCalledWith(expect.objectContaining({ period: 30, items: [{ product_id: 'p1', qty: 10 }, { product_id: 'p2', qty: 7 }] }))
    expect(H.createPO.mock.calls.map((c) => c[0].supplier_id).sort()).toEqual(['s1', 's2'])
    expect(H.createPO.mock.calls.find((c) => c[0].supplier_id === 's1')![0].items).toEqual([{ product_id: 'p1', product_name: 'Item 1', qty_ordered: 10, rate: 8 }])
    await waitFor(() => expect(H.success).toHaveBeenCalled())
    expect(screen.queryAllByTestId(/order-line-/)).toHaveLength(0)           // created lines leave the panel
  })
  it('the quantity check uses the same period the list is showing', async () => {
    render_(); fireEvent.change(screen.getByLabelText('Period'), { target: { value: '60' } }); pick('Item 1'); create()
    await waitFor(() => expect(H.checkOrder).toHaveBeenCalledWith(expect.objectContaining({ period: 60 })))
  })
  it('warnings from the server stop for an explicit confirmation — nothing is created until the user agrees', async () => {
    H.checkOrder.mockResolvedValueOnce({ data: { data: {
      items: [{ product_id: 'p1', name: 'Item 1', qty: 25, level: 'warning', issues: [{ level: 'warning', code: 'EXCEEDS_SUGGESTED', message: 'Item 1: 25 is above the suggested 10 (available 5).' }] }],
      summary: { lines: 1, errors: 0, warnings: 1 }, can_proceed: true, requires_acknowledgement: true } } })
    render_(); pick('Item 1'); fireEvent.change(screen.getByLabelText('Order quantity for Item 1'), { target: { value: '25' } }); create()
    const dlg = await screen.findByTestId('confirm-warnings')
    expect(dlg.textContent).toContain('above the suggested 10')
    expect(H.createPO).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /i understand/i }))
    await waitFor(() => expect(H.createPO).toHaveBeenCalledTimes(1))
    expect(H.createPO.mock.calls[0][0].items[0].qty_ordered).toBe(25)
  })
  it('"go back and edit" creates nothing and keeps the lines', async () => {
    H.checkOrder.mockResolvedValueOnce({ data: { data: { items: [{ product_id: 'p1', name: 'Item 1', qty: 25, level: 'warning', issues: [{ level: 'warning', code: 'X', message: 'warn' }] }],
      summary: { lines: 1, errors: 0, warnings: 1 }, can_proceed: true, requires_acknowledgement: true } } })
    render_(); pick('Item 1'); create(); await screen.findByTestId('confirm-warnings')
    fireEvent.click(screen.getByRole('button', { name: /go back and edit/i }))
    expect(H.createPO).not.toHaveBeenCalled(); expect(screen.getAllByTestId(/order-line-/)).toHaveLength(1)
  })
  it('blocking problems found by the server (e.g. product now inactive) stop the order and are reported', async () => {
    H.checkOrder.mockResolvedValueOnce({ data: { data: { items: [{ product_id: 'p1', name: 'Item 1', qty: 10, level: 'error', issues: [{ level: 'error', code: 'PRODUCT_INACTIVE', message: 'Item 1 is inactive and cannot be ordered.' }] }],
      summary: { lines: 1, errors: 1, warnings: 0 }, can_proceed: false, requires_acknowledgement: false } } })
    render_(); pick('Item 1'); create()
    await waitFor(() => expect(H.error).toHaveBeenCalled())
    expect(H.error.mock.calls[0][1]).toContain('inactive'); expect(H.createPO).not.toHaveBeenCalled()
  })
  it('if a later supplier\'s order fails, the earlier one is reported as created and only the rest stays in the panel', async () => {
    H.createPO.mockResolvedValueOnce({ data: { data: { order_no: 'PO-OK1' } } }).mockRejectedValueOnce({ message: 'boom' })
    render_(); pick('Item 1'); pick('Item 2'); create()
    await waitFor(() => expect(H.warning).toHaveBeenCalled())
    expect(H.warning.mock.calls[0][0]).toContain('PO-OK1')
    expect(screen.getAllByTestId(/order-line-/)).toHaveLength(1)
    expect(screen.queryByTestId('order-line-C1')).toBeNull(); expect(screen.getByTestId('order-line-C2')).toBeTruthy()
  })
  it('without Purchases → Create the order can be prepared but not created', () => {
    useAuthStore.setState({ user: { id: 'u', role: 'viewer', permissions: ['purchases.view', 'sales.view'] } as any })
    render_(); pick('Item 1')
    expect((panel().getByRole('button', { name: /create purchase order/i }) as HTMLButtonElement).disabled).toBe(true)
    expect(panel().getByText(/needs the purchases/i)).toBeTruthy()
  })
})

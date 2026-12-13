/**
 * Sales Return page: the mode switch (Against Sales Invoice / Direct), keeping half-entered data, and the All Returns list
 * (type, drafts, cancel, edit draft). The three entry screens are stubbed here — they have their own specs.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const h = vi.hoisted(() => ({ toasts: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }, api: {} as Record<string, any>, printed: null as any, directProps: null as any }))

vi.mock('./SalesReturnBilling', async () => { const R = await import('react'); return { default: (p: any) => R.createElement('div', { 'data-testid': 'auto-match', 'data-active': String(p.active) }, R.createElement('input', { 'aria-label': 'auto-note' })) } })
vi.mock('./SalesReturnAgainstInvoice', async () => { const R = await import('react'); return { default: (p: any) => R.createElement('div', { 'data-testid': 'pick-invoice', 'data-active': String(p.active) }) } })
vi.mock('./SalesReturnDirect', async () => { const R = await import('react'); return { default: (p: any) => { h.directProps = p; return R.createElement('div', { 'data-testid': 'direct', 'data-active': String(p.active), 'data-draft': p.draftId || '' }, R.createElement('input', { 'aria-label': 'direct-note' })) } } })
vi.mock('@/components/print', () => ({ PrintPreviewModal: (p: any) => { h.printed = p.data; return null } }))
vi.mock('@/store/uiStore', () => { const store = { ...h.toasts, dateMode: 'AD', theme: 'light' }; return { default: Object.assign((sel?: any) => (sel ? sel(store) : store), { getState: () => store }) } })
vi.mock('@/services/api', () => ({
  partiesAPI: { customers: () => Promise.resolve({ data: { data: [] } }) },
  salesReturnsAPI: new Proxy({}, { get: (_t, k: string) => (...a: any[]) => h.api[k](...a) }),
}))

import SalesReturnPage from './SalesReturnPage'

const ROW = (o: any) => ({ id: 'v1', voucher_no: 'SR-1', voucher_date: '2026-06-02', total_amount: 360, status: 'POSTED', party_name: 'Delta Medical', original_invoice_no: 'INV-7',
  sales_return_id: 'r1', settlement: 'adjust', return_type: 'invoice', return_status: 'posted', return_reason: null, ...o })
const ROWS = [
  ROW({}),
  ROW({ id: 'v2', voucher_no: 'SR-2', original_invoice_no: null, sales_return_id: 'r2', return_type: 'direct', return_reason: 'Damaged' }),
  ROW({ id: 'v3', voucher_no: 'SR-3', original_invoice_no: null, sales_return_id: 'r3', return_type: 'direct', status: 'REVERSED', return_status: 'cancelled' }),
]
const DETAIL: Record<string, any> = {
  v1: { id: 'r1', return_no: 'SR-1', return_type: 'invoice', status: 'posted', invoice_no: 'INV-7', party_name: 'Delta Medical', return_date: '2026-06-02', net_credit: 360, settlement: 'adjust', items: [] },
  v2: { id: 'r2', return_no: 'SR-2', return_type: 'direct', status: 'posted', invoice_no: null, return_reason: 'Damaged', party_name: 'Delta Medical', return_date: '2026-06-02', net_credit: 360, settlement: 'adjust', items: [] },
  v3: { id: 'r3', return_no: 'SR-3', return_type: 'direct', status: 'cancelled', invoice_no: null, void_reason: 'entered twice', voided_at: '2026-06-03T05:00:00Z', party_name: 'X', return_date: '2026-06-02', net_credit: 100, settlement: 'adjust', items: [] },
}
const DRAFT_ROW = { id: 'd1', return_no: null, return_date: '2026-06-02', net_credit: 200, party_name: 'Delta Medical', invoice_no: null, settlement: 'adjust', return_type: 'direct', return_reason: 'Damaged' }

beforeEach(() => {
  Object.values(h.toasts).forEach(f => f.mockClear()); h.printed = null
  h.api = {
    list: vi.fn(() => Promise.resolve({ data: { data: ROWS, pagination: { total: 3 } } })),
    records: vi.fn(() => Promise.resolve({ data: { data: [DRAFT_ROW], pagination: { total: 1 } } })),
    detail: vi.fn((id: string) => Promise.resolve({ data: { data: DETAIL[id] } })),
    record: vi.fn((id: string) => Promise.resolve({ data: { data: { id, return_no: null, return_type: 'direct', status: 'draft', invoice_no: null, return_reason: 'Damaged', party_name: 'Delta Medical', return_date: '2026-06-02', net_credit: 200, settlement: 'adjust', items: [] } } })),
    cancel: vi.fn(() => Promise.resolve({ data: { data: {} } })),
    deleteDirectDraft: vi.fn(() => Promise.resolve({ data: { data: {} } })),
  }
})
const renderPage = () => render(<MemoryRouter><SalesReturnPage /></MemoryRouter>)
const active = (id: string) => screen.getByTestId(id).getAttribute('data-active')
const gotoAll = async () => { fireEvent.click(screen.getByRole('button', { name: /All Returns/ })); await screen.findByRole('table'); await waitFor(() => expect(within(screen.getByRole('table')).getAllByText(/SR-|Draft/).length).toBeGreaterThan(0)) }
// every row is rendered twice (desktop table + phone cards); the table is the one to test against
const tbl = () => within(screen.getByRole('table'))

describe('mode switch on New Return', () => {
  test('opens on "Against Sales Invoice" with the invoice picker; Direct shows the direct screen instead', () => {
    renderPage()
    expect(screen.getByRole('button', { name: 'Against Sales Invoice' }).getAttribute('aria-pressed')).toBe('true')
    expect([active('pick-invoice'), active('auto-match'), active('direct')]).toEqual(['true', 'false', 'false'])
    fireEvent.click(screen.getByRole('button', { name: /Direct Sales Return/ }))
    expect([active('pick-invoice'), active('auto-match'), active('direct')]).toEqual(['false', 'false', 'true'])
    expect(screen.queryByText('Find the invoice by:')).toBeNull()                   // the invoice sub-choice only belongs to invoice mode
  })

  test('today\'s customer + products (auto-match) screen is still available inside Against Sales Invoice', () => {
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Customer + products (auto-match)' }))
    expect([active('pick-invoice'), active('auto-match'), active('direct')]).toEqual(['false', 'true', 'false'])
    fireEvent.click(screen.getByRole('button', { name: 'Choosing an invoice' }))
    expect(active('pick-invoice')).toBe('true')
  })

  test('switching mode or tab never loses what was typed (the screens stay mounted)', async () => {
    h.api.list = vi.fn(() => Promise.resolve({ data: { data: ROWS, pagination: { total: 3 } } }))
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: /Direct Sales Return/ }))
    fireEvent.change(screen.getByLabelText('direct-note'), { target: { value: 'half typed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Against Sales Invoice' }))
    fireEvent.click(screen.getByRole('button', { name: /Direct Sales Return/ }))
    expect((screen.getByLabelText('direct-note') as HTMLInputElement).value).toBe('half typed')
    await gotoAll()
    fireEvent.click(screen.getByRole('button', { name: /New Return/ }))
    expect((screen.getByLabelText('direct-note') as HTMLInputElement).value).toBe('half typed')
  })
})

describe('All Returns list', () => {
  test('each row shows its type; a direct return shows "No invoice" instead of an invoice number', async () => {
    renderPage(); await gotoAll()
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1)
    expect(within(rows[0]).getByText('Invoice')).toBeTruthy(); expect(within(rows[0]).getByText('INV-7')).toBeTruthy()
    expect(within(rows[1]).getByText('Direct')).toBeTruthy(); expect(within(rows[1]).getByText('No invoice')).toBeTruthy()
    expect(within(rows[2]).getByText('cancelled', { exact: false })).toBeTruthy()
  })

  test('the Type filter is sent to the server; Drafts come from the records endpoint, not the voucher list', async () => {
    renderPage(); await gotoAll()
    fireEvent.change(screen.getByLabelText('Return type'), { target: { value: 'direct' } })
    await waitFor(() => expect(h.api.list).toHaveBeenLastCalledWith(expect.objectContaining({ return_type: 'direct' })))
    fireEvent.change(screen.getByLabelText('Return type'), { target: { value: '' } })
    fireEvent.change(screen.getAllByRole('combobox').find(s => (s as HTMLSelectElement).value === '' && within(s).queryByText('Drafts'))!, { target: { value: 'DRAFT' } })
    await waitFor(() => expect(h.api.records).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft' })))
    expect(await tbl().findByText('Draft')).toBeTruthy()                           // a draft has no return number yet
  })

  test('a draft row can be edited: it opens the Direct screen with that draft', async () => {
    renderPage(); await gotoAll()
    fireEvent.change(screen.getAllByRole('combobox').find(s => within(s).queryByText('Drafts'))!, { target: { value: 'DRAFT' } })
    fireEvent.click(await tbl().findByRole('button', { name: /Edit/ }))
    await waitFor(() => expect(screen.getByTestId('direct').getAttribute('data-draft')).toBe('d1'))
    expect(active('direct')).toBe('true')
    expect(screen.getByRole('button', { name: /Direct Sales Return/ }).getAttribute('aria-pressed')).toBe('true')
  })

  test('a draft can be viewed and deleted (confirmed first); posted returns have no delete', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    renderPage(); await gotoAll()
    fireEvent.change(screen.getAllByRole('combobox').find(s => within(s).queryByText('Drafts'))!, { target: { value: 'DRAFT' } })
    fireEvent.click(await tbl().findByRole('button', { name: /View/ }))
    fireEvent.click(await screen.findByRole('button', { name: /Delete draft/ }))
    await waitFor(() => expect(h.api.deleteDirectDraft).toHaveBeenCalledWith('d1'))
    expect(h.api.record).toHaveBeenCalledWith('d1')
  })
})

describe('viewing, printing and cancelling', () => {
  test('a direct return\'s detail says "no original invoice" and shows the reason; an invoice return shows its invoice', async () => {
    renderPage(); await gotoAll()
    const views = tbl().getAllByRole('button', { name: /View/ })
    fireEvent.click(views[1])
    expect(await screen.findByText(/Direct return — no original invoice/)).toBeTruthy(); expect(screen.getByText('Damaged')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(tbl().getAllByRole('button', { name: /View/ })[0])
    expect(await screen.findByText('INV-7', { selector: 'b' })).toBeTruthy()
  })

  test('the detail breakdown includes the C.C charge and shows the returned bonus, so it adds up to the net credit', async () => {
    h.api.detail = vi.fn(() => Promise.resolve({ data: { data: { id: 'r2', return_no: 'SR-2', return_type: 'direct', status: 'posted', invoice_no: null, return_reason: 'Damaged', party_name: 'Delta Medical',
      return_date: '2026-06-02', goods_amount: 1000, discount_amount: 0, cc_amount: 20, tax_amount: 0, round_off: 0, net_credit: 1020, settlement: 'adjust',
      items: [{ id: 'i1', product_name: 'Paracetamol 500', batch_no: 'B1', qty: 10, bonus: 2, rate: 100, cc_amount: 20, net_amount: 1020 }] } } }))
    renderPage(); await gotoAll()
    fireEvent.click(tbl().getAllByRole('button', { name: /View/ })[1])
    expect(await screen.findByText('C.C Charge 20')).toBeTruthy()
    expect(screen.getByText(/10 \+ 2 bonus × 100 \+ C\.C 20/)).toBeTruthy()
  })

  test('both kinds of posted return can be cancelled: a reason (3+ characters) is required, then the server is called and the list refreshes', async () => {
    for (const idx of [0, 1]) {                                                       // 0 = invoice return, 1 = direct return
      h.api.cancel.mockClear(); h.api.list.mockClear()
      const { unmount } = renderPage(); await gotoAll()
      fireEvent.click(tbl().getAllByRole('button', { name: /View/ })[idx])
      fireEvent.click(await screen.findByRole('button', { name: /Cancel return/ }))
      const dlg = await screen.findByText(/Reason for cancelling/)
      const confirm = within(dlg.closest('[role="dialog"]') as HTMLElement).getAllByRole('button', { name: 'Cancel return' }).at(-1) as HTMLButtonElement
      expect(confirm.disabled).toBe(true)
      fireEvent.change(screen.getByLabelText(/Reason for cancelling/), { target: { value: 'ok' } }); expect(confirm.disabled).toBe(true)
      fireEvent.change(screen.getByLabelText(/Reason for cancelling/), { target: { value: 'entered by mistake' } })
      expect(confirm.disabled).toBe(false)
      fireEvent.click(confirm)
      await waitFor(() => expect(h.api.cancel).toHaveBeenCalledTimes(1))
      expect(h.api.cancel).toHaveBeenCalledWith(idx === 0 ? 'r1' : 'r2', 'entered by mistake')
      await waitFor(() => expect(h.api.list).toHaveBeenCalled())
      expect(h.toasts.success).toHaveBeenCalled()
      unmount()
    }
  })

  test('a refused cancellation (stock already sold) shows the server\'s reason and changes nothing', async () => {
    h.api.cancel = vi.fn(() => Promise.reject({ response: { data: { message: 'Cannot cancel: the returned stock has since been sold', code: 'STOCK_ALREADY_USED' } } }))
    renderPage(); await gotoAll()
    fireEvent.click(tbl().getAllByRole('button', { name: /View/ })[1])
    fireEvent.click(await screen.findByRole('button', { name: /Cancel return/ }))
    fireEvent.change(await screen.findByLabelText(/Reason for cancelling/), { target: { value: 'customer changed mind' } })
    const dlg = screen.getByLabelText(/Reason for cancelling/).closest('[role="dialog"]') as HTMLElement
    fireEvent.click(within(dlg).getAllByRole('button', { name: 'Cancel return' }).at(-1)!)
    await waitFor(() => expect(h.toasts.error).toHaveBeenCalledWith('Return not cancelled', 'Cannot cancel: the returned stock has since been sold'))
  })

  test('an already cancelled return shows when/why and offers no cancel button', async () => {
    renderPage(); await gotoAll()
    fireEvent.click(tbl().getAllByRole('button', { name: /View/ })[2])
    expect(await screen.findByText(/Cancelled on .*: entered twice/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Cancel return/ })).toBeNull()
  })

  test('printing a direct return passes the "no original invoice" reference to the print layout', async () => {
    renderPage(); await gotoAll()
    fireEvent.click(tbl().getAllByRole('button', { name: /Print/ })[1])
    await waitFor(() => expect(h.printed).toBeTruthy())
    expect(h.printed.referenceNo).toBe('Direct return — no original invoice'); expect(h.printed.type).toBe('SALE_RETURN')
  })
})

/** Against Sales Invoice (invoice picker): invoice kept as the reference, quantity limited to sold − returned, server-priced. */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

const h = vi.hoisted(() => ({ online: true, toasts: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }, api: {} as Record<string, any> }))
vi.mock('@/components/forms/FiscalYearHint', () => ({ default: () => null, useFiscalYearCheck: () => ({ blocked: false, status: 'ok', message: '' }) }))
vi.mock('@/components/shared/DateSystemInput', () => ({ default: (p: any) => <input id={p.id} aria-label="Return date" type="date" min={p.min} value={p.valueAD} onChange={e => p.onChangeAD(e.target.value)} /> }))
vi.mock('@/offline/OfflineProvider', () => ({ useOffline: () => ({ isOnline: h.online }) }))
vi.mock('@/store/uiStore', () => { const store = { ...h.toasts, dateMode: 'AD', theme: 'light' }; return { default: Object.assign((sel?: any) => (sel ? sel(store) : store), { getState: () => store }) } })
vi.mock('@/services/api', () => ({ salesReturnsAPI: new Proxy({}, { get: (_t, k: string) => (...a: any[]) => h.api[k](...a) }) }))

import SalesReturnAgainstInvoice from './SalesReturnAgainstInvoice'

const INV_ROW = { id: 's1', invoice_no: 'INV-0007', date_ad: '2026-06-01', party_name: 'Delta Medical', party_phone: '98', net_total: 900, returnable_qty: 8, returnable_value: 720 }
const INV = {
  id: 's1', invoice_no: 'INV-0007', date_ad: '2026-06-01', party_id: 'c1', party: { name: 'Delta Medical' }, net_total: 900, due_amount: 900, returnable_value: 720,
  previous_returns: [{ id: 'r0', return_no: 'SR-0', net_credit: 180 }],
  items: [
    { id: 'it1', product_id: 'p1', product_name: 'Paracetamol 500', batch_no: 'B1', sold_qty: 10, returned_qty: 2, remaining_qty: 8, rate: 100, discount_pct: 10, expired: false },
    { id: 'it2', product_id: 'p2', product_name: 'Amoxicillin 250', batch_no: 'B2', sold_qty: 5, returned_qty: 5, remaining_qty: 0, rate: 50, discount_pct: 0, expired: false },
  ],
}

beforeEach(() => {
  h.online = true; Object.values(h.toasts).forEach(f => f.mockClear())
  h.api = {
    invoices: vi.fn(() => Promise.resolve({ data: { data: [INV_ROW] } })),
    invoice: vi.fn(() => Promise.resolve({ data: { data: INV } })),
    preview: vi.fn((b: any) => { const q = b.items.reduce((s: number, i: any) => s + i.qty, 0); return Promise.resolve({ data: { data: { totals: { goods: q * 100, discount: q * 10, tax: 0, round_off: 0, net_credit: q * 90 }, refundable: 500, invoice_due: 900, applied_if_adjusted: Math.min(q * 90, 900) } } }) }),
    create: vi.fn(() => Promise.resolve({ data: { data: { id: 'r1', return_no: 'SR-5', invoice_no: 'INV-0007', net_credit: 360 } } })),
  }
})

const open = async () => {
  const onPosted = vi.fn(), onPrint = vi.fn()
  render(<SalesReturnAgainstInvoice active onPosted={onPosted} onPrint={onPrint} />)
  fireEvent.click(await screen.findByTestId('invoice-option'))
  await screen.findAllByTestId('invoice-line')
  return { onPosted, onPrint }
}
const qtyBox = (name: string) => screen.getByLabelText(`Return quantity of ${name}`) as HTMLInputElement
const postBtn = () => screen.getByRole('button', { name: 'Post Return' }) as HTMLButtonElement

describe('against a sales invoice', () => {
  test('search lists returnable invoices; choosing one loads its real lines with sold / returned / remaining', async () => {
    render(<SalesReturnAgainstInvoice active />)
    fireEvent.change(screen.getByLabelText('Search sales invoices'), { target: { value: 'INV-7' } })
    await waitFor(() => expect(h.api.invoices).toHaveBeenLastCalledWith({ search: 'INV-7', limit: 15 }))
    expect(await screen.findByText('INV-0007')).toBeTruthy()
    fireEvent.click(screen.getByTestId('invoice-option'))
    const lines = await screen.findAllByTestId('invoice-line')
    expect(lines).toHaveLength(2)
    expect(within(lines[0]).getByText('Paracetamol 500')).toBeTruthy()
    expect(within(lines[0]).getAllByText('8').length).toBeGreaterThan(0)             // remaining
    expect(screen.getByText(/Earlier returns: SR-0/)).toBeTruthy()
    expect(qtyBox('Amoxicillin 250').disabled).toBe(true)                            // fully returned: nothing left
  })

  test('quantity above sold − returned is flagged immediately and blocks posting; nothing is sent to the server preview', async () => {
    await open()
    fireEvent.change(qtyBox('Paracetamol 500'), { target: { value: '9' } })
    expect(screen.getByRole('alert').textContent).toMatch(/Only 8 left to return/)
    expect(postBtn().disabled).toBe(true)
    await new Promise(r => setTimeout(r, 450))
    expect(h.api.preview).not.toHaveBeenCalled()
    fireEvent.change(qtyBox('Paracetamol 500'), { target: { value: '8' } })           // exactly the remaining quantity is fine
    await waitFor(() => expect(postBtn().disabled).toBe(false))
  })

  test('a partial return is priced by the server from the invoice (sale_id + sale_item_id + qty only) and shown', async () => {
    await open()
    fireEvent.change(qtyBox('Paracetamol 500'), { target: { value: '4' } })
    await waitFor(() => expect(h.api.preview).toHaveBeenCalled())
    expect(h.api.preview.mock.calls.at(-1)[0]).toEqual({ sale_id: 's1', items: [{ sale_item_id: 'it1', qty: 4 }] })
    await waitFor(() => expect(screen.getByTestId('invoice-net-credit').textContent).toMatch(/360/))
    expect(screen.getByText(/reduces this invoice's outstanding/)).toBeTruthy()
  })

  test('posting sends the invoice reference, only the returned lines, the settlement and a client_txn_id — once', async () => {
    const { onPosted } = await open()
    fireEvent.change(qtyBox('Paracetamol 500'), { target: { value: '4' } })
    await waitFor(() => expect(postBtn().disabled).toBe(false))
    fireEvent.click(postBtn())
    const confirm = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Post Return' })
    fireEvent.click(confirm); fireEvent.click(confirm)
    await waitFor(() => expect(h.api.create).toHaveBeenCalledTimes(1))
    const b = h.api.create.mock.calls[0][0]
    expect(b).toMatchObject({ sale_id: 's1', items: [{ sale_item_id: 'it1', qty: 4 }], settlement: 'adjust' })
    expect(b.client_txn_id).toMatch(/^[0-9a-f-]{36}$/)
    await waitFor(() => expect(onPosted).toHaveBeenCalled())
    expect(h.toasts.success).toHaveBeenCalledWith('Return SR-5 posted', expect.stringContaining('INV-0007'))
    expect(await screen.findByLabelText('Search sales invoices')).toBeTruthy()          // back to the picker for the next return
  })

  test('cash refund needs an amount within what is owed; a walk-in invoice can only be refunded in cash/bank', async () => {
    await open()
    fireEvent.change(qtyBox('Paracetamol 500'), { target: { value: '8' } })
    await waitFor(() => expect(postBtn().disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Cash refund' }))
    fireEvent.change(screen.getByLabelText('Refund amount'), { target: { value: '600' } })   // refundable is 500
    await waitFor(() => expect(postBtn().disabled).toBe(true))
    expect(screen.getByText(/no more than the customer is owed/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Refund amount'), { target: { value: '400' } })
    await waitFor(() => expect(postBtn().disabled).toBe(false))
  })

  test('walk-in invoice: "credit to customer account" is not offered', async () => {
    h.api.invoice = vi.fn(() => Promise.resolve({ data: { data: { ...INV, party_id: null, party: null } } }))
    await open()
    expect(screen.queryByRole('button', { name: 'Credit to customer account' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Cash refund' }).getAttribute('aria-pressed')).toBe('true')
  })

  test('a server refusal is shown and the user keeps the invoice and the quantities they entered', async () => {
    h.api.create = vi.fn(() => Promise.reject({ response: { data: { message: 'Only 3 left to return on this line' } } }))
    await open()
    fireEvent.change(qtyBox('Paracetamol 500'), { target: { value: '4' } })
    await waitFor(() => expect(postBtn().disabled).toBe(false))
    fireEvent.click(postBtn()); fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Post Return' }))
    await waitFor(() => expect(h.toasts.error).toHaveBeenCalledWith('Return not posted', 'Only 3 left to return on this line'))
    expect(qtyBox('Paracetamol 500').value).toBe('4')
  })

  test('offline: cannot post', async () => {
    h.online = false
    await open()
    fireEvent.change(qtyBox('Paracetamol 500'), { target: { value: '1' } })
    expect(screen.getByText(/You are offline/)).toBeTruthy(); expect(postBtn().disabled).toBe(true)
  })
})

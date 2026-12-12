/** Against-invoice return — Bonus and C.C %: limited by what the invoice line still allows; bonus/cc_pct sent only when entered. */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

const h = vi.hoisted(() => ({ online: true, toasts: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }, api: {} as Record<string, any> }))
vi.mock('@/components/forms/FiscalYearHint', () => ({ default: () => null, useFiscalYearCheck: () => ({ blocked: false, status: 'ok', message: '' }) }))
vi.mock('@/components/shared/DateSystemInput', () => ({ default: (p: any) => <input id={p.id} aria-label="Return date" type="date" min={p.min} value={p.valueAD} onChange={e => p.onChangeAD(e.target.value)} /> }))
vi.mock('@/offline/OfflineProvider', () => ({ useOffline: () => ({ isOnline: h.online }) }))
vi.mock('@/store/uiStore', () => { const store = { ...h.toasts, dateMode: 'AD', theme: 'light' }; return { default: Object.assign((sel?: any) => (sel ? sel(store) : store), { getState: () => store }) } })
vi.mock('@/services/api', () => ({ salesReturnsAPI: new Proxy({}, { get: (_t, k: string) => (...a: any[]) => h.api[k](...a) }) }))

import SalesReturnAgainstInvoice from './SalesReturnAgainstInvoice'

const INV_ROW = { id: 's1', invoice_no: 'INV-0007', date_ad: '2026-06-01', party_name: 'Delta Medical', party_phone: '98', net_total: 1040, returnable_qty: 10, returnable_value: 1040 }
// Q10 R100, sold with bonus 4 at C.C 10%  → C = 40, A = 1040
const INV = {
  id: 's1', invoice_no: 'INV-0007', date_ad: '2026-06-01', party_id: 'c1', party: { name: 'Delta Medical' }, net_total: 1040, due_amount: 1040, returnable_value: 1040, previous_returns: [],
  items: [
    { id: 'it1', product_id: 'p1', product_name: 'Paracetamol 500', batch_no: 'B1', sold_qty: 10, returned_qty: 0, remaining_qty: 10, rate: 100, discount_pct: 0, expired: false, bonus: 4, cc_pct: 10, cc_amount: 40, returned_bonus: 0, remaining_bonus: 4 },
    { id: 'it2', product_id: 'p2', product_name: 'Amoxicillin 250', batch_no: 'B2', sold_qty: 5, returned_qty: 0, remaining_qty: 5, rate: 50, discount_pct: 0, expired: false, bonus: 0, cc_pct: 0, cc_amount: 0, returned_bonus: 0, remaining_bonus: 0 },
  ],
}

beforeEach(() => {
  h.online = true
  h.api = {
    invoices: vi.fn(() => Promise.resolve({ data: { data: [INV_ROW] } })),
    invoice: vi.fn(() => Promise.resolve({ data: { data: INV } })),
    preview: vi.fn((b: any) => {
      const it = b.items[0], cc = it.bonus != null ? it.bonus * 100 * (it.cc_pct / 100) : 40 * it.qty / 10   // explicit bonus vs pro-rata
      const net = 1000 * it.qty / 10 + cc
      return Promise.resolve({ data: { data: { totals: { goods: 100 * it.qty, discount: 0, cc, tax: 0, round_off: 0, net_credit: Math.round(net) }, lines: [{ sale_item_id: it.sale_item_id, net, cc }], refundable: 0, invoice_due: 1040, applied_if_adjusted: Math.round(net) } } })
    }),
    create: vi.fn(() => Promise.resolve({ data: { data: { id: 'r1', return_no: 'SR-5', invoice_no: 'INV-0007', net_credit: 510 } } })),
  }
})

const open = async () => { render(<SalesReturnAgainstInvoice active />); fireEvent.click(await screen.findByTestId('invoice-option')); await screen.findAllByTestId('invoice-line') }
const box = (l: string) => screen.getByLabelText(l) as HTMLInputElement
const set = (l: string, v: string) => fireEvent.change(box(l), { target: { value: v } })
const lastPreview = () => h.api.preview.mock.calls.at(-1)[0]
const postBtn = () => screen.getByRole('button', { name: 'Post Return' }) as HTMLButtonElement

describe('against invoice — bonus and C.C %', () => {
  test('Bonus is offered only on lines sold with bonus; C.C % starts at the invoice line’s % and is editable only once a bonus is entered', async () => {
    await open()
    expect(box('Bonus returned of Paracetamol 500')).toBeTruthy()
    expect(screen.queryByLabelText('Bonus returned of Amoxicillin 250')).toBeNull()
    expect(box('C.C % of Paracetamol 500').value).toBe('10'); expect(box('C.C % of Paracetamol 500').disabled).toBe(true)
    set('Bonus returned of Paracetamol 500', '1')
    expect(box('C.C % of Paracetamol 500').disabled).toBe(false)
    set('C.C % of Paracetamol 500', '5'); expect(box('C.C % of Paracetamol 500').value).toBe('5')
  })

  test('without a bonus the request is the plain { sale_item_id, qty } — original pro-rata pricing', async () => {
    await open()
    set('Return quantity of Paracetamol 500', '5')
    await waitFor(() => expect(h.api.preview).toHaveBeenCalled())
    expect(lastPreview().items).toEqual([{ sale_item_id: 'it1', qty: 5 }])
  })

  test('with a bonus the request carries bonus and the line’s cc_pct (or the edited one), and posting sends the same', async () => {
    await open()
    set('Return quantity of Paracetamol 500', '5'); set('Bonus returned of Paracetamol 500', '1')
    await waitFor(() => expect(lastPreview().items[0]).toEqual({ sale_item_id: 'it1', qty: 5, bonus: 1, cc_pct: 10 }))
    await waitFor(() => expect(postBtn().disabled).toBe(false))
    set('C.C % of Paracetamol 500', '5')
    await waitFor(() => expect(lastPreview().items[0]).toMatchObject({ bonus: 1, cc_pct: 5 }))
    await waitFor(() => expect(postBtn().disabled).toBe(false))
    fireEvent.click(postBtn())
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Post Return' }))
    await waitFor(() => expect(h.api.create).toHaveBeenCalledTimes(1))
    expect(h.api.create.mock.calls[0][0].items).toEqual([{ sale_item_id: 'it1', qty: 5, bonus: 1, cc_pct: 5 }])
  })

  test('bonus above what is left on the line is flagged and blocks posting', async () => {
    await open()
    set('Return quantity of Paracetamol 500', '5'); set('Bonus returned of Paracetamol 500', '5')
    expect(await screen.findByText('Only 4 bonus left')).toBeTruthy()
    expect(postBtn().disabled).toBe(true)
    set('Bonus returned of Paracetamol 500', '4'); await waitFor(() => expect(screen.queryByText('Only 4 bonus left')).toBeNull())
  })
})

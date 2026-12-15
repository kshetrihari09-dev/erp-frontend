/** Direct return — Bonus and C.C % (same meaning and same calcRowAmount as the Sales page). */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react'

const h = vi.hoisted(() => ({ scan: (_p: any) => {}, online: true, toasts: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }, api: {} as Record<string, any> }))
vi.mock('@/hooks/useProductBatches', () => ({ default: () => ({ batches: [], loading: false }) }))
vi.mock('@/utils/beep', () => ({ playSuccessBeep: () => {}, playErrorBeep: () => {} }))
vi.mock('@/components/forms/ProductSearchCell', async () => ({ default: (await import('react')).forwardRef(() => null) }))
vi.mock('@/components/forms/UnifiedProductInput', async () => {
  const React = await import('react')
  return { default: React.forwardRef((props: any, ref: any) => { h.scan = props.onProductResolved; React.useImperativeHandle(ref, () => ({ focus() {}, focusSilently() {} })); return null }) }
})
vi.mock('@/components/forms/FiscalYearHint', () => ({ default: () => null, useFiscalYearCheck: () => ({ blocked: false, status: 'ok', message: '' }) }))
vi.mock('@/components/shared/DateSystemInput', () => ({ default: (p: any) => <input id={p.id} aria-label="Return date" type="date" value={p.valueAD} onChange={e => p.onChangeAD(e.target.value)} /> }))
vi.mock('@/offline/OfflineProvider', () => ({ useOffline: () => ({ isOnline: h.online }) }))
vi.mock('@/store/uiStore', () => { const store = { ...h.toasts, dateMode: 'AD', theme: 'light' }; return { default: Object.assign((sel?: any) => (sel ? sel(store) : store), { getState: () => store }) } })
vi.mock('@/services/api', () => ({
  partiesAPI: { customers: () => Promise.resolve({ data: { data: [{ id: 'c1', name: 'Delta Medical', phone: '9800000000' }] } }) },
  salesReturnsAPI: new Proxy({}, { get: (_t, k: string) => (...a: any[]) => h.api[k](...a) }),
}))

import SalesReturnDirect from './SalesReturnDirect'
import { calcRowAmount, fmt } from '@/utils'

const P1 = { id: 'p1', name: 'Paracetamol 500', unit: 'Strip', sales_rate: 100, tax_rate: 0, cc_pct: '5.00' }   // the API serialises DECIMAL as a string
const P0 = { id: 'p0', name: 'No CC Product', unit: 'Strip', sales_rate: 100, tax_rate: 0, cc_pct: '0.00' }
const BATCHES: Record<string, any[]> = {
  p1: [{ id: 'b-ok', batch_no: 'OK-2', expiry_date: '2028-12-31', qty_remaining: 40, unit_cost: 50, expired: false }],
  p0: [{ id: 'b-0', batch_no: 'Z-1', expiry_date: '2028-12-31', qty_remaining: 40, unit_cost: 50, expired: false }],
}
// stand-in server: the backend's arithmetic (bonus × rate × cc% / 100 is part of the line)
const serverLine = (l: any) => { const g = l.qty * l.rate, d = g * (l.discount_pct || 0) / 100, cc = l.bonus > 0 && l.cc_pct > 0 ? l.bonus * l.rate * l.cc_pct / 100 : 0; return { net: g - d + cc, cc, tax: 0 } }

beforeEach(() => {
  h.online = true
  h.api = {
    productBatches: vi.fn((id: string) => Promise.resolve({ data: { data: { batches: BATCHES[id] ?? [] } } })),
    previewDirect: vi.fn((body: any) => {
      const lines = body.lines.map(serverLine)
      const goods = body.lines.reduce((s: number, l: any) => s + l.qty * l.rate, 0), net = lines.reduce((s: number, l: any) => s + l.net, 0), cc = lines.reduce((s: number, l: any) => s + l.cc, 0)
      return Promise.resolve({ data: { data: { totals: { goods, discount: goods + cc - net, cc, tax: 0, round_off: 0, net_credit: Math.round(net) }, lines } } })
    }),
    createDirect: vi.fn(() => Promise.resolve({ data: { data: { id: 'r1', return_no: 'SR-1', net_credit: 1020, settlement: 'adjust', return_type: 'direct', status: 'posted', items: [] } } })),
    updateDirectDraft: vi.fn(), postDirectDraft: vi.fn(), record: vi.fn(),
  }
})

const addProduct = async (p: any) => { act(() => { h.scan(p) }); await waitFor(() => expect(h.api.productBatches).toHaveBeenCalledWith(p.id)); await screen.findByLabelText(`Batch for ${p.name}`) }
const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const set = (label: string, v: string) => fireEvent.change(input(label), { target: { value: v } })
const lastBody = (fn: string) => h.api[fn].mock.calls.at(-1)[0]

describe('calcRowAmount golden values (shared with the backend integration test)', () => {
  test('qty·rate·(1−disc%) + bonus·rate·cc%/100', () => {
    expect(calcRowAmount({ qty: 10, rate: 100, bonus: 5, discount_pct: 10, cc_pct: 20 })).toEqual({ amount: 1000, cc_amount: 100 })
    expect(calcRowAmount({ qty: 10, rate: 100, bonus: 2, discount_pct: 0, cc_pct: 10 })).toEqual({ amount: 1020, cc_amount: 20 })
    expect(calcRowAmount({ qty: 10, rate: 100, bonus: 2, discount_pct: 0, cc_pct: 0 })).toEqual({ amount: 1000, cc_amount: 0 })   // no C.C % → no charge
    expect(calcRowAmount({ qty: 10, rate: 100, bonus: 0, discount_pct: 0, cc_pct: 10 })).toEqual({ amount: 1000, cc_amount: 0 })   // no bonus → no charge
  })
})

describe('direct return — bonus and C.C %', () => {
  test('C.C % is filled from the product’s saved cc_pct and can be edited; a product with 0 shows 0, as on Sales', async () => {
    render(<SalesReturnDirect active />)
    await addProduct(P1)
    expect(input('C.C % of Paracetamol 500').value).toBe('5')
    set('C.C % of Paracetamol 500', '8'); expect(input('C.C % of Paracetamol 500').value).toBe('8')
    await addProduct(P0)
    expect(input('C.C % of No CC Product').value).toBe('0')
    expect(input('C.C % of Paracetamol 500').value).toBe('8')       // a new product never overwrites another line’s value
  })

  test('changing Bonus or C.C % recalculates the row credit with calcRowAmount', async () => {
    render(<SalesReturnDirect active />)
    await addProduct(P1)
    const row = () => within(document.querySelector('tr[data-row-id]') as HTMLElement)
    set('Quantity of Paracetamol 500', '10'); set('C.C % of Paracetamol 500', '10')
    expect(row().getByText(fmt(1000))).toBeTruthy()                    // no bonus → no C.C
    set('Bonus of Paracetamol 500', '2');  expect(row().getByText(fmt(1020))).toBeTruthy()
    set('Bonus of Paracetamol 500', '3');  expect(row().getByText(fmt(1030))).toBeTruthy()
    set('C.C % of Paracetamol 500', '20'); expect(row().getByText(fmt(1060))).toBeTruthy()
    set('Discount of Paracetamol 500', '10'); expect(row().getByText(fmt(960))).toBeTruthy()   // 1000 − 100 + 3×100×20% = 960
  })

  test('the request carries bonus + cc_pct only when a bonus is entered; the server total follows', async () => {
    render(<SalesReturnDirect active />)
    await addProduct(P1)
    set('Quantity of Paracetamol 500', '10')
    await waitFor(() => expect(h.api.previewDirect).toHaveBeenCalled())
    expect(Object.keys(lastBody('previewDirect').lines[0])).not.toContain('bonus')        // unchanged request shape without a bonus
    set('Bonus of Paracetamol 500', '2'); set('C.C % of Paracetamol 500', '10')
    await waitFor(() => expect(lastBody('previewDirect').lines[0]).toMatchObject({ qty: 10, bonus: 2, cc_pct: 10 }))
    await waitFor(() => expect(screen.getByTestId('direct-net-credit').textContent).toMatch(/1,?020/))
  })

  test('a negative bonus or a C.C % above 100 is flagged and blocks posting', async () => {
    render(<SalesReturnDirect active />)
    await addProduct(P1)
    set('Bonus of Paracetamol 500', '-1'); expect(await screen.findByText('Bonus must be 0 or more')).toBeTruthy()
    set('Bonus of Paracetamol 500', '1'); set('C.C % of Paracetamol 500', '101'); expect(await screen.findByText('C.C % must be 0–100')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Post Return' }) as HTMLButtonElement).disabled).toBe(true)
  })

  test('opening a saved draft restores its bonus and C.C %', async () => {
    h.api.record = vi.fn(() => Promise.resolve({ data: { data: { id: 'd1', status: 'draft', return_type: 'direct', return_date: '2026-06-02', settlement: 'adjust', return_reason: 'Damaged', party_id: null,
      items: [{ id: 'i1', product_id: 'p1', product_name: 'Paracetamol 500', batch_id: 'b-ok', qty: '10.0000', bonus: '2.0000', rate: '100.00', discount_pct: '0.0000', cc_pct: '10.0000', cc_amount: '20.00' }] } } }))
    render(<SalesReturnDirect active draftId="d1" />)
    await screen.findByLabelText('Bonus of Paracetamol 500')
    expect(input('Bonus of Paracetamol 500').value).toBe('2'); expect(input('C.C % of Paracetamol 500').value).toBe('10')
  })
})

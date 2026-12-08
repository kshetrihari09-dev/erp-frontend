/**
 * Retail Sale — barcode scan quantity behaviour, driven through the real RetailSalePage.
 * Only the network (productsAPI), the beep and the toast store are replaced; the page, basket reducer, stock rules and
 * the hand-off are the real code. The scanner input is a stub that hands products to the page exactly the way
 * UnifiedProductInput's onProductResolved does (the input's own queueing is tested in UnifiedProductInput.queue.spec.tsx).
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { Product } from '@/types'

const h = vi.hoisted(() => ({ emit: (_p: any) => {}, delays: {} as Record<string, number>, stock: {} as Record<string, number>, get: vi.fn(), errors: vi.fn(), infos: vi.fn() }))

vi.mock('@/components/forms/UnifiedProductInput', async () => {
  const React = await import('react')
  return { default: React.forwardRef((props: any, ref: any) => {
    h.emit = props.onProductResolved
    React.useImperativeHandle(ref, () => ({ focus() {}, focusSilently() {} }))
    return null
  }) }
})
vi.mock('@/components/scanner/ProductNotFoundDialog', () => ({ default: () => null }))
vi.mock('./BlisterWorkbench', () => ({ default: () => null }))
vi.mock('./IntactPackage', () => ({ default: () => null }))
vi.mock('@/utils/beep', () => ({ playSuccessBeep: vi.fn(), playErrorBeep: vi.fn() }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ can: () => true }) }))
vi.mock('@/store/uiStore', () => ({ default: () => ({ error: h.errors, info: h.infos }) }))
vi.mock('@/services/api', () => ({ productsAPI: { get: (id: string) => h.get(id) } }))

import RetailSalePage from './RetailSalePage'
import { BASKET_STORE_KEY, RETAIL_HANDOFF_KEY, parseBasket } from './retailBasket'

const BOTTLE: any = { id: 'b1', name: 'Cough Syrup', unit: 'Bottle', tablets_per_strip: null, current_stock: 50, sales_rate: 120, mrp: 120 }
const TUBE: any   = { id: 't1', name: 'Pain Gel',    unit: 'Tube',   tablets_per_strip: null, current_stock: 50, sales_rate: 80,  mrp: 80 }
const STRIP: any  = { id: 's1', name: 'Paracetamol', unit: 'Strip',  tablets_per_strip: 10,   current_stock: 20, sales_rate: 100, mrp: 100 }
const CATALOG: Record<string, any> = { b1: BOTTLE, t1: TUBE, s1: STRIP }

const lines = () => parseBasket(sessionStorage.getItem(BASKET_STORE_KEY))
const unitsOf = (id: string) => lines().find(l => l.product.id === id)?.units ?? 0
const tabletsOf = (id: string) => lines().find(l => l.product.id === id)?.tablets ?? 0
const scan = (p: Product) => act(() => { h.emit(p) })
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 120)) })

beforeEach(() => {
  sessionStorage.clear(); h.errors.mockClear(); h.infos.mockClear(); h.delays = {}; h.stock = {}
  h.get.mockReset().mockImplementation((id: string) => new Promise(res => setTimeout(() =>
    res({ data: { data: { ...CATALOG[id], ...(id in h.stock ? { current_stock: h.stock[id] } : {}) } } }), h.delays[id] ?? 0)))
  render(<MemoryRouter><RetailSalePage /></MemoryRouter>)
})

describe('Retail Sale scanner — quantity', () => {
  test('first scan adds the product; the same barcode again makes the quantity 2', async () => {
    scan(BOTTLE); await waitFor(() => expect(unitsOf('b1')).toBe(1))
    scan(BOTTLE); await waitFor(() => expect(unitsOf('b1')).toBe(2))
    expect(lines()).toHaveLength(1)                                                  // one row, never a duplicate
  })

  test('five rapid scans (no waiting between them) → quantity 5, nothing lost', async () => {
    h.delays.b1 = 30
    act(() => { for (let i = 0; i < 5; i++) h.emit(BOTTLE) })
    await waitFor(() => expect(unitsOf('b1')).toBe(5))
    await settle()
    expect(unitsOf('b1')).toBe(5); expect(lines()).toHaveLength(1)
    expect(h.get).toHaveBeenCalledTimes(1)                                           // the burst shared one product lookup
  })

  test('different products make separate rows; rows keep their own quantities', async () => {
    scan(BOTTLE); scan(TUBE); scan(BOTTLE); scan(TUBE); scan(TUBE)
    await waitFor(() => expect(unitsOf('t1')).toBe(3))
    expect(unitsOf('b1')).toBe(2)
    expect(lines().map(l => l.product.id).sort()).toEqual(['b1', 't1'])
  })

  test('replies that arrive out of order are still applied in scan order', async () => {
    h.delays.b1 = 80; h.delays.t1 = 0                                                // bottle is slow, tube is fast
    scan(BOTTLE); scan(TUBE); scan(BOTTLE)
    await waitFor(() => expect(unitsOf('b1')).toBe(2))
    expect(unitsOf('t1')).toBe(1)
    expect(lines().map(l => l.product.id)).toEqual(['b1', 't1'])                     // the earlier scan keeps the earlier row
  })
})

describe('Retail Sale scanner — blister', () => {
  test('first scan opens the bench only; each repeat scan adds one whole strip (10 tablets)', async () => {
    scan(STRIP); await settle()
    expect(lines()).toHaveLength(0)                                                  // nothing billed yet — the cashier may cut
    scan(STRIP); await waitFor(() => expect(tabletsOf('s1')).toBe(10))
    scan(STRIP); await waitFor(() => expect(tabletsOf('s1')).toBe(20))
  })

  test('four rapid blister scans → bench + 3 strips (30 tablets)', async () => {
    h.delays.s1 = 20; h.stock.s1 = 20
    act(() => { for (let i = 0; i < 4; i++) h.emit(STRIP) })
    await waitFor(() => expect(tabletsOf('s1')).toBe(30))
    await settle(); expect(tabletsOf('s1')).toBe(30)
  })

  test('blister stock of 2 strips: the 3rd whole strip is refused', async () => {
    h.stock.s1 = 2
    scan(STRIP); scan(STRIP); scan(STRIP); scan(STRIP)
    await waitFor(() => expect(h.errors).toHaveBeenCalled())
    expect(tabletsOf('s1')).toBe(20)
  })

  test('a different product in between resets "repeat": scanning the strip again just reopens its bench', async () => {
    scan(STRIP); scan(BOTTLE); scan(STRIP); await settle()
    expect(tabletsOf('s1')).toBe(0); expect(unitsOf('b1')).toBe(1)
  })
})

describe('Retail Sale scanner — stock', () => {
  test('scanning past the stock on hand shows "Not enough stock" and never exceeds it', async () => {
    h.stock.b1 = 3
    act(() => { for (let i = 0; i < 5; i++) h.emit(BOTTLE) })
    await waitFor(() => expect(h.errors).toHaveBeenCalledTimes(2), { timeout: 5000 })
    expect(unitsOf('b1')).toBe(3)
    expect(h.errors.mock.calls[0][0]).toBe('Not enough stock')
    expect(h.errors.mock.calls[0][1]).toContain('Cough Syrup')
  })

  test('a product with no stock figure is not blocked (same rule as the Continue check)', async () => {
    h.get.mockImplementation(() => Promise.resolve({ data: { data: { ...BOTTLE, current_stock: undefined } } }))
    scan(BOTTLE); scan(BOTTLE); await waitFor(() => expect(unitsOf('b1')).toBe(2))
  })
})

describe('Retail Sale scanner — manual edits and hand-off', () => {
  test('quantity can be edited by hand after scanning, and scans continue from the edited value', async () => {
    scan(BOTTLE); scan(BOTTLE); scan(BOTTLE); await waitFor(() => expect(unitsOf('b1')).toBe(3))
    const box = await screen.findByRole('textbox', { name: /Quantity of Cough Syrup/i })
    fireEvent.change(box, { target: { value: '7' } }); fireEvent.blur(box)
    await waitFor(() => expect(unitsOf('b1')).toBe(7))
    scan(BOTTLE); await waitFor(() => expect(unitsOf('b1')).toBe(8))
  })

  test('the basket handed to the Sales invoice carries exactly the scanned quantities', async () => {
    act(() => { for (let i = 0; i < 5; i++) h.emit(BOTTLE) }); scan(TUBE); scan(TUBE)
    await waitFor(() => expect(unitsOf('b1')).toBe(5)); await waitFor(() => expect(unitsOf('t1')).toBe(2))
    fireEvent.click(screen.getAllByRole('button', { name: /^Continue/ })[0])
    const hand = JSON.parse(sessionStorage.getItem(RETAIL_HANDOFF_KEY) || '{}')
    const by = Object.fromEntries((hand.items as any[]).map(i => [i.product.id ?? i.product_id ?? i.productId, i]))
    expect(Object.keys(by).sort()).toEqual(['b1', 't1'])
    expect(by.b1.qty ?? by.b1.quantity).toBe(5); expect(by.t1.qty ?? by.t1.quantity).toBe(2)
  })
})

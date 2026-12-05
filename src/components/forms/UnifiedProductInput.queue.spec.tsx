/**
 * UnifiedProductInput — queueScans (opt-in, used by Retail Sale).
 * A scanner types a code and presses Enter in a few milliseconds; the product lookup takes longer. Without queueScans
 * the field is disabled during a lookup and the next scans vanish (unchanged default, kept for the other pages).
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'

const h = vi.hoisted(() => ({ lookup: vi.fn(), delay: {} as Record<string, number> }))
vi.mock('@/services/api', () => ({ scannerAPI: { lookupBarcode: (c: string) => h.lookup(c), fuzzySearch: vi.fn(() => Promise.resolve({ data: { data: [] } })) } }))
vi.mock('@/offline/OfflineProvider', () => ({ useOffline: () => ({ isOnline: true }) }))
vi.mock('@/offline/syncEngine', () => ({ isNetworkError: () => false }))
vi.mock('@/offline/productLookup', () => ({ lookupByCodeOffline: vi.fn(), searchProductsOffline: vi.fn(), toProduct: (x: any) => x }))
vi.mock('@/store/authStore', () => ({ default: (sel: any) => sel({ company: { id: 'c1' } }) }))
vi.mock('@/components/scanner/ScanButton', () => ({ default: () => null }))

import UnifiedProductInput from './UnifiedProductInput'

const ROW = (code: string) => ({ id: code, name: `P-${code}`, item_code: code, unit: 'Bottle', current_stock: 10, sales_rate: 10, mrp: 10 })
const box = () => screen.getByRole('textbox') as HTMLInputElement
const type = (code: string) => { fireEvent.change(box(), { target: { value: code } }); fireEvent.keyDown(box(), { key: 'Enter' }) }

beforeEach(() => {
  h.delay = {}
  h.lookup.mockReset().mockImplementation((c: string) => new Promise(res => setTimeout(() => res({ data: { data: ROW(c) } }), h.delay[c] ?? 40)))
})

describe('queueScans', () => {
  test('three codes scanned while the first lookup is still running are all resolved, in scan order', async () => {
    const got: string[] = []
    render(<UnifiedProductInput context="sales" queueScans onProductResolved={p => got.push(String(p.id))} />)
    act(() => { type('111'); type('222'); type('333') })
    expect(box().value).toBe('')                                    // field is free for the next scan immediately
    expect(box().disabled).toBe(false)
    await waitFor(() => expect(got).toEqual(['111', '222', '333']))
  })

  test('the same code scanned five times in a burst resolves five times', async () => {
    const got: string[] = []
    render(<UnifiedProductInput context="sales" queueScans onProductResolved={p => got.push(String(p.id))} />)
    act(() => { for (let i = 0; i < 5; i++) type('777') })
    await waitFor(() => expect(got).toHaveLength(5))
  })

  test('keystrokes of the next scan typed while a lookup completes are not wiped by that completion', async () => {
    const got: string[] = []
    render(<UnifiedProductInput context="sales" queueScans onProductResolved={p => got.push(String(p.id))} />)
    act(() => { type('111') })
    act(() => { fireEvent.change(box(), { target: { value: '22' } }) })      // second code half-typed…
    await waitFor(() => expect(got).toEqual(['111']))                       // …when the first lookup finishes
    expect(box().value).toBe('22')
    act(() => { fireEvent.change(box(), { target: { value: '222' } }); fireEvent.keyDown(box(), { key: 'Enter' }) })
    await waitFor(() => expect(got).toEqual(['111', '222']))
  })

  test('an unknown code in the middle does not stop the codes behind it', async () => {
    const got: string[] = [], missing: string[] = []
    h.lookup.mockImplementation((c: string) => new Promise(res => setTimeout(() => res({ data: { data: c === '000' ? null : ROW(c) } }), 20)))
    render(<UnifiedProductInput context="sales" queueScans onProductResolved={p => got.push(String(p.id))} onNotFound={c => missing.push(c)} />)
    act(() => { type('111'); type('000'); type('222') })
    await waitFor(() => expect(got).toEqual(['111', '222']))
    expect(missing).toEqual(['000'])
  })
})

describe('default behaviour (queueScans off) is unchanged', () => {
  test('the field is disabled during a lookup and one Enter resolves one product', async () => {
    const got: string[] = []
    render(<UnifiedProductInput context="sales" onProductResolved={p => got.push(String(p.id))} />)
    act(() => { type('111') })
    expect(box().disabled).toBe(true)
    await waitFor(() => expect(got).toEqual(['111']))
    await waitFor(() => expect(box().disabled).toBe(false))
    expect(box().value).toBe('')                                    // cleared on completion, as before
  })
})

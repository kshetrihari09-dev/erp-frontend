/**
 * Previous Balance / Current Balance on the printed sales invoice — every layout, every paper size, the print/PDF clone,
 * and documents that must NOT show them (walk-in, offline copy, purchases).
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, renderHook } from '@testing-library/react'
import { createRef } from 'react'
import InvoiceTemplate, { type PrintData } from './InvoiceTemplate'
import { usePrint } from './usePrint'
import { formatBalanceRs, saleBalancesOf, balanceFieldsFromSale } from './saleBalances'
import { saleToPrintData } from '@/modules/dashboard/saleToPrintData'
import { DEFAULT_TPL } from '@/store/templateStore'

const DATA: PrintData = {
  voucherNo: 'INV-0007', saleId: 's7', type: 'SALE', date: '2026-05-05', partyName: 'Delta Medical', netTotal: 1000, subtotal: 1000,
  paymentMode: 'credit', paidAmount: 0, dueAmount: 1000,
  items: [{ product_name: 'Paracetamol 500', qty: 10, rate: 100, amount: 1000 }],
  company: { id: 'c', name: 'Zerthix Pharma' } as any,
}
const WITH: PrintData = { ...DATA, previousBalance: 12345.5, currentBalance: 13345.5 }
const LAYOUTS = ['default', 'pharma', 'boxed', 'soldto', 'commercial'] as const
const SIZES = ['a4', 'thermal-80', 'thermal-58'] as const
const text = (c: HTMLElement) => (c.textContent || '').replace(/\s+/g, ' ')
const countOf = (s: string, re: RegExp) => (s.match(re) || []).length

describe('formatBalanceRs', () => {
  test('Rs. + thousands separators + two decimals; advance (negative) reads Cr; zero is Rs. 0.00', () => {
    expect(formatBalanceRs(12345.5)).toBe('Rs. 12,345.50')
    expect(formatBalanceRs(1000)).toBe('Rs. 1,000.00')
    expect(formatBalanceRs(0)).toBe('Rs. 0.00')
    expect(formatBalanceRs(-2000)).toBe('Rs. 2,000.00 Cr')
    expect(formatBalanceRs(0.004)).toBe('Rs. 0.00')
  })
})

describe('saleBalancesOf', () => {
  test('only a saved customer SALE with both figures prints them', () => {
    expect(saleBalancesOf(WITH)).toEqual({ previousBalance: 12345.5, currentBalance: 13345.5 })
    expect(saleBalancesOf(DATA)).toBeNull()
    expect(saleBalancesOf({ ...WITH, previousBalance: undefined })).toBeNull()
    expect(saleBalancesOf({ ...WITH, type: 'PURCHASE' })).toBeNull()
    expect(saleBalancesOf({ ...WITH, offlinePending: true })).toBeNull()
    expect(saleBalancesOf({ ...WITH, previousBalance: 0, currentBalance: 0 })).toEqual({ previousBalance: 0, currentBalance: 0 })   // zero is a real balance
  })
})

describe('both figures are printed on every layout and paper size (thermal + A4)', () => {
  for (const size of SIZES) for (const layout of LAYOUTS) {
    test(`${size} / ${layout}`, () => {
      const { container } = render(<InvoiceTemplate data={WITH} size={size} tpl={{ ...DEFAULT_TPL, layout } as any} />)
      const t = text(container)
      expect(countOf(t, /Previous Balance/i)).toBe(1)
      expect(countOf(t, /Current Balance/i)).toBe(1)
      expect(t).toMatch(/Previous Balance\s*:?\s*Rs\. 12,345\.50/i)
      expect(t).toMatch(/Current Balance\s*:?\s*Rs\. 13,345\.50/i)
      // only these two figures: no outstanding / total-present / remaining-due wording added next to them
      expect(t).not.toMatch(/total outstanding|total present|remaining due/i)
      // in the totals / payment-summary area: after the invoice total — except the Boxed layout, whose own balance slot is the
      // bottom-left cell of the totals box (same row as Net Amount), still above its "In Words" line
      const at = t.search(/Previous Balance/i)
      if (layout === 'boxed' && size === 'a4') expect(at).toBeLessThan(t.search(/In Words/i))
      else expect(at).toBeGreaterThan(t.search(/Total|Net Amount|Grand Total|NET TOTAL/i))
      // the invoice itself is still there
      expect(t).toContain('INV-0007'); expect(t).toContain('Paracetamol 500')
    })
  }
})

describe('the figures survive the print / PDF clone (what the printer receives)', () => {
  beforeEach(() => { (window as any).print = vi.fn(); vi.stubGlobal('requestAnimationFrame', (cb: any) => { cb(0); return 0 }) })
  afterEach(() => { document.getElementById('erp-print-root')?.remove(); vi.unstubAllGlobals() })
  for (const size of ['a4', 'thermal-80'] as const) {
    test(`${size}: printed node contains Previous and Current Balance, once per copy`, () => {
      const ref = createRef<HTMLDivElement>()
      render(<InvoiceTemplate ref={ref} data={{ ...WITH, printLabel: 'ORIGINAL' }} size={size} tpl={DEFAULT_TPL} />)
      const { result } = renderHook(() => usePrint())
      result.current.print(ref as any, { size, copies: 2, voucherNo: 'INV-0007', copyLabels: ['ORIGINAL', 'COPY OF ORIGINAL - 1'] })
      const t = text(document.getElementById('erp-print-root')!)
      expect(countOf(t, /Previous Balance\s*Rs\. 12,345\.50/g)).toBe(2)
      expect(countOf(t, /Current Balance\s*Rs\. 13,345\.50/g)).toBe(2)
    })
  }
})

describe('original print and reprint show the same figures (same server values → same markup)', () => {
  test('saved-sale response → PrintData → identical output on the first print and on any reprint', () => {
    const api = { invoice_no: 'INV-0007', id: 's7', date_ad: '2026-05-05', payment_mode: 'credit', party_name: 'Delta Medical', net_total: '1000.00', paid_amount: '0.00', due_amount: '1000.00',
      cc_amount: 0, round_off: 0, previous_balance: 12345.5, current_balance: 13345.5, items: [{ product_name: 'Paracetamol 500', qty: 10, rate: 100, amount: 1000 }] }
    const first = saleToPrintData(api), reprint = saleToPrintData({ ...api })
    expect(first).toMatchObject({ previousBalance: 12345.5, currentBalance: 13345.5 })
    const a = render(<InvoiceTemplate data={{ ...first, company: DATA.company }} size="thermal-80" tpl={DEFAULT_TPL} />); const h1 = a.container.innerHTML; a.unmount()
    const b = render(<InvoiceTemplate data={{ ...reprint, company: DATA.company }} size="thermal-80" tpl={DEFAULT_TPL} />)
    expect(b.container.innerHTML.replace(/Printed:[^<]*/g, '')).toBe(h1.replace(/Printed:[^<]*/g, ''))
  })
  test('API without balances (walk-in) maps to no balance fields', () => {
    expect(balanceFieldsFromSale({ net_total: 5 })).toEqual({})
    expect(balanceFieldsFromSale({ previous_balance: '0.00', current_balance: '0.00' })).toEqual({ previousBalance: 0, currentBalance: 0 })
    expect(saleToPrintData({ invoice_no: 'X', id: 'a', date_ad: '2026-01-01', net_total: 5, items: [] })).not.toHaveProperty('previousBalance')
  })
})

describe('documents without balances are not changed', () => {
  for (const layout of LAYOUTS) {
    test(`${layout}: walk-in, offline copy and purchase print no customer-balance figures`, () => {
      const tpl = { ...DEFAULT_TPL, layout } as any
      for (const d of [DATA, { ...WITH, offlinePending: true }, { ...WITH, type: 'PURCHASE' as const, saleId: undefined }]) {
        const { container, unmount } = render(<InvoiceTemplate data={d} size="a4" tpl={tpl} />)
        const t = text(container)
        expect(t).not.toMatch(/Current Balance/i)
        expect(t).not.toContain('12,345.50'); expect(t).not.toContain('13,345.50')
        unmount()
      }
    })
  }
  test('default / pharma / soldto markup is byte-identical to a document that has no balance fields at all', () => {
    for (const layout of ['default', 'pharma', 'soldto'] as const) {
      const tpl = { ...DEFAULT_TPL, layout } as any
      const strip = (h: string) => h.replace(/Printed:[^<]*/g, '').replace(/\d{1,2}:\d{2}(:\d{2})?\s?(AM|PM)?/gi, '')
      const a = render(<InvoiceTemplate data={DATA} size="a4" tpl={tpl} />); const h1 = strip(a.container.innerHTML); a.unmount()
      const b = render(<InvoiceTemplate data={{ ...DATA, previousBalance: undefined, currentBalance: undefined }} size="a4" tpl={tpl} />)
      expect(strip(b.container.innerHTML)).toBe(h1)
    }
  })
})

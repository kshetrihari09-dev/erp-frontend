import { describe, test, expect } from 'vitest'
import { returnToPrintData, type ReturnDetail } from './salesReturnShared'

const base: ReturnDetail = { id: 'r1', return_no: 'SR-1', return_date: '2026-06-02', invoice_no: 'INV-1', goods_amount: 1000, discount_amount: 0, cc_amount: 20, tax_amount: 0, round_off: 0, net_credit: 1020,
  applied_to_invoice: 0, customer_credit: 1020, refund_amount: 0, settlement: 'adjust',
  items: [{ id: 'i1', product_name: 'Paracetamol 500', qty: 10, bonus: 2, rate: 100, discount_pct: 0, cc_pct: 10, cc_amount: 20, gross_amount: 1000, discount_amount: 0, net_amount: 1020 }] }

describe('printed return invoice', () => {
  test('carries bonus, C.C % and C.C amount per line, and the C.C charge in the totals', () => {
    const p = returnToPrintData(base)
    expect(p.items![0]).toMatchObject({ qty: 10, bonus: 2, cc_pct: 10, cc_amount: 20, amount: 1000 })
    expect(p.ccAmount).toBe(20); expect(p.netTotal).toBe(1020)
  })
  test('a return without bonus prints exactly as before (no bonus / C.C fields)', () => {
    const p = returnToPrintData({ ...base, cc_amount: 0, net_credit: 1000, items: [{ ...base.items[0], bonus: 0, cc_pct: 0, cc_amount: 0 }] })
    expect(p.items![0].bonus).toBeUndefined(); expect(p.items![0].cc_amount).toBeUndefined()
  })
})

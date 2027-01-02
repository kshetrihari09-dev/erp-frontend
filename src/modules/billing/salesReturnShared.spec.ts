import { describe, test, expect } from 'vitest'
import { returnToPrintData, NO_INVOICE_TEXT, type ReturnDetail } from './salesReturnShared'

const base = { id: 'r', return_no: 'SR-9', return_date: '2026-06-02', goods_amount: 100, discount_amount: 0, cc_amount: 0, tax_amount: 0, round_off: 0, net_credit: 100,
  applied_to_invoice: 0, customer_credit: 100, refund_amount: 0, settlement: 'adjust', items: [{ id: 'i', product_name: 'X', qty: 1, rate: 100, discount_pct: 0, gross_amount: 100, discount_amount: 0, net_amount: 100 }] } as unknown as ReturnDetail

describe('printing', () => {
  test('an invoice return prints its invoice number as the reference', () => {
    const p = returnToPrintData({ ...base, return_type: 'invoice', invoice_no: 'INV-0007' })
    expect(p.referenceNo).toBe('INV-0007')
  })
  test('a direct return never prints an invoice reference — it says so — and carries the reason', () => {
    const p = returnToPrintData({ ...base, return_type: 'direct', invoice_no: null as unknown as string, return_reason: 'Damaged', narration: 'at counter' })
    expect(p.referenceNo).toBe(NO_INVOICE_TEXT)
    expect(p.narration).toBe('Reason: Damaged — at counter')
    expect(p.type).toBe('SALE_RETURN')
  })
  test('older returns without a type still print as invoice returns', () => {
    expect(returnToPrintData({ ...base, invoice_no: 'INV-1' }).referenceNo).toBe('INV-1')
  })
})

import { effectiveVatPct } from './salesReturnShared'
describe('effectiveVatPct (read-only VAT % on bill-based returns)', () => {
  it('derives the inclusive rate from what the server priced', () => {
    expect(effectiveVatPct(13, 113)).toBe('13')
    expect(effectiveVatPct(10.76, 226)).toBe('5')
    expect(effectiveVatPct(0, 100)).toBe('')
    expect(effectiveVatPct(undefined, 100)).toBe('')
    expect(effectiveVatPct(50, 50)).toBe('')
  })
})

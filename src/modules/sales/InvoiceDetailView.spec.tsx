import { describe, test, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import InvoiceDetailView from './InvoiceDetailView'
import { fmt } from '@/utils'
import type { Sale } from '@/types'

const FULL: Sale = {
  id: 'sale-uuid-1', invoice_no: 'INV-2083-00042', date_ad: '2026-11-20', date_bs: '2083-08-05', status: 'active', payment_mode: 'credit',
  party_id: 'c1', party_name: 'Delta Medical', party_code: 'C001', party_phone: '9800000000', party_email: 'delta@example.com', party_pan: '601234567',
  party_address: 'Butwal-8, Rupandehi', party_credit_limit: 50000, party_credit_days: 30,
  reference_no: 'REF-77', voucher_no: 'JV-0099', voucher_id: 'voucher-uuid', created_by_name: 'Test Admin', created_at: '2026-11-20T08:00:00Z', updated_at: '2026-11-20T09:00:00Z',
  device_id: 'device-7', client_txn_id: 'txn-uuid', notes: 'Deliver before noon',
  subtotal: 1040, discount_pct: 0, discount_amt: 0, cc_amount: 40, vat_amount: 0, round_off: 0, net_total: 1040, paid_amount: 540, due_amount: 500,
  previous_balance: 1200, current_balance: 1700, balance_source: 'snapshot',
  items: [{ id: 'si1', product_id: 'p1', product_name: 'Paracetamol 500mg Tab', product_code: 'PCM500', manufacturer: 'Acme Labs', unit: 'Strip', batch_no: 'B-77', expiry: '12/2028',
    mrp: 120, qty: 10, bonus: 4, rate: 100, discount_pct: 5, cc_pct: 10, cc_amount: 40, amount: 990 } as never],
  returns: [{ id: 'r1', return_no: 'SR-2083-00001', return_date: '2026-11-22', return_type: 'invoice', status: 'posted', is_cancellation: false, return_reason: 'Damaged', settlement: 'adjust',
    goods_amount: 300, discount_amount: 15, cc_amount: 10, tax_amount: 0, round_off: 0, net_credit: 295, applied_to_invoice: 295, customer_credit: 0, refund_amount: 0, narration: 'Box crushed',
    items: [{ product_name: 'Paracetamol 500mg Tab', batch_no: 'B-77', expiry: '12/2028', qty: 3, bonus: 1, rate: 100, discount_pct: 5, cc_pct: 10, cc_amount: 10, net_amount: 295 }] }],
}

describe('InvoiceDetailView', () => {
  test('shows customer, invoice, payment, totals and balances — every field the API returns', () => {
    render(<InvoiceDetailView detail={FULL} dateMode="AD" />)
    for (const t of ['Delta Medical', 'C001', '9800000000', 'delta@example.com', '601234567', 'Butwal-8, Rupandehi', '30', 'INV-2083-00042', '2083-08-05', 'JV-0099', 'REF-77', 'Test Admin', 'Deliver before noon', 'sale-uuid-1', 'voucher-uuid', 'device-7', 'txn-uuid'])
      expect(screen.getAllByText(t, { exact: false }).length, t).toBeGreaterThan(0)
    expect(screen.getByText('Rs. 1,200.00')).toBeTruthy(); expect(screen.getByText('Rs. 1,700.00')).toBeTruthy()        // previous / current balance
    expect(screen.getByText('Balance source: snapshot')).toBeTruthy()
  })

  test('the item table has every column and shows batch, expiry, MRP, qty, bonus, rate, discount, C.C %, C.C amount and amount', () => {
    render(<InvoiceDetailView detail={FULL} dateMode="AD" />)
    const table = within(screen.getByRole('region', { name: 'Invoice items' }))
    for (const h of ['Product', 'Batch', 'Expiry', 'MRP', 'Qty', 'Bonus', 'Rate', 'Disc %', 'C.C %', 'C.C Amount', 'Amount']) expect(table.getByRole('columnheader', { name: h })).toBeTruthy()
    const row = within(screen.getByTestId('detail-item'))
    expect(row.getByText('Paracetamol 500mg Tab')).toBeTruthy(); expect(row.getByText('PCM500 · Acme Labs · Strip')).toBeTruthy()
    for (const v of ['B-77', '12/2028', fmt(120), '10', '4', fmt(100), '5', fmt(40), fmt(990)]) expect(row.getAllByText(v, { exact: false }).length, v).toBeGreaterThan(0)
  })

  test('the item table scrolls sideways inside its own region instead of widening the popup', () => {
    render(<InvoiceDetailView detail={FULL} dateMode="AD" />)
    const region = screen.getByRole('region', { name: 'Invoice items' })
    expect(region.className).toContain('overflow-x-auto')
    expect(region.querySelector('table')!.style.minWidth).toBe('1020px')
  })

  test('totals use the same gross/discount split as the printed invoice and print the saved figures', () => {
    render(<InvoiceDetailView detail={FULL} dateMode="AD" />)
    const totals = within(screen.getByRole('heading', { name: 'Totals' }).closest('section')!)
    const val = (label: string) => totals.getByText(label).nextSibling!.textContent
    expect(val('Subtotal (qty × rate)')).toBe(fmt(1000))        // 10 × 100
    expect(val('Discount')).toBe(`−${fmt(50)}`)                  // 1000 − (990 − 40) = 50, i.e. the 5% already inside the saved line amount
    expect(val('C.C Charge')).toBe(fmt(40))
    expect(val('Invoice subtotal (saved)')).toBe(fmt(1040))
    expect(val('Net total')).toBe(fmt(1040))
  })

  test('lists every sales return with its reason, amounts and returned items', () => {
    render(<InvoiceDetailView detail={FULL} dateMode="AD" />)
    const row = within(screen.getByTestId('detail-return'))
    for (const t of ['SR-2083-00001', 'Against invoice', 'Damaged', 'Adjust']) expect(row.getAllByText(t, { exact: false }).length, t).toBeGreaterThan(0)
    expect(row.getAllByText(fmt(295)).length).toBeGreaterThan(0)
    expect(screen.getByText(/SR-2083-00001 — returned items · Box crushed/)).toBeTruthy()
    expect(screen.getByText('TOTAL CREDITED (POSTED RETURNS)').nextSibling!.textContent).toBe(fmt(295))
  })

  test('a cancelled walk-in invoice shows the cancellation banner and degrades missing fields to a dash', () => {
    const sparse = { id: 'x', invoice_no: 'INV-9', date_ad: '2026-11-20', status: 'cancelled', payment_mode: 'cash', subtotal: 100, discount_pct: 0, discount_amt: 0, net_total: 100, paid_amount: 100, due_amount: 0,
      cancelled_at: '2026-11-21T10:00:00Z', cancelled_by_name: 'Test Admin', cancel_reason: 'wrong item', created_at: '2026-11-20T08:00:00Z',
      cancel_return: { id: 'r9', return_no: 'SR-9', return_date: '2026-11-21', net_credit: 100 },
      returns: [{ id: 'r9', return_no: 'SR-9', return_date: '2026-11-21', status: 'posted', is_cancellation: true, cancel_reason: 'wrong item', net_credit: 100, items: [] }],
      items: [{ product_name: 'Plain item', qty: 1, rate: 100, amount: 100 }] } as unknown as Sale
    render(<InvoiceDetailView detail={sparse} dateMode="AD" />)
    expect(screen.getByRole('alert').textContent).toContain('This invoice was cancelled')
    expect(screen.getByRole('alert').textContent).toContain('wrong item'); expect(screen.getByRole('alert').textContent).toContain('SR-9')
    expect(screen.getByText('Walk-in / cash customer')).toBeTruthy()
    expect(screen.getByText(/No customer balance/)).toBeTruthy()
    expect(within(screen.getByTestId('detail-return')).getByText('Invoice cancellation')).toBeTruthy()
    expect(within(screen.getByTestId('detail-item')).getAllByText('—').length).toBeGreaterThanOrEqual(5)   // batch, expiry, MRP, bonus, disc, cc …
  })

  test('an invoice with no returns says so', () => {
    render(<InvoiceDetailView detail={{ ...FULL, returns: [] }} dateMode="AD" />)
    expect(screen.getByText('No sales returns have been made against this invoice.')).toBeTruthy()
  })
})

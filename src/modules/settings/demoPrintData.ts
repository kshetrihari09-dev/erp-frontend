/**
 * demoPrintData.ts — sample documents for Settings → Printing's live preview and Test Print.
 *
 * Each sample is built by the SAME function the real page uses to hand a saved document to the print modal:
 *   Sales            → literal PrintData shaped like SalesPage's setPrintData (SalesPage builds it inline)
 *   Purchase         → buildPurchasePrint()          (modules/purchases/purchasePrint.ts, used by PurchasePage)
 *   Sales Return     → returnToPrintData()           (modules/billing/salesReturnShared.ts)
 *   Purchase Return  → purchaseReturnToPrintData()   (modules/billing/purchaseReturnShared.ts)
 * so the preview prints the same fields, with the same names, labels and rounding, as a real document — only the
 * numbers are invented. No `company` on any of them (the company is merged in from the session by resolvePrintData,
 * exactly as the print modal does).
 */
import type { PrintData } from '@/components/print'
import type { DocKind } from '@/store/templateStore'
import { buildPurchasePrint } from '@/modules/purchases/purchasePrint'
import { returnToPrintData, type ReturnDetail } from '@/modules/billing/salesReturnShared'
import { purchaseReturnToPrintData, type PurchaseReturnDetail } from '@/modules/billing/purchaseReturnShared'

const DEMO_AD_DATE = new Date().toISOString().split('T')[0]

/** Sales invoice — shaped like what the Sales page hands to the print modal after a sale is saved (no `dateBS`). */
export const DEMO_SALE: PrintData = {
  voucherNo:    'INV-2081-0042',
  type:         'SALE',
  date:         DEMO_AD_DATE,
  partyName:    'Bishal Prahamic Upchar Kendra',
  partyAddress: 'Badsudawa, Butwal',
  partyPhone:   '071-540123',
  partyPan:     '608980061',
  paymentMode:  'cash',
  narration:    'Regular monthly supply',
  extra:        { partyCode: '1144', partyAddress: 'Badsudawa, Butwal', partyPhone: '071-540123', partyPan: '608980061' },
  items: [
    { product_name: 'Paracetamol 500mg', batch_no: 'B001', expiry: '06/26', qty: 10, bonus: 1, rate: 12, cc_pct: 2, cc_amount: 2.4, amount: 120, mrp: 15 },
    { product_name: 'Amoxicillin 250mg', batch_no: 'B002', expiry: '12/26', qty: 5,  bonus: 0, rate: 45, cc_pct: 0, cc_amount: 0,   amount: 225, mrp: 55 },
    { product_name: 'Cetirizine 10mg',   batch_no: 'B003', expiry: '03/27', qty: 20, bonus: 2, rate: 8,  cc_pct: 1, cc_amount: 1.6, amount: 160, mrp: 10 },
  ],
  subtotal:   505,
  discountAmt:  5,
  ccAmount:     4,
  netTotal:   504,
  paidAmount: 504,
  dueAmount:    0,
}

/** Purchase bill — a saved purchase as the API returns it (gross line amounts are recovered by the builder). */
export const DEMO_PURCHASE: PrintData = buildPurchasePrint({
  bill_no: 'PUR-2081-0118', date_ad: DEMO_AD_DATE, payment_mode: 'credit', party_name: 'Himalayan Distributors Pvt. Ltd.',
  supplier_bill_no: 'SB-7741', cc_amount: 31.8, round_off: 0.2, net_total: 4067, paid_amount: 2000, due_amount: 2067,
  items: [
    { product_name: 'Paracetamol 500mg', batch_no: 'P-2201', expiry: '2027-08', qty: 100, bonus: 10, rate: 9.5, discount_pct: 0, cc_pct: 2, cc_amount: 19,   amount: 969 },
    { product_name: 'Amoxicillin 250mg', batch_no: 'A-0915', expiry: '2027-02', qty: 50,  bonus: 0,  rate: 38,  discount_pct: 5, cc_pct: 0, cc_amount: 0,    amount: 1805 },
    { product_name: 'Cetirizine 10mg',   batch_no: 'C-3307', expiry: '2027-11', qty: 200, bonus: 20, rate: 6.4, discount_pct: 0, cc_pct: 1, cc_amount: 12.8, amount: 1292.8 },
  ],
})

/** Sales return note — a posted return against an invoice, settled as customer credit. */
const SALE_RETURN_DETAIL: ReturnDetail = {
  id: 'demo-sr', return_no: 'SRN-2081-0007', return_date: DEMO_AD_DATE, invoice_no: 'INV-2081-0042',
  party_name: 'Bishal Prahamic Upchar Kendra', party_address: 'Badsudawa, Butwal', party_phone: '071-540123', party_pan: '608980061',
  goods_amount: 150, discount_amount: 5, cc_amount: 2.4, tax_amount: 0, round_off: -0.4, net_credit: 147,
  applied_to_invoice: 0, customer_credit: 147, refund_amount: 0, settlement: 'adjust', return_type: 'invoice',
  return_reason: 'Short expiry', narration: 'Returned in sealed strips',
  items: [
    { id: 'i1', product_name: 'Paracetamol 500mg', batch_no: 'B001', expiry: '06/26', qty: 10, bonus: 1, rate: 12, discount_pct: 0, cc_pct: 2, cc_amount: 2.4, gross_amount: 120, discount_amount: 0, net_amount: 120 },
    { product_name: 'Cetirizine 10mg', id: 'i2', batch_no: 'B003', expiry: '03/27', qty: 3, bonus: 0, rate: 10, discount_pct: 0, gross_amount: 30, discount_amount: 0, net_amount: 30 },
  ],
}
export const DEMO_SALE_RETURN: PrintData = returnToPrintData(SALE_RETURN_DETAIL)

/** Purchase return note — a posted return against a supplier bill, debited to the supplier account. */
const PURCHASE_RETURN_DETAIL: PurchaseReturnDetail = {
  id: 'demo-pr', return_no: 'PRN-2081-0003', return_date: DEMO_AD_DATE, bill_no: 'PUR-2081-0118',
  party_name: 'Himalayan Distributors Pvt. Ltd.', party_address: 'Industrial Area, Butwal', party_phone: '071-560456', party_pan: '301234567',
  goods_amount: 1900, discount_amount: 95, cc_amount: 0, tax_amount: 0, round_off: 0, net_credit: 1805,
  applied_to_bill: 1805, supplier_credit: 0, refund_amount: 0, settlement: 'adjust', narration: 'Damaged on delivery',
  items: [
    { id: 'p1', product_name: 'Amoxicillin 250mg', batch_no: 'A-0915', expiry: '2027-02', qty: 50, rate: 38, discount_pct: 5, gross_amount: 1900, discount_amount: 95, net_amount: 1805 },
  ],
}
export const DEMO_PURCHASE_RETURN: PrintData = purchaseReturnToPrintData(PURCHASE_RETURN_DETAIL)

export const DEMO_BY_KIND: Record<DocKind, PrintData> = {
  SALE: DEMO_SALE, PURCHASE: DEMO_PURCHASE, SALE_RETURN: DEMO_SALE_RETURN, PURCHASE_RETURN: DEMO_PURCHASE_RETURN,
}

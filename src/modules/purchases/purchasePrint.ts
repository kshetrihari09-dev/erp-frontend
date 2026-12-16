/**
 * purchasePrint.ts — PrintData for a saved purchase. Lives in its own module (moved verbatim out of PurchasePage, no
 * behaviour change) so the Purchase page AND Settings → Printing's live preview build a purchase document through the same
 * function — the preview cannot drift from what the Purchase page prints.
 */
import type { PrintData } from '@/components/print'
import { derivePrintDiscount, grossItemAmount } from '@/components/forms/discount/discountUtils'

/**
 * Builds PrintData from a saved purchase (POST response, list row or detail
 * fetch) — the same recovery SalesPage does: the saved `subtotal`/line
 * `amount` are net of discount, so the gross subtotal + discount shown on
 * the printout are derived from the saved lines (derivePrintDiscount),
 * never recomputed independently. Bills saved before discounts existed
 * simply derive a 0 discount.
 */
export function buildPurchasePrint(d: any, partyName?: string): PrintData {
  const items: any[] = d.items || []
  const { grossSubtotal, discountAmt } = derivePrintDiscount(items)
  const itemCC = items.reduce((s, it) => s + (Number(it.cc_amount) || 0), 0)
  return {
    voucherNo:   d.bill_no,
    type:        'PURCHASE',
    date:        d.date_ad,
    paymentMode: d.payment_mode,
    partyName:   partyName ?? (d.party_name || '—'),
    narration:   d.supplier_bill_no ? `Supplier Bill: ${d.supplier_bill_no}` : undefined,
    items: items.map((it: any) => ({
      product_name: it.product_name, batch_no: it.batch_no, expiry: it.expiry,
      qty: Number(it.qty), bonus: Number(it.bonus) || 0, rate: Number(it.rate),
      discount_pct: Number(it.discount_pct) || 0, cc_pct: Number(it.cc_pct) || 0,
      cc_amount: Number(it.cc_amount) || 0, amount: grossItemAmount(it.qty, it.rate),
    })),
    subtotal:    grossSubtotal,
    discountAmt,
    ccAmount:    Number(d.cc_amount) || itemCC,
    roundOff:    Number(d.round_off) || 0,
    netTotal:    Number(d.net_total),
    paidAmount:  Number(d.paid_amount),
    dueAmount:   Number(d.due_amount),
  }
}

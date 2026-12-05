/**
 * saleBalances.ts — the two customer balances printed on a sales invoice, shared by every invoice layout.
 *
 *   Previous Balance: Rs. X,XXX.XX   the customer's balance immediately before this invoice
 *   Current Balance:  Rs. X,XXX.XX   Previous Balance + invoice total − amount paid on it
 *
 * Both numbers are computed and stored by the server (services/saleBalanceService.js) and arrive on the document as
 * `previousBalance` / `currentBalance`. Nothing here calculates a balance — layouts only print what they are given.
 * A customer who holds an advance (negative balance) is printed as e.g. "Rs. 2,000.00 Cr".
 */
import { fmtN } from '@/utils'
import type { PrintData } from './InvoiceTemplate'

export interface SaleBalances { previousBalance: number; currentBalance: number }

/** Returns both figures when this document should print them (a saved customer sales invoice), otherwise null. */
export function saleBalancesOf(data: Pick<PrintData, 'type' | 'previousBalance' | 'currentBalance' | 'offlinePending'>): SaleBalances | null {
  if (data.type !== 'SALE' || data.offlinePending) return null
  const p = data.previousBalance, c = data.currentBalance
  if (p == null || c == null || !Number.isFinite(Number(p)) || !Number.isFinite(Number(c))) return null
  return { previousBalance: Number(p), currentBalance: Number(c) }
}

/** "Rs. 1,234.50" — advance (negative) balances read "Rs. 1,234.50 Cr". Always two decimals. */
export function formatBalanceRs(n: number): string {
  const v = Math.round((Number(n) || 0) * 100) / 100
  return v < 0 ? `Rs. ${fmtN(-v)} Cr` : `Rs. ${fmtN(v)}`
}

/** Pulls the two figures off a saved-sale API response (GET /sales/:id, POST /sales) in PrintData's shape. */
export function balanceFieldsFromSale(d: any): Partial<SaleBalances> {
  if (d?.previous_balance == null || d?.current_balance == null) return {}
  return { previousBalance: Number(d.previous_balance), currentBalance: Number(d.current_balance) }
}

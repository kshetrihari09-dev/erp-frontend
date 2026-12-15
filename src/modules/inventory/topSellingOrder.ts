/**
 * topSellingOrder.ts — pure order-preparation rules for the Top Selling Items page (no React, no network).
 *
 * A line is what the user is preparing to order. The quantity is kept as the TEXT the user typed so we can tell
 * "empty" from "0" and never silently round or coerce it; it is parsed here and shown back with the reason when invalid.
 *
 * The live hints below mirror the server's POST /top-selling-items/validate-order, which is the authority: it is called
 * with fresh stock right before any purchase order is created. These hints exist so the user sees a problem as they type.
 */
import type { TopSellingItem } from '@/types'

export const MAX_QTY = 9999999999.99

export interface OrderLine {
  product_id: string
  item_code: string
  name: string
  unit: string | null
  qty: string                       // as typed
  supplier_id: string               // '' = not chosen yet
  preferred_supplier_id: string | null
  rate: number | null
  available_stock: number
  incoming_stock: number | null
  suggested_qty: number | null      // Smart Purchase Suggestions figure (null = no calculation)
  reorder_point: number | null
}

export type LineHint =
  | { level: 'error'; code: 'EMPTY' | 'INVALID' | 'DECIMALS' | 'TOO_LARGE' | 'NO_SUPPLIER'; message: string }
  | { level: 'warning'; code: 'STOCK_SUFFICIENT' | 'EXCEEDS_SUGGESTED' | 'NO_CALCULATION'; message: string; excess?: number }

const r2 = (n: number) => Math.round(n * 100) / 100

/** The quantity a line starts with: the engine's suggested qty rounded UP to a whole unit; blank when the engine says 0 / has no number. */
export function defaultQty(item: Pick<TopSellingItem, 'suggested_qty'>): string {
  const s = item.suggested_qty
  return s != null && s > 0 ? String(Math.ceil(s - 1e-9)) : ''
}

export function lineFromItem(item: TopSellingItem): OrderLine {
  return {
    product_id: item.product_id, item_code: item.item_code, name: item.name, unit: item.unit ?? null,
    qty: defaultQty(item),
    supplier_id: item.preferred_supplier_id || '',
    preferred_supplier_id: item.preferred_supplier_id,
    rate: item.order_rate,
    available_stock: item.available_stock, incoming_stock: item.incoming_stock,
    suggested_qty: item.suggested_qty, reorder_point: item.reorder_point,
  }
}

/** Parse what the user typed. Returns the number, or the reason it cannot be used. Never rounds. */
export function parseQty(text: string): { value: number } | { error: LineHint & { level: 'error' } } {
  const t = (text ?? '').trim()
  if (t === '') return { error: { level: 'error', code: 'EMPTY', message: 'Enter an order quantity' } }
  if (!/^\d+(\.\d+)?$/.test(t)) return { error: { level: 'error', code: 'INVALID', message: 'Enter a number greater than 0' } }
  const n = Number(t)
  if (!(n > 0)) return { error: { level: 'error', code: 'INVALID', message: 'Quantity must be greater than 0' } }
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return { error: { level: 'error', code: 'DECIMALS', message: 'At most 2 decimal places' } }
  if (n > MAX_QTY) return { error: { level: 'error', code: 'TOO_LARGE', message: 'Quantity is too large' } }
  return { value: n }
}

/** Everything the user should know about one line right now (errors block ordering; warnings need an explicit OK). */
export function lineHints(line: OrderLine): LineHint[] {
  const hints: LineHint[] = []
  const q = parseQty(line.qty)
  if ('error' in q) hints.push(q.error)
  if (!line.supplier_id) hints.push({ level: 'error', code: 'NO_SUPPLIER', message: 'Choose a supplier' })
  if ('value' in q) {
    const qty = q.value
    if (line.suggested_qty == null) {
      hints.push({ level: 'warning', code: 'NO_CALCULATION', message: `Not covered by Smart Purchase Suggestions — no suggested quantity to compare with (available ${line.available_stock}).` })
    } else if (line.suggested_qty <= 0) {
      hints.push({ level: 'warning', code: 'STOCK_SUFFICIENT', excess: r2(qty),
        message: `Stock already covers the need: available ${line.available_stock}${line.incoming_stock != null ? ` + ${line.incoming_stock} incoming` : ''}. Suggested order is 0.` })
    } else {
      const allowed = Math.ceil(line.suggested_qty - 1e-9)
      if (qty > allowed) {
        hints.push({ level: 'warning', code: 'EXCEEDS_SUGGESTED', excess: r2(qty - allowed),
          message: `${r2(qty - allowed)} above the suggested ${allowed} (available ${line.available_stock}${line.incoming_stock != null ? `, incoming ${line.incoming_stock}` : ''}).` })
      }
    }
  }
  return hints
}

export const hasErrors   = (line: OrderLine) => lineHints(line).some((h) => h.level === 'error')
export const hasWarnings = (line: OrderLine) => lineHints(line).some((h) => h.level === 'warning')

export function orderTotals(lines: OrderLine[]) {
  let qty = 0, value = 0, valued = 0
  for (const l of lines) {
    const q = parseQty(l.qty)
    if ('value' in q) { qty += q.value; if (l.rate != null) { value += q.value * l.rate; valued++ } }
  }
  return { lines: lines.length, qty: r2(qty), value: r2(value), allValued: valued === lines.filter((l) => 'value' in parseQty(l.qty)).length }
}

/** One purchase order per supplier — the same grouping the existing suggestions flow uses. */
export function groupBySupplier(lines: OrderLine[]): { supplier_id: string; lines: OrderLine[] }[] {
  const m = new Map<string, OrderLine[]>()
  for (const l of lines) m.set(l.supplier_id, [...(m.get(l.supplier_id) || []), l])
  return [...m.entries()].map(([supplier_id, ls]) => ({ supplier_id, lines: ls }))
}

/** Body for the existing POST /purchase-orders. Only call with lines that have no errors. */
export function toPurchaseOrderPayload(group: { supplier_id: string; lines: OrderLine[] }, note: string) {
  return {
    supplier_id: group.supplier_id,
    notes: note,
    items: group.lines.map((l) => {
      const q = parseQty(l.qty)
      if (!('value' in q)) throw new Error(`Invalid quantity for ${l.name}`)
      return { product_id: l.product_id, product_name: l.name, qty_ordered: q.value, ...(l.rate != null ? { rate: l.rate } : {}) }
    }),
  }
}

import { describe, it, expect } from 'vitest'
import { parseQty, lineHints, defaultQty, lineFromItem, orderTotals, groupBySupplier, toPurchaseOrderPayload, hasErrors, hasWarnings, type OrderLine } from './topSellingOrder'

const line = (o: Partial<OrderLine> = {}): OrderLine => ({
  product_id: 'p1', item_code: 'P001', name: 'Paracetamol', unit: 'Strip', qty: '10', supplier_id: 's1', preferred_supplier_id: 's1',
  rate: 8, available_stock: 5, incoming_stock: 0, suggested_qty: 10, reorder_point: 15, ...o,
})
const codes = (l: OrderLine) => lineHints(l).map((h) => h.code)

describe('parseQty — never rounds or coerces what the user typed', () => {
  it.each([['10', 10], ['0.5', 0.5], ['12.25', 12.25], [' 7 ', 7]])('accepts %j', (t, v) => { expect(parseQty(t)).toEqual({ value: v }) })
  it.each([['', 'EMPTY'], ['   ', 'EMPTY'], ['0', 'INVALID'], ['-3', 'INVALID'], ['abc', 'INVALID'], ['1e3', 'INVALID'], ['1,5', 'INVALID'],
    ['1.234', 'DECIMALS'], ['99999999999', 'TOO_LARGE']])('rejects %j as %s', (t, code) => {
    const r = parseQty(t); expect('error' in r && r.error.code).toBe(code)
  })
})

describe('default quantity', () => {
  it('is the engine suggestion rounded UP to a whole unit', () => { expect(defaultQty({ suggested_qty: 6.3 })).toBe('7'); expect(defaultQty({ suggested_qty: 6 })).toBe('6') })
  it('is blank (user must decide) when the engine suggests 0 or has no number — never invented', () => {
    expect(defaultQty({ suggested_qty: 0 })).toBe(''); expect(defaultQty({ suggested_qty: null })).toBe('')
  })
  it('a new line starts with the preferred supplier and the suggested quantity', () => {
    const l = lineFromItem({ product_id: 'p', item_code: 'C', name: 'N', qty_sold: 1, gross_qty: 1, returned_qty: 0, current_stock: 2, available_stock: 2, incoming_stock: 1,
      avg_daily_sales: 1, last_sold_date: null, preferred_supplier_id: 's9', preferred_supplier_name: 'S', suggested_qty: 4.2, reorder_point: 8, order_rate: 3, rank: 1 } as any)
    expect(l).toMatchObject({ qty: '5', supplier_id: 's9', rate: 3, available_stock: 2 })
  })
})

describe('lineHints — stock calculations are never ignored', () => {
  it('a quantity within the suggestion is clean', () => { expect(lineHints(line({ qty: '10' }))).toEqual([]); expect(lineHints(line({ qty: '4' }))).toEqual([]) })
  it('above the suggestion warns with the excess and the stock facts', () => {
    const h = lineHints(line({ qty: '13', incoming_stock: 2 }))
    expect(h).toHaveLength(1)
    expect(h[0]).toMatchObject({ level: 'warning', code: 'EXCEEDS_SUGGESTED', excess: 3 })
    expect(h[0].message).toContain('available 5'); expect(h[0].message).toContain('incoming 2')
  })
  it('a fractional suggestion allows the next whole unit, not more', () => {
    expect(codes(line({ suggested_qty: 6.3, qty: '7' }))).toEqual([]); expect(codes(line({ suggested_qty: 6.3, qty: '8' }))).toEqual(['EXCEEDS_SUGGESTED'])
  })
  it('ordering what stock already covers warns', () => { expect(codes(line({ suggested_qty: 0, qty: '1' }))).toEqual(['STOCK_SUFFICIENT']) })
  it('a product with no calculation warns instead of passing silently', () => { expect(codes(line({ suggested_qty: null }))).toEqual(['NO_CALCULATION']) })
  it('errors: empty / invalid quantity and missing supplier block; warnings are not computed on an invalid quantity', () => {
    expect(codes(line({ qty: '' }))).toEqual(['EMPTY']); expect(codes(line({ qty: '1.234' }))).toEqual(['DECIMALS'])
    expect(codes(line({ supplier_id: '' }))).toEqual(['NO_SUPPLIER'])
    expect(hasErrors(line({ qty: '0' }))).toBe(true); expect(hasErrors(line({ qty: '99' }))).toBe(false); expect(hasWarnings(line({ qty: '99' }))).toBe(true)
  })
})

describe('totals, grouping and the purchase-order payload', () => {
  const a = line({ product_id: 'a', qty: '10', rate: 8, supplier_id: 's1' })
  const b = line({ product_id: 'b', qty: '2.5', rate: 4, supplier_id: 's2' })
  const c = line({ product_id: 'c', qty: '5', rate: null, supplier_id: 's1' })
  it('sums quantity and value; flags when some lines have no rate', () => {
    expect(orderTotals([a, b])).toEqual({ lines: 2, qty: 12.5, value: 90, allValued: true })
    expect(orderTotals([a, c])).toMatchObject({ qty: 15, value: 80, allValued: false })
  })
  it('ignores invalid quantities in the totals', () => { expect(orderTotals([a, line({ product_id: 'x', qty: 'abc' })]).qty).toBe(10) })
  it('one purchase order per supplier', () => {
    const g = groupBySupplier([a, b, c]); expect(g.map((x) => [x.supplier_id, x.lines.map((l) => l.product_id)])).toEqual([['s1', ['a', 'c']], ['s2', ['b']]])
  })
  it('payload matches POST /purchase-orders (qty_ordered, optional rate) and carries the exact typed quantity', () => {
    const p = toPurchaseOrderPayload({ supplier_id: 's1', lines: [a, c] }, 'note')
    expect(p).toEqual({ supplier_id: 's1', notes: 'note', items: [
      { product_id: 'a', product_name: 'Paracetamol', qty_ordered: 10, rate: 8 }, { product_id: 'c', product_name: 'Paracetamol', qty_ordered: 5 }] })
  })
  it('refuses to build a payload from an invalid quantity', () => { expect(() => toPurchaseOrderPayload({ supplier_id: 's1', lines: [line({ qty: '' })] }, 'n')).toThrow() })
})

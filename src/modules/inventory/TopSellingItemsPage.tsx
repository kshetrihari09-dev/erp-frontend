import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { DateRangeFilter } from '@/components/ui/DateRangePopup'
import { Button, Modal, Badge, Pagination, SkeletonRows, Empty, SearchInput, Select } from '@/components/ui'
import { useTopSellingItems, useSuppliers } from '@/hooks/useQuery'
import { useDebounce } from '@/hooks/useDebounce'
import { usePermission } from '@/hooks/usePermission'
import useUIStore from '@/store/uiStore'
import { productsAPI, purchaseOrdersAPI, topSellingItemsAPI } from '@/services/api'
import { QK } from '@/constants'
import { fmt, fmtDate } from '@/utils'
import type { TopSellingItem, OrderCheckResult } from '@/types'
import {
  lineFromItem, lineHints, hasErrors, hasWarnings, orderTotals, groupBySupplier, toPurchaseOrderPayload, type OrderLine,
} from './topSellingOrder'
import { TrendingUp, ShoppingCart, X, AlertTriangle, ArrowUp, ArrowDown, Trash2, Info } from 'lucide-react'

const PERIODS = [
  { value: '7', label: 'Last 7 Days' }, { value: '30', label: 'Last 30 Days' },
  { value: '60', label: 'Last 60 Days' }, { value: '90', label: 'Last 90 Days' }, { value: 'custom', label: 'Custom Range' },
]
const PAGE_SIZE = 20

type SortKey = 'rank' | 'name' | 'stock' | 'avg_daily' | 'last_sold'

/* ───────────────────────────── Order preparation panel ───────────────────────────── */
function OrderPanel({
  lines, suppliers, canCreate, busy, onQty, onSupplier, onRemove, onClear, onApplySupplier, onCreate,
}: {
  lines: OrderLine[]; suppliers: { id: string; name: string }[]; canCreate: boolean; busy: boolean
  onQty: (id: string, v: string) => void; onSupplier: (id: string, v: string) => void
  onRemove: (id: string) => void; onClear: () => void; onApplySupplier: (v: string) => void; onCreate: () => void
}) {
  const totals = orderTotals(lines)
  const groups = groupBySupplier(lines.filter((l) => l.supplier_id))
  const supName = (id: string) => suppliers.find((s) => s.id === id)?.name || 'Supplier'
  const blocked = lines.some(hasErrors)
  const warned = lines.some(hasWarnings)

  return (
    <div className="flex flex-col h-full min-h-0" data-testid="order-panel">
      <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)]">
        <div className="flex items-center gap-2 font-semibold text-sm"><ShoppingCart size={16} /> Order preparation</div>
        {lines.length > 0 && <button className="text-xs text-[var(--text-3)] hover:underline" onClick={onClear}>Clear all</button>}
      </div>

      {lines.length === 0 ? (
        <div className="p-6 text-center text-sm text-[var(--text-4)]">Select products from the list to prepare an order.</div>
      ) : (
        <>
          <div className="px-4 py-2 border-b border-[var(--border)]">
            <Select value="" onChange={(e) => e.target.value && onApplySupplier(e.target.value)} placeholder="Apply one supplier to all lines…"
              options={suppliers.map((s) => ({ value: s.id, label: s.name }))} aria-label="Apply supplier to all lines" />
          </div>
          <ul className="flex-1 overflow-y-auto divide-y divide-[var(--border)]">
            {lines.map((l) => {
              const hints = lineHints(l)
              return (
                <li key={l.product_id} className="px-4 py-3 space-y-2" data-testid={`order-line-${l.item_code}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm truncate">{l.name}</div>
                      <div className="text-[11px] font-mono text-[var(--text-4)]">{l.item_code} · stock {fmt(l.available_stock)}{l.incoming_stock ? ` (+${fmt(l.incoming_stock)} incoming)` : ''}{l.suggested_qty != null ? ` · suggested ${Math.ceil(l.suggested_qty - 1e-9)}` : ''}</div>
                    </div>
                    <button className="p-1 text-[var(--text-4)] hover:text-red-500" onClick={() => onRemove(l.product_id)} aria-label={`Remove ${l.name}`}><X size={16} /></button>
                  </div>
                  <div className="flex gap-2">
                    <input className="erp-input w-24 text-right font-mono" inputMode="decimal" value={l.qty} placeholder="Qty"
                      aria-label={`Order quantity for ${l.name}`} onChange={(e) => onQty(l.product_id, e.target.value)} />
                    <select className="erp-input flex-1 min-w-0" value={l.supplier_id} aria-label={`Supplier for ${l.name}`}
                      onChange={(e) => onSupplier(l.product_id, e.target.value)}>
                      <option value="">Select supplier…</option>
                      {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </div>
                  {hints.map((h, i) => (
                    <div key={i} className={`flex gap-1.5 text-xs ${h.level === 'error' ? 'text-red-500' : 'text-amber-600'}`}>
                      <AlertTriangle size={13} className="mt-0.5 shrink-0" /><span>{h.message}</span>
                    </div>
                  ))}
                </li>
              )
            })}
          </ul>
          <div className="border-t border-[var(--border)] px-4 py-3 space-y-2 bg-[var(--surface-2,transparent)]">
            <div className="flex justify-between text-sm"><span>Products</span><span className="font-mono font-semibold">{totals.lines}</span></div>
            <div className="flex justify-between text-sm"><span>Total quantity</span><span className="font-mono font-semibold" data-testid="total-qty">{fmt(totals.qty)}</span></div>
            {totals.value > 0 && <div className="flex justify-between text-sm"><span>Estimated value{totals.allValued ? '' : ' (partial)'}</span><span className="font-mono">{fmt(totals.value)}</span></div>}
            {groups.length > 0 && (
              <div className="text-xs text-[var(--text-3)]">Will create {groups.length} purchase order{groups.length > 1 ? 's' : ''}: {groups.map((g) => `${supName(g.supplier_id)} (${g.lines.length})`).join(', ')}</div>
            )}
            <Button variant="primary" className="w-full" loading={busy} disabled={!canCreate || blocked || lines.length === 0} onClick={onCreate}>
              Create purchase order{groups.length > 1 ? 's' : ''}
            </Button>
            {!canCreate && <div className="text-xs text-[var(--text-4)] flex gap-1"><Info size={13} className="mt-0.5" />You can prepare an order, but creating purchase orders needs the Purchases → Create permission.</div>}
            {canCreate && blocked && <div className="text-xs text-red-500">Fix the highlighted lines to continue.</div>}
            {canCreate && !blocked && warned && <div className="text-xs text-amber-600">Some quantities need your confirmation before creating.</div>}
          </div>
        </>
      )}
    </div>
  )
}

/* ───────────────────────────── Page ───────────────────────────── */
export default function TopSellingItemsPage() {
  const { can } = usePermission()
  const { success, error, warning } = useUIStore()
  const qc = useQueryClient()

  const [period, setPeriod] = useState('30')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [searchRaw, setSearchRaw] = useState('')
  const search = useDebounce(searchRaw, 300)
  const [category, setCategory] = useState('')
  const [sort, setSort] = useState<SortKey>('rank')
  const [dir, setDir] = useState<'asc' | 'desc' | ''>('')
  const [page, setPage] = useState(1)

  const [lines, setLines] = useState<Record<string, OrderLine>>({})      // kept across pages, searches and filters
  const [drawer, setDrawer] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<OrderCheckResult | null>(null)

  const customReady = period !== 'custom' || (!!dateFrom && !!dateTo)
  const params = useMemo(() => ({
    ...(period === 'custom' ? { date_from: dateFrom, date_to: dateTo } : { period }),
    search: search || undefined, category: category || undefined,
    sort, dir: dir || undefined, page, limit: PAGE_SIZE,
  }), [period, dateFrom, dateTo, search, category, sort, dir, page])

  const { data, isLoading, isFetching, error: loadError } = useTopSellingItems(params, customReady) as any
  const rows: TopSellingItem[] = customReady ? (data?.data ?? []) : []
  const total: number = data?.pagination?.total ?? 0
  const meta = data?.meta
  const summary = data?.summary

  const { data: suppliersData } = useSuppliers({ limit: 500 })
  const suppliers: { id: string; name: string }[] = (suppliersData as any)?.data ?? []
  const { data: categories = [] } = useQuery({
    queryKey: [QK.PRODUCTS, 'categories'],
    queryFn: () => productsAPI.categories().then((r: any) => (r.data?.data ?? []) as string[]),
  })

  // The query is disabled until a custom range is picked. Go back to page 1 whenever the result set changes.
  useEffect(() => { setPage(1) }, [period, dateFrom, dateTo, category, search])

  const selected = Object.values(lines)
  const setLine = (id: string, patch: Partial<OrderLine>) => setLines((m) => (m[id] ? { ...m, [id]: { ...m[id], ...patch } } : m))
  const toggle = (it: TopSellingItem) => setLines((m) => {
    const n = { ...m }; if (n[it.product_id]) delete n[it.product_id]; else n[it.product_id] = lineFromItem(it); return n
  })
  const pageAllSelected = rows.length > 0 && rows.every((r) => lines[r.product_id])
  const togglePage = () => setLines((m) => {
    const n = { ...m }
    if (pageAllSelected) rows.forEach((r) => { delete n[r.product_id] }); else rows.forEach((r) => { if (!n[r.product_id]) n[r.product_id] = lineFromItem(r) })
    return n
  })
  const applySupplier = (id: string) => setLines((m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { ...v, supplier_id: id }])))

  const sortBy = (k: SortKey) => {
    if (sort === k) setDir((d) => ((d || (k === 'name' || k === 'stock' ? 'asc' : 'desc')) === 'asc' ? 'desc' : 'asc'))
    else { setSort(k); setDir('') }
    setPage(1)
  }
  const sortIcon = (k: SortKey) => {
    if (sort !== k) return null
    const eff = dir || (k === 'name' || k === 'stock' ? 'asc' : 'desc')
    return eff === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />
  }

  /* ── create purchase orders (existing POST /purchase-orders, one per supplier) ── */
  const windowForCheck = period === 'custom' ? { date_from: dateFrom, date_to: dateTo } : { period: Number(period) }

  const createOrders = async () => {
    const order = Object.values(lines)
    if (!order.length || order.some(hasErrors)) return
    setBusy(true)
    try {
      // Fresh server-side check with CURRENT stock / incoming / suggestion numbers (the list may be minutes old).
      const check = (await topSellingItemsAPI.checkOrder({ items: order.map((l) => ({ product_id: l.product_id, qty: Number(l.qty) })), ...windowForCheck })).data.data
      if (!check.can_proceed) {
        error('Some lines cannot be ordered', check.items.filter((i) => i.level === 'error').map((i) => `${i.name || 'Product'}: ${i.issues[0]?.message}`).join(' · '))
        return
      }
      if (check.requires_acknowledgement) { setConfirm(check); return }     // never proceed past a warning silently
      await submit(order)
    } catch (e: any) {
      error('Could not check the order', e?.message)
    } finally { setBusy(false) }
  }

  const submit = async (order: OrderLine[]) => {
    const note = `Prepared from Top Selling Items (${meta?.dateFrom ?? ''} to ${meta?.dateTo ?? ''})`
    const groups = groupBySupplier(order)
    const created: string[] = []
    const remaining = new Set(order.map((l) => l.product_id))
    setBusy(true)
    try {
      for (const g of groups) {                                              // sequential: stop at the first failure, keep what is left
        const res = await purchaseOrdersAPI.create(toPurchaseOrderPayload(g, note))
        created.push((res.data.data as any)?.order_no || 'PO')
        g.lines.forEach((l) => remaining.delete(l.product_id))
        setLines((m) => { const n = { ...m }; g.lines.forEach((l) => delete n[l.product_id]); return n })
      }
      success(`${created.length} purchase order${created.length > 1 ? 's' : ''} created`, created.join(', '))
      setDrawer(false)
    } catch (e: any) {
      if (created.length) warning(`Created ${created.join(', ')} — the rest was NOT created`, `${remaining.size} product(s) are still in the order panel. ${e?.message || ''}`)
      else error('Failed to create purchase order', e?.message)
    } finally {
      qc.invalidateQueries({ queryKey: [QK.PURCHASE_ORDERS] }); qc.invalidateQueries({ queryKey: [QK.TOP_SELLING_ITEMS] })
      setBusy(false); setConfirm(null)
    }
  }

  const canCreate = can('purchases.create')
  const panelProps = {
    lines: selected, suppliers, canCreate, busy,
    onQty: (id: string, v: string) => setLine(id, { qty: v }), onSupplier: (id: string, v: string) => setLine(id, { supplier_id: v }),
    onRemove: (id: string) => setLines((m) => { const n = { ...m }; delete n[id]; return n }),
    onClear: () => setLines({}), onApplySupplier: applySupplier, onCreate: createOrders,
  }

  const th = (label: string, k?: SortKey, cls = '') => (
    <th className={`px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-[var(--text-3)] whitespace-nowrap ${cls}`}>
      {k ? <button className="inline-flex items-center gap-1 hover:text-[var(--text-1)]" onClick={() => sortBy(k)}>{label}{sortIcon(k)}</button> : label}
    </th>
  )

  return (
    <div className="p-4 md:p-6 space-y-4 pb-24 lg:pb-6">
      <div className="flex items-center gap-2">
        <TrendingUp size={20} />
        <div>
          <h1 className="text-lg font-bold leading-tight">Top Selling Items</h1>
          <p className="text-xs text-[var(--text-3)]">Ranked by net quantity sold (posted sales minus sales returns; cancelled invoices excluded)</p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <Select value={period} onChange={(e) => setPeriod(e.target.value)} options={PERIODS} className="w-auto min-w-[150px]" aria-label="Period" />
        {period === 'custom' && (
          <DateRangeFilter fromAD={dateFrom} toAD={dateTo} emptyLabel="Select date range"
            onApply={(r) => { setDateFrom(r.fromAD); setDateTo(r.toAD) }} onClear={() => { setDateFrom(''); setDateTo('') }} />
        )}
        <Select value={category} onChange={(e) => setCategory(e.target.value)} placeholder="All Categories"
          options={categories.map((c) => ({ value: c, label: c }))} className="w-auto min-w-[160px]" aria-label="Category" />
        <SearchInput value={searchRaw} onChange={setSearchRaw} placeholder="Search name or item code…" className="w-full sm:w-64 sm:ml-auto" />
      </div>

      {meta && (
        <div className="text-xs text-[var(--text-3)] flex flex-wrap gap-x-4 gap-y-1" data-testid="range-note">
          <span>{fmtDate(meta.dateFrom)} – {fmtDate(meta.dateTo)} ({meta.days} day{meta.days > 1 ? 's' : ''})</span>
          {summary && <span>{summary.ranked_products} products · {fmt(summary.total_qty_sold)} units sold</span>}
          {meta.clamped_to_fiscal_year && meta.fiscal_year && <Badge status="warning">Limited to fiscal year {meta.fiscal_year.name}</Badge>}
        </div>
      )}
      {period === 'custom' && !customReady && <div className="text-sm text-[var(--text-3)]">Pick a date range to see the ranking.</div>}
      {loadError && <div className="text-sm text-red-500" role="alert">{(loadError as any).message || 'Could not load the ranking'}</div>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px] items-start">
        <div className="card overflow-hidden">
          {/* Desktop / tablet table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-[var(--border)]">
                <tr>
                  <th className="px-3 py-2.5 w-8"><input type="checkbox" checked={pageAllSelected} onChange={togglePage} aria-label="Select all on this page" /></th>
                  {th('Rank', 'rank')}{th('Product', 'name')}{th('Qty sold', 'rank', 'text-right')}{th('Stock', 'stock', 'text-right')}
                  {th('Avg/day', 'avg_daily', 'text-right')}{th('Last sold', 'last_sold')}{th('Preferred supplier')}
                </tr>
              </thead>
              <tbody>
                {isLoading && <SkeletonRows cols={8} rows={6} />}
                {rows.map((r) => (
                  <tr key={r.product_id} className={`border-b border-[var(--border)] ${lines[r.product_id] ? 'bg-[var(--brand-soft,rgba(99,102,241,.07))]' : ''}`}>
                    <td className="px-3 py-2.5"><input type="checkbox" checked={!!lines[r.product_id]} onChange={() => toggle(r)} aria-label={`Select ${r.name}`} /></td>
                    <td className="px-3 py-2.5 font-mono font-semibold">#{r.rank}</td>
                    <td className="px-3 py-2.5 min-w-[180px]"><div className="font-semibold">{r.name}</div><div className="text-[11px] font-mono text-[var(--text-4)]">{r.item_code}{r.category ? ` · ${r.category}` : ''}</div></td>
                    <td className="px-3 py-2.5 text-right font-mono">{fmt(r.qty_sold)}{r.returned_qty > 0 && <div className="text-[10px] text-[var(--text-4)]">net of {fmt(r.returned_qty)} returned</div>}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{fmt(r.current_stock)}{!!r.incoming_stock && <div className="text-[10px] text-[var(--text-4)]">+{fmt(r.incoming_stock)} incoming</div>}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{fmt(r.avg_daily_sales)}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap">{fmtDate(r.last_sold_date)}</td>
                    <td className="px-3 py-2.5">{r.preferred_supplier_name || <span className="text-[var(--text-4)]">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="md:hidden divide-y divide-[var(--border)]">
            {isLoading && <div className="p-4 text-sm text-[var(--text-4)]">Loading…</div>}
            {rows.map((r) => (
              <div key={r.product_id} className={`p-3 flex gap-3 ${lines[r.product_id] ? 'bg-[var(--brand-soft,rgba(99,102,241,.07))]' : ''}`}>
                <input type="checkbox" className="mt-1" checked={!!lines[r.product_id]} onChange={() => toggle(r)} aria-label={`Select ${r.name}`} />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex justify-between gap-2"><div className="font-semibold text-sm">{r.name}</div><span className="font-mono text-xs font-bold">#{r.rank}</span></div>
                  <div className="text-[11px] font-mono text-[var(--text-4)]">{r.item_code}{r.category ? ` · ${r.category}` : ''}</div>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
                    <span>Sold: <b className="font-mono">{fmt(r.qty_sold)}</b></span><span>Stock: <b className="font-mono">{fmt(r.current_stock)}</b></span>
                    <span>Avg/day: <b className="font-mono">{fmt(r.avg_daily_sales)}</b></span><span>Last: <b>{fmtDate(r.last_sold_date)}</b></span>
                  </div>
                  <div className="text-xs text-[var(--text-3)]">Supplier: {r.preferred_supplier_name || '—'}</div>
                </div>
              </div>
            ))}
          </div>

          {!isLoading && customReady && rows.length === 0 && !loadError && <Empty message="No sales found for this period and filters" />}
          <Pagination page={page} total={total} limit={PAGE_SIZE} onChange={setPage} />
          {isFetching && !isLoading && <div className="h-0.5 bg-brand/40 animate-pulse" />}
        </div>

        {/* Desktop order panel */}
        <aside className="hidden lg:block card sticky top-4 max-h-[calc(100vh-2rem)] overflow-hidden"><OrderPanel {...panelProps} /></aside>
      </div>

      {/* Mobile / tablet: order bar + drawer */}
      <div className="lg:hidden fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface,#fff)] px-4 py-2.5 flex items-center justify-between"
        style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom))' }}>
        <div className="text-sm"><b>{selected.length}</b> selected · qty <b className="font-mono">{fmt(orderTotals(selected).qty)}</b></div>
        <Button variant="primary" size="sm" icon={<ShoppingCart size={14} />} disabled={!selected.length} onClick={() => setDrawer(true)}>Review order</Button>
      </div>
      <Modal open={drawer} onClose={() => setDrawer(false)} title="Order preparation" size="lg" fullScreenOnMobile bodyClassName="p-0">
        <div className="h-[70vh] min-h-[320px]"><OrderPanel {...panelProps} /></div>
      </Modal>

      {/* Warnings must be acknowledged explicitly */}
      <Modal open={!!confirm} onClose={() => setConfirm(null)} title="Confirm order quantities" size="md"
        footer={<><Button onClick={() => setConfirm(null)}>Go back and edit</Button>
          <Button variant="primary" loading={busy} onClick={() => submit(Object.values(lines))}>I understand — create purchase orders</Button></>}>
        <div className="space-y-3" data-testid="confirm-warnings">
          <p className="text-sm">These quantities differ from what the stock calculation suggests (checked against current stock just now):</p>
          {confirm?.items.filter((i) => i.level === 'warning').map((i) => (
            <div key={i.product_id} className="text-sm border border-amber-300/60 rounded-md p-2.5 bg-amber-50/50 dark:bg-amber-900/10">
              <div className="font-semibold">{i.name} — ordering {fmt(i.qty)}</div>
              {i.issues.map((x, k) => <div key={k} className="text-xs text-amber-700 dark:text-amber-400">{x.message}</div>)}
            </div>
          ))}
        </div>
      </Modal>
    </div>
  )
}

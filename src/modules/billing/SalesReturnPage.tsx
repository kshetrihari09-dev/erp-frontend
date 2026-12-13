/**
 * SalesReturnPage.tsx — Sales Return
 *
 * Route: /sales-returns   (unchanged)
 *
 *   - New Return  → two modes:
 *       Against Sales Invoice   (a) pick one original invoice (SalesReturnAgainstInvoice), or
 *                               (b) customer + products, the server matching each unit to the customer's real earlier sale
 *                                   (SalesReturnBilling — the original screen, unchanged);
 *       Direct (No Invoice)     customer or walk-in + products from the product master, batch, qty, return rate
 *                               (SalesReturnDirect) — recorded as return_type 'direct', never linked to an invoice.
 *   - All Returns → searchable / filterable / paginated list (type, status, drafts), view detail, print / reprint,
 *                   cancel a posted return, edit / delete a draft
 *
 * The page never decides money: pricing, tax, rounding, returnable quantity, batch restore, settlement
 * limits and voucher numbers all come from the backend (services/salesReturnService.js).
 */
import { useState, useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { RotateCcw, FilePlus, List, Search, X, Printer, Eye, Ban, Pencil, Trash2 } from 'lucide-react'
import { salesReturnsAPI, partiesAPI } from '@/services/api'
import useUIStore from '@/store/uiStore'
import { Button, Tabs, Badge, Pagination, SkeletonRows, Empty, Modal } from '@/components/ui'
import { DateRangeFilter } from '@/components/ui/DateRangePopup'
import { PrintPreviewModal } from '@/components/print'
import type { PrintData } from '@/components/print'
import { formatDisplayDate } from '@/utils/dateSystem'
import { fmt } from '@/utils'
import SalesReturnBilling from './SalesReturnBilling'
import SalesReturnDirect from './SalesReturnDirect'
import SalesReturnAgainstInvoice from './SalesReturnAgainstInvoice'
import { CustomerPicker, type CustomerOpt } from './SalesReturnCustomerPicker'
import { type Settlement, type ReturnDetail, type ReturnType, type ReturnStatus, WRAP_PILL, SETTLE_LABEL, RETURN_TYPE_LABEL, NO_INVOICE_TEXT, num, d10, errMsg, settlementText, returnToPrintData } from './salesReturnShared'

export { returnToPrintData }

const LIMIT = 20
// ─── All Returns ─────────────────────────────────────────────────────────────────
interface ListRow {
  id: string; voucher_no: string; voucher_date: string; narration?: string; total_amount: number; status: string
  party_name?: string; party_id?: string; original_invoice_no?: string; sales_return_id?: string | null
  settlement?: Settlement | null; refund_amount?: number | null
  return_type?: ReturnType | null; return_status?: ReturnStatus | null; return_reason?: string | null
}

const TypePill = ({ t }: { t?: ReturnType | null }) => (
  <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${t === 'direct' ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-600'}`}>
    {t === 'direct' ? 'Direct' : 'Invoice'}
  </span>
)

function AllReturns({ refreshKey, onEditDraft, onChanged }: { refreshKey: number; onEditDraft: (id: string) => void; onChanged: () => void }) {
  const { error } = useUIStore()
  const dateMode = useUIStore(s => s.dateMode)
  const [rows, setRows] = useState<ListRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [sp] = useSearchParams()
  const initial = sp.get('search') || ''      // e.g. arriving from a cancelled invoice: ?search=SR-2083-00045
  const [search, setSearch] = useState(initial)
  const [q, setQ] = useState(initial)
  const [dFrom, setDFrom] = useState('')
  const [dTo, setDTo] = useState('')
  const [customer, setCustomer] = useState<CustomerOpt | null>(null)
  const [status, setStatus] = useState('')
  const [rtype, setRtype] = useState('')
  const [cancelFor, setCancelFor] = useState<{ id: string; no: string } | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [view, setView] = useState<{ row: ListRow; detail: ReturnDetail | null; loading: boolean } | null>(null)
  const [printData, setPrint] = useState<PrintData | null>(null)

  useEffect(() => { const t = setTimeout(() => { setQ(search); setPage(1) }, 300); return () => clearTimeout(t) }, [search])
  useEffect(() => { setPage(1) }, [dFrom, dTo, customer, status, rtype])

  useEffect(() => {
    let live = true
    setLoading(true)
    // Drafts have no voucher yet, so they come from the records endpoint (every sales_returns row); everything else is the voucher list.
    const req = status === 'DRAFT'
      ? salesReturnsAPI.records({ page, limit: LIMIT, status: 'draft', return_type: rtype || undefined, search: q || undefined, from: dFrom || undefined, to: dTo || undefined, party_id: customer?.id })
          .then(r => ({ ...r, data: { ...r.data, data: ((r.data?.data ?? []) as Record<string, unknown>[]).map(x => ({
            id: x.id, voucher_no: (x.return_no as string) || 'Draft', voucher_date: x.return_date, total_amount: x.net_credit, status: 'DRAFT',
            party_name: x.party_name, original_invoice_no: x.invoice_no, sales_return_id: x.id, settlement: x.settlement,
            return_type: x.return_type, return_status: 'draft', return_reason: x.return_reason,
          })) } }))
      : salesReturnsAPI.list({ page, limit: LIMIT, search: q || undefined, date_from: dFrom || undefined, date_to: dTo || undefined, party_id: customer?.id, status: status || undefined, return_type: rtype || undefined })
    req.then(r => { if (!live) return; setRows((r.data?.data ?? []) as ListRow[]); setTotal(r.data?.pagination?.total ?? 0) })
      .catch(e => { if (live) error(errMsg(e, 'Could not load returns')) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [page, q, dFrom, dTo, customer, status, rtype, refreshKey, error])

  async function fetchDetail(row: ListRow): Promise<ReturnDetail | null> {
    if (!row.sales_return_id) return null            // recorded before detailed tracking
    try {
      // a draft has no voucher: read the return record itself
      return ((row.return_status === 'draft' ? await salesReturnsAPI.record(row.sales_return_id) : await salesReturnsAPI.detail(row.id)).data?.data) as ReturnDetail
    } catch { return null }
  }
  async function openView(row: ListRow) {
    setView({ row, detail: null, loading: true })
    const d = await fetchDetail(row)
    setView({ row, detail: d, loading: false })
  }
  async function doPrint(row: ListRow) {
    const d = await fetchDetail(row)
    if (d) { setPrint(returnToPrintData(d)); return }
    setPrint({   // older return: only the voucher summary exists
      voucherNo: row.voucher_no, type: 'SALE_RETURN', date: d10(row.voucher_date), referenceNo: row.original_invoice_no,
      partyName: row.party_name, narration: row.narration || undefined, netTotal: num(row.total_amount),
    })
  }

  async function doCancel() {
    if (!cancelFor || cancelling) return
    setCancelling(true)
    try {
      await salesReturnsAPI.cancel(cancelFor.id, cancelReason.trim())
      useUIStore.getState().success(`Return ${cancelFor.no} cancelled`, 'Stock and accounts have been reversed.')
      setCancelFor(null); setCancelReason(''); setView(null); onChanged()
    } catch (e) { error('Return not cancelled', errMsg(e, '')) } finally { setCancelling(false) }
  }
  async function doDeleteDraft(r: ListRow) {
    if (!r.sales_return_id || !window.confirm('Delete this draft? Nothing was posted, so no stock or accounts are affected.')) return
    try { await salesReturnsAPI.deleteDirectDraft(r.sales_return_id); setView(null); onChanged() } catch (e) { error('Could not delete the draft', errMsg(e, '')) }
  }
  const isDraft = (r: ListRow) => r.return_status === 'draft'
  const canCancel = (r: ListRow, d: ReturnDetail | null) => r.return_status === 'posted' && !!r.sales_return_id && String(r.status).toUpperCase() === 'POSTED' && !d?.is_cancellation
  const rowStatus = (r: ListRow) => (r.return_status === 'cancelled' || String(r.status).toUpperCase() === 'REVERSED' ? 'cancelled' : (r.return_status ?? r.status ?? 'posted')).toString().toLowerCase()
  const actions = (r: ListRow) => (
    <div className="flex gap-1 justify-end">
      <Button variant="ghost" size="sm" icon={<Eye size={13} />} onClick={() => openView(r)}>View</Button>
      {isDraft(r)
        ? <Button variant="ghost" size="sm" icon={<Pencil size={13} />} onClick={() => r.sales_return_id && onEditDraft(r.sales_return_id)}>Edit</Button>
        : <Button variant="ghost" size="sm" icon={<Printer size={13} />} onClick={() => doPrint(r)}>Print</Button>}
    </div>
  )

  return (
    <div className="space-y-3">
      <div className="grid gap-2 md:grid-cols-6">
        <div className="relative md:col-span-2">
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-4)]" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Return no., invoice no., customer…" aria-label="Search returns"
            className="w-full h-9 pl-8 pr-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm outline-none focus:border-brand" />
        </div>
        <div className="md:col-span-2"><CustomerPicker value={customer} onChange={setCustomer} /></div>
        <select value={status} onChange={e => setStatus(e.target.value)} aria-label="Status" className="h-9 px-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm">
          <option value="">All statuses</option><option value="POSTED">Posted</option><option value="REVERSED">Cancelled</option><option value="DRAFT">Drafts</option>
        </select>
        <select value={rtype} onChange={e => setRtype(e.target.value)} aria-label="Return type" className="h-9 px-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm">
          <option value="">All types</option><option value="invoice">Against invoice</option><option value="direct">Direct (no invoice)</option>
        </select>
        <label className="text-xs text-[var(--text-3)] flex items-center gap-2 md:col-span-4">Date
          <DateRangeFilter fromAD={dFrom} toAD={dTo} emptyLabel="All dates"
            onApply={r => { setDFrom(r.fromAD); setDTo(r.toAD) }} onClear={() => { setDFrom(''); setDTo('') }} />
        </label>
        {(dFrom || dTo || customer || status || rtype || search) && <div><Button variant="ghost" size="sm" onClick={() => { setDFrom(''); setDTo(''); setCustomer(null); setStatus(''); setRtype(''); setSearch('') }}>Clear filters</Button></div>}
      </div>

      {/* desktop */}
      <div className="hidden md:block rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-xs text-[var(--text-4)] text-left"><th className="px-3 py-2">Return No.</th><th>Type</th><th>Date</th><th>Invoice</th><th>Customer</th><th>Settlement</th><th className="text-right">Credit</th><th>Status</th><th className="px-3" /></tr></thead>
          <tbody>
            {loading ? <SkeletonRows cols={9} /> : rows.length === 0 ? <tr><td colSpan={9}><Empty message="No sales returns found" /></td></tr>
              : rows.map(r => (
                <tr key={r.id} className="border-t border-[var(--border)]">
                  <td className="px-3 py-2 font-medium">{r.voucher_no}</td><td><TypePill t={r.return_type} /></td><td>{formatDisplayDate(d10(r.voucher_date), dateMode)}</td>
                  <td>{r.original_invoice_no || (r.return_type === 'direct' ? <span className="text-xs text-[var(--text-4)]">No invoice</span> : '—')}</td><td>{r.party_name || 'Walk-in'}</td>
                  <td className="text-xs text-[var(--text-3)]">{r.settlement ? SETTLE_LABEL[r.settlement] : '—'}</td>
                  <td className="text-right font-semibold">{fmt(r.total_amount)}</td><td><Badge status={rowStatus(r)} /></td>
                  <td className="px-3">{actions(r)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {/* mobile */}
      <div className="md:hidden space-y-2">
        {loading ? <div className="text-center text-sm text-[var(--text-4)] py-6">Loading…</div> : rows.length === 0 ? <Empty message="No sales returns found" />
          : rows.map(r => (
            <div key={r.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-1">
              <div className="flex justify-between"><span className="flex items-center gap-2"><b>{r.voucher_no}</b><TypePill t={r.return_type} /></span><Badge status={rowStatus(r)} /></div>
              <div className="text-xs text-[var(--text-3)]">{r.party_name || 'Walk-in'} · {r.return_type === 'direct' ? 'No invoice' : `Inv ${r.original_invoice_no || '—'}`} · {formatDisplayDate(d10(r.voucher_date), dateMode)}</div>
              <div className="flex justify-between items-center"><span className="text-xs text-[var(--text-4)]">{r.settlement ? SETTLE_LABEL[r.settlement] : ''}</span><b>{fmt(r.total_amount)}</b></div>
              {actions(r)}
            </div>
          ))}
      </div>
      {total > LIMIT && <Pagination page={page} total={total} limit={LIMIT} onChange={setPage} />}

      <Modal open={!!view} onClose={() => setView(null)} title={view ? `Sales return ${view.row.voucher_no}` : ''} size="lg"
        footer={view && <>
          <Button variant="secondary" onClick={() => setView(null)}>Close</Button>
          {isDraft(view.row) && <Button variant="danger" icon={<Trash2 size={14} />} onClick={() => doDeleteDraft(view.row)}>Delete draft</Button>}
          {isDraft(view.row) && <Button variant="primary" icon={<Pencil size={14} />} onClick={() => { const id = view.row.sales_return_id; setView(null); if (id) onEditDraft(id) }}>Edit / post draft</Button>}
          {canCancel(view.row, view.detail) && <Button variant="danger" icon={<Ban size={14} />} onClick={() => setCancelFor({ id: view.row.sales_return_id!, no: view.row.voucher_no })}>Cancel return</Button>}
          {!isDraft(view.row) && <Button variant="primary" icon={<Printer size={14} />} onClick={() => doPrint(view.row)}>Print</Button>}
        </>}>
        {view?.loading && <div className="text-sm text-[var(--text-4)]">Loading…</div>}
        {view && !view.loading && !view.detail && (
          <div className="text-sm space-y-1">
            <div>Invoice <b>{view.row.original_invoice_no || '—'}</b> · {view.row.party_name || 'Walk-in'} · {formatDisplayDate(d10(view.row.voucher_date), dateMode)}</div>
            <div>Credit <b>{fmt(view.row.total_amount)}</b></div>
            <div className="text-xs text-[var(--text-3)]">This return was recorded before line-level tracking, so only the voucher summary is available.</div>
          </div>
        )}
        {view?.detail && (
          <div className="text-sm space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <TypePill t={view.detail.return_type} />
              {view.detail.return_type === 'direct' ? <b>{NO_INVOICE_TEXT}</b> : <span>Invoice <b>{view.detail.invoice_no}</b></span>}
              <span>· {view.detail.party_name || 'Walk-in'} · {formatDisplayDate(d10(view.detail.return_date), dateMode)}</span>
              {view.detail.status === 'cancelled' && <Badge status="cancelled" />}{view.detail.status === 'draft' && <Badge status="draft" />}
            </div>
            {view.detail.return_reason && <div className="text-xs">Reason: <b>{view.detail.return_reason}</b></div>}
            {view.detail.status === 'cancelled' && <div className="text-xs text-red-600">Cancelled{view.detail.voided_at ? ` on ${formatDisplayDate(d10(view.detail.voided_at), dateMode)}` : ''}{view.detail.void_reason ? `: ${view.detail.void_reason}` : ''}</div>}
            <div className="rounded-lg border border-[var(--border)] divide-y divide-[var(--border)]">
              {view.detail.items.map(i => (
                <div key={i.id} className="flex justify-between gap-2 px-3 py-1.5"><span className="truncate">{i.product_name} <span className="text-[var(--text-4)]">· {i.batch_no || '—'}</span></span><span className="whitespace-nowrap">{num(i.qty)}{num(i.bonus) > 0 ? ` + ${num(i.bonus)} bonus` : ''} × {fmt(i.rate)}{num(i.cc_amount) > 0 ? ` + C.C ${fmt(i.cc_amount)}` : ''} → <b>{fmt(i.net_amount)}</b></span></div>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1 text-xs text-[var(--text-3)]">
              <span>Goods {fmt(view.detail.goods_amount)}</span><span>Discount reversed {fmt(view.detail.discount_amount)}</span><span>C.C Charge {fmt(view.detail.cc_amount)}</span>
              <span>VAT {fmt(view.detail.tax_amount)}</span><span>Round off {fmt(view.detail.round_off)}</span>
            </div>
            <div className="flex justify-between text-base font-bold"><span>Net credit</span><span>{fmt(view.detail.net_credit)}</span></div>
            <div className="text-xs text-[var(--text-3)]">{settlementText(view.detail)}{view.detail.refund_voucher_no ? ` · Refund voucher ${view.detail.refund_voucher_no}` : ''}</div>
            {view.detail.narration && <div className="text-xs">Narration: {view.detail.narration}</div>}
          </div>
        )}
      </Modal>
      <Modal open={!!cancelFor} onClose={() => { setCancelFor(null); setCancelReason('') }} title={cancelFor ? `Cancel return ${cancelFor.no}?` : ''} size="sm"
        footer={<><Button variant="secondary" onClick={() => { setCancelFor(null); setCancelReason('') }}>Keep return</Button>
          <Button variant="danger" disabled={cancelReason.trim().length < 3 || cancelling} onClick={doCancel}>Cancel return</Button></>}>
        <div className="text-sm space-y-2">
          <div>This reverses the credit note (and any refund) and takes the returned goods back out of stock. It is refused if that stock has already been sold again.</div>
          <label className="text-xs font-semibold text-[var(--text-3)]" htmlFor="cancel-reason">Reason for cancelling <span style={{ color: 'var(--danger,#dc2626)' }}>*</span></label>
          <input id="cancel-reason" className="erp-input" value={cancelReason} maxLength={500} onChange={e => setCancelReason(e.target.value)} autoFocus />
        </div>
      </Modal>
      <PrintPreviewModal data={printData} open={!!printData} onClose={() => setPrint(null)} />
    </div>
  )
}

// ─── Page ────────────────────────────────────────────────────────────────────────
type Mode = 'invoice' | 'direct'
type InvoiceWay = 'pick' | 'auto'

export default function SalesReturnPage() {
  const [sp] = useSearchParams()
  const [tab, setTab] = useState(sp.get('search') ? 'all' : 'new')
  const [mode, setMode] = useState<Mode>('invoice')
  const [way, setWay] = useState<InvoiceWay>('pick')
  const [draftId, setDraftId] = useState<string | null>(null)
  const [printData, setPrint] = useState<PrintData | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const theme = useUIStore(s => s.theme)
  const bump = () => setRefreshKey(k => k + 1)
  const editDraft = (id: string) => { setDraftId(id); setMode('direct'); setTab('new') }
  const onNew = tab === 'new'
  return (
    // same shell as the Sales page: pos-theme + sales-two-step give the identical look on desktop and phone
    <div className={`pos-theme sales-two-step ${theme === 'dark' ? 'dark' : ''}`}>
      <div className="page-header">
        <div>
          <div className="page-breadcrumb">Transactions</div>
          <h1 className="page-title">Sales Return</h1>
        </div>
      </div>
      <Tabs tabs={[{ id: 'new', label: 'New Return', icon: <FilePlus size={14} /> }, { id: 'all', label: 'All Returns', icon: <List size={14} /> }]} active={tab} onChange={setTab} />

      {/* the three entry screens stay mounted (hidden when not shown) so a half-entered return is never lost by switching mode or tab */}
      <div hidden={!onNew} className="space-y-4">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Return mode">
          <button type="button" aria-pressed={mode === 'invoice'} onClick={() => setMode('invoice')} style={WRAP_PILL} className={`pos-mode-pill ${mode === 'invoice' ? 'pos-mode-pill--active' : ''}`}>Against Sales Invoice</button>
          <button type="button" aria-pressed={mode === 'direct'} onClick={() => setMode('direct')} style={WRAP_PILL} className={`pos-mode-pill ${mode === 'direct' ? 'pos-mode-pill--active' : ''}`}>Direct Sales Return (Without Original Invoice)</button>
        </div>
        {mode === 'invoice' && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-3)]" role="group" aria-label="How to find the invoice">
            <span>Find the invoice by:</span>
            <button type="button" aria-pressed={way === 'pick'} onClick={() => setWay('pick')} className={`px-2.5 h-7 rounded-full border ${way === 'pick' ? 'border-brand bg-brand/10 text-brand font-semibold' : 'border-[var(--border)]'}`}>Choosing an invoice</button>
            <button type="button" aria-pressed={way === 'auto'} onClick={() => setWay('auto')} className={`px-2.5 h-7 rounded-full border ${way === 'auto' ? 'border-brand bg-brand/10 text-brand font-semibold' : 'border-[var(--border)]'}`}>Customer + products (auto-match)</button>
          </div>
        )}
        <div hidden={!(mode === 'invoice' && way === 'auto')}><SalesReturnBilling active={onNew && mode === 'invoice' && way === 'auto'} onPosted={bump} /></div>
        <div hidden={!(mode === 'invoice' && way === 'pick')}>
          <SalesReturnAgainstInvoice active={onNew && mode === 'invoice' && way === 'pick'} onPosted={bump} onPrint={d => setPrint(returnToPrintData(d))} />
        </div>
        <div hidden={mode !== 'direct'}>
          <SalesReturnDirect active={onNew && mode === 'direct'} draftId={draftId} onDraftHandled={() => setDraftId(null)} onPosted={bump} onPrint={d => setPrint(returnToPrintData(d))} />
        </div>
      </div>
      {tab === 'all' && <AllReturns refreshKey={refreshKey} onEditDraft={editDraft} onChanged={bump} />}
      <PrintPreviewModal data={printData} open={!!printData} onClose={() => setPrint(null)} />
    </div>
  )
}

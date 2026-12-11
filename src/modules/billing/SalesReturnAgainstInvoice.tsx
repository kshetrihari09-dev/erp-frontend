/**
 * SalesReturnAgainstInvoice.tsx — return products against ONE chosen original sales invoice.
 *
 * Search/pick an invoice → its real lines load with sold qty, already-returned qty and what is still returnable →
 * enter the quantity coming back per line (never more than remaining) → the SERVER prices it exactly as the invoice
 * was sold (original rate, discount, VAT share, batch) → choose settlement → post. The invoice reference is kept on the
 * return. All validation (quantity vs sold − returned, expiry flag, settlement limits, fiscal year) is the server's; this
 * screen only mirrors the quantity limit so the user sees the problem before posting.
 *
 * (The other way to return against invoices — pick customer + products and let the server match them to the customer's
 *  invoices — is SalesReturnBilling, offered next to this one under "Against Sales Invoice".)
 */
import { useState, useEffect, useRef, useMemo } from 'react'
import { Search, X, WifiOff, Send, FileText } from 'lucide-react'
import { salesReturnsAPI } from '@/services/api'
import useUIStore from '@/store/uiStore'
import { useOffline } from '@/offline/OfflineProvider'
import DateSystemInput from '@/components/shared/DateSystemInput'
import FiscalYearHint, { useFiscalYearCheck } from '@/components/forms/FiscalYearHint'
import { Button, Modal, Alert, Empty } from '@/components/ui'
import { fmt } from '@/utils'
import { formatDisplayDate } from '@/utils/dateSystem'
import { type Settlement, type ReturnDetail, WRAP_PILL, SETTLE_LABEL, num, d10, errMsg, uuid } from './salesReturnShared'

const today = () => new Date().toISOString().slice(0, 10)

interface InvoiceRow { id: string; invoice_no: string; date_ad: string; party_name?: string; party_phone?: string; net_total: number; returnable_qty: number; returnable_value: number }
interface InvItem { id: string; product_id: string; product_name: string; batch_no?: string; expiry?: string; sold_qty: number; returned_qty: number; remaining_qty: number; rate: number; discount_pct: number; expired: boolean }
interface InvoiceFull {
  id: string; invoice_no: string; date_ad: string; party_id?: string | null; party?: { name?: string } | null; net_total: number; due_amount: number
  returnable_value: number; previous_returns: { id: string; return_no: string; net_credit: number }[]; items: InvItem[]
}
interface Preview { totals: { goods: number; discount: number; tax: number; round_off: number; net_credit: number }; refundable: number; invoice_due: number; applied_if_adjusted: number }

export default function SalesReturnAgainstInvoice({ active, onPosted, onPrint }: { active: boolean; onPosted?: (d: ReturnDetail) => void; onPrint?: (d: ReturnDetail) => void }) {
  const { success, error: toastError } = useUIStore()
  const dateMode = useUIStore(s => s.dateMode)
  const { isOnline } = useOffline()

  const [q, setQ] = useState('')
  const [invoices, setInvoices] = useState<InvoiceRow[]>([])
  const [searching, setSearching] = useState(false)
  const [inv, setInv] = useState<InvoiceFull | null>(null)
  const [loadingInv, setLoadingInv] = useState(false)
  const [qty, setQty] = useState<Record<string, string>>({})
  const [date, setDate] = useState(today())
  const [narration, setNarration] = useState('')
  const [settlement, setSettlement] = useState<Settlement>('adjust')
  const [refundAmt, setRefundAmt] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewErr, setPreviewErr] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState<ReturnDetail | null>(null)
  const txn = useRef(uuid())
  const savingRef = useRef(false)
  const seq = useRef(0)
  const fyCheck = useFiscalYearCheck(date)

  // ── invoice search (debounced) ──
  useEffect(() => {
    if (!active || inv) return
    let live = true
    setSearching(true)
    const t = setTimeout(async () => {
      try {
        const r = await salesReturnsAPI.invoices({ search: q.trim() || undefined, limit: 15 })
        if (live) setInvoices((r.data?.data ?? []) as InvoiceRow[])
      } catch { if (live) setInvoices([]) } finally { if (live) setSearching(false) }
    }, 250)
    return () => { live = false; clearTimeout(t) }
  }, [q, active, inv])

  async function pick(row: InvoiceRow) {
    setLoadingInv(true)
    try {
      const r = await salesReturnsAPI.invoice(row.id)
      const full = r.data?.data as InvoiceFull
      setInv(full); setQty({}); setPreview(null); setPreviewErr(''); setRefundAmt(''); setNarration('')
      setSettlement(full.party_id ? 'adjust' : 'cash_refund')
      setDate(d => (d < d10(full.date_ad) ? d10(full.date_ad) : d)); txn.current = uuid()
    } catch (e) { toastError('Could not open the invoice', errMsg(e, '')) } finally { setLoadingInv(false) }
  }

  function clearInvoice() { setInv(null); setQty({}); setPreview(null); setQ(''); setRefundAmt(''); txn.current = uuid() }

  const walkinInvoice = !!inv && !inv.party_id
  const requested = useMemo(() => (inv?.items ?? []).map(i => ({ sale_item_id: i.id, qty: Number(qty[i.id]) || 0 })).filter(r => r.qty > 0), [inv, qty])
  const overLimit = (i: InvItem) => (Number(qty[i.id]) || 0) > i.remaining_qty + 1e-9
  const anyOver = !!inv && inv.items.some(overLimit)
  const anyBadNumber = !!inv && inv.items.some(i => qty[i.id] != null && qty[i.id] !== '' && !(Number(qty[i.id]) >= 0))

  // ── server preview: the same arithmetic that will post ──
  useEffect(() => {
    if (!active || !inv || !requested.length || anyOver || anyBadNumber) { setPreview(null); setPreviewErr(''); return }
    const mine = ++seq.current
    const t = setTimeout(async () => {
      try {
        const r = await salesReturnsAPI.preview({ sale_id: inv.id, items: requested })
        if (mine === seq.current) { setPreview(r.data?.data as Preview); setPreviewErr('') }
      } catch (e) { if (mine === seq.current) { setPreview(null); setPreviewErr(errMsg(e, 'Could not calculate')) } }
    }, 300)
    return () => clearTimeout(t)
  }, [active, inv, requested, anyOver, anyBadNumber])

  const netCredit = preview?.totals.net_credit ?? 0
  const isRefund = settlement !== 'adjust'
  const refundValue = refundAmt === '' ? netCredit : Number(refundAmt)
  const refundBad = isRefund && !walkinInvoice && !!preview && (!(refundValue > 0) || refundValue > netCredit + 0.004 || refundValue > preview.refundable + 0.004)
  const canPost = !!inv && requested.length > 0 && !anyOver && !anyBadNumber && !!preview && !refundBad && !fyCheck.blocked && isOnline && !saving

  async function post() {
    if (!canPost || !inv || savingRef.current) return
    savingRef.current = true; setSaving(true); setConfirmOpen(false)
    try {
      const body: Record<string, unknown> = {
        sale_id: inv.id, items: requested, date_ad: date, narration: narration || undefined, settlement, client_txn_id: txn.current,
        ...(isRefund && !walkinInvoice ? { refund_amount: refundValue } : {}),
      }
      const d = (await salesReturnsAPI.create(body)).data?.data as ReturnDetail
      setDone(d); success(`Return ${d.return_no} posted`, `Credit ${fmt(d.net_credit)} against ${inv.invoice_no}`)
      onPosted?.(d); clearInvoice(); setDate(today())
    } catch (e) { toastError('Return not posted', errMsg(e, '')) } finally { savingRef.current = false; setSaving(false) }
  }

  if (!active) return null
  return (
    <div className="space-y-4">
      {!isOnline && <Alert type="warning" message={<span className="flex items-center gap-2"><WifiOff size={14} /> You are offline. A return is validated against the invoice on the server, so it can only be posted while you are online.</span>} />}
      {done && <Alert type="success" onClose={() => setDone(null)} message={<span className="flex items-center gap-3">Return <b>{done.return_no}</b> posted against <b>{done.invoice_no}</b> — credit {fmt(done.net_credit)}. <Button variant="secondary" size="sm" onClick={() => onPrint?.(done)}>Print</Button></span>} />}

      {!inv && (
        <div className="pos-card space-y-3">
          <div className="pos-card-title"><FileText size={14} className="text-brand" />Select the original sales invoice</div>
          <div className="relative">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-4)]" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Invoice no., customer name or phone…" aria-label="Search sales invoices"
              className="w-full h-10 pl-8 pr-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm outline-none focus:border-brand" />
          </div>
          <div className="text-xs text-[var(--text-4)]">Only invoices that still have something left to return are listed.</div>
          <div className="rounded-lg border border-[var(--border)] divide-y divide-[var(--border)] max-h-96 overflow-auto">
            {searching && <div className="px-3 py-3 text-sm text-[var(--text-4)]">Searching…</div>}
            {!searching && invoices.length === 0 && <Empty message="No returnable invoices found" />}
            {invoices.map(r => (
              <button key={r.id} type="button" disabled={loadingInv} onClick={() => pick(r)} data-testid="invoice-option"
                className="w-full text-left px-3 py-2.5 hover:bg-[var(--surface-3)] flex justify-between gap-3">
                <span className="min-w-0">
                  <span className="font-semibold">{r.invoice_no}</span>
                  <span className="text-xs text-[var(--text-4)]"> · {formatDisplayDate(d10(r.date_ad), dateMode)}</span>
                  <span className="block text-xs text-[var(--text-3)] truncate">{r.party_name || 'Walk-in'}{r.party_phone ? ` · ${r.party_phone}` : ''}</span>
                </span>
                <span className="text-right text-xs whitespace-nowrap"><span className="block font-semibold text-sm">{fmt(r.net_total)}</span>{num(r.returnable_qty)} units returnable</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {inv && (
        <>
          <div className="pos-card space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="pos-card-title mb-0">Invoice {inv.invoice_no}</div>
                <div className="text-xs text-[var(--text-3)]">{inv.party?.name || 'Walk-in'} · {formatDisplayDate(d10(inv.date_ad), dateMode)} · total {fmt(inv.net_total)} · outstanding {fmt(inv.due_amount)}</div>
                {inv.previous_returns.length > 0 && <div className="text-xs text-[var(--text-4)]">Earlier returns: {inv.previous_returns.map(r => `${r.return_no} (${fmt(r.net_credit)})`).join(', ')}</div>}
              </div>
              <Button variant="ghost" size="sm" icon={<X size={13} />} onClick={clearInvoice}>Change invoice</Button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-xs text-[var(--text-4)] text-left"><th className="py-1.5">Product</th><th>Batch</th><th className="text-right">Sold</th><th className="text-right">Returned</th><th className="text-right">Can return</th><th className="text-right">Rate</th><th className="text-right w-28">Return qty</th></tr></thead>
                <tbody>
                  {inv.items.map(i => {
                    const over = overLimit(i)
                    return (
                      <tr key={i.id} className="border-t border-[var(--border)]" data-testid="invoice-line">
                        <td className="py-2">{i.product_name}{i.expired && <span className="ml-1 text-[10px] text-amber-600">expired batch</span>}</td>
                        <td className="text-xs text-[var(--text-3)]">{i.batch_no || '—'}</td>
                        <td className="text-right">{num(i.sold_qty)}</td><td className="text-right">{num(i.returned_qty)}</td>
                        <td className="text-right font-semibold">{num(i.remaining_qty)}</td>
                        <td className="text-right pr-3">{fmt(i.rate)}{i.discount_pct ? <span className="text-[10px] text-[var(--text-4)]"> −{i.discount_pct}%</span> : null}</td>
                        <td className="text-right">
                          <input inputMode="decimal" aria-label={`Return quantity of ${i.product_name}`} disabled={i.remaining_qty <= 0}
                            className={`erp-input text-right ${over ? 'border-red-500' : ''}`} value={qty[i.id] ?? ''} placeholder="0"
                            onChange={e => setQty(s => ({ ...s, [i.id]: e.target.value }))} />
                          {over && <div className="text-[10px] text-red-600" role="alert">Only {num(i.remaining_qty)} left to return</div>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="pos-card space-y-3">
              <div className="pos-card-title">Settlement</div>
              <div className="flex flex-wrap gap-2">
                {(['adjust', 'cash_refund', 'bank_refund'] as Settlement[]).filter(k => !(walkinInvoice && k === 'adjust')).map(k => (
                  <button key={k} type="button" aria-pressed={settlement === k} onClick={() => { setSettlement(k); setRefundAmt('') }} style={WRAP_PILL} className={`pos-mode-pill ${settlement === k ? 'pos-mode-pill--active' : ''}`}>{SETTLE_LABEL[k]}</button>
                ))}
              </div>
              {isRefund && !walkinInvoice && (
                <div>
                  <label className="text-xs font-semibold text-[var(--text-3)]" htmlFor="ai-refund">Refund amount</label>
                  <input id="ai-refund" inputMode="decimal" className="erp-input text-right" placeholder={netCredit ? String(netCredit) : '0.00'} value={refundAmt} onChange={e => setRefundAmt(e.target.value)} />
                  {refundBad && <div className="text-xs text-red-600 mt-1">Refund must be more than 0, at most the credit value, and no more than the customer is owed ({preview ? fmt(preview.refundable) : '—'}).</div>}
                </div>
              )}
              <div>
                <label className="text-xs font-semibold text-[var(--text-3)]" htmlFor="ai-date">Return date</label>
                <DateSystemInput id="ai-date" className="erp-input" valueAD={date} onChangeAD={setDate} min={d10(inv.date_ad)} />
                <FiscalYearHint check={fyCheck} />
              </div>
              <div>
                <label className="text-xs font-semibold text-[var(--text-3)]" htmlFor="ai-narr">Narration (optional)</label>
                <input id="ai-narr" className="erp-input" value={narration} maxLength={500} onChange={e => setNarration(e.target.value)} />
              </div>
            </div>
            <div className="pos-card space-y-2">
              <div className="pos-card-title">Credit</div>
              {previewErr && <div className="text-xs text-red-600" role="alert">{previewErr}</div>}
              <div className="text-sm space-y-1">
                <div className="flex justify-between"><span>Goods</span><span>{preview ? fmt(preview.totals.goods) : '—'}</span></div>
                <div className="flex justify-between"><span>Discount reversed</span><span>{preview ? fmt(preview.totals.discount) : '—'}</span></div>
                <div className="flex justify-between"><span>VAT</span><span>{preview ? fmt(preview.totals.tax) : '—'}</span></div>
                <div className="flex justify-between"><span>Round off</span><span>{preview ? fmt(preview.totals.round_off) : '—'}</span></div>
                <div className="flex justify-between text-base font-bold border-t border-[var(--border)] pt-1"><span>Net credit</span><span data-testid="invoice-net-credit">{preview ? fmt(preview.totals.net_credit) : '—'}</span></div>
                {preview && settlement === 'adjust' && inv.party_id && <div className="text-xs text-[var(--text-3)]">{fmt(Math.min(preview.applied_if_adjusted, netCredit))} reduces this invoice's outstanding; any balance stays as customer credit.</div>}
              </div>
              <div className="pt-2"><Button variant="primary" icon={<Send size={14} />} disabled={!canPost} onClick={() => setConfirmOpen(true)}>Post Return</Button></div>
              {!canPost && inv && <div className="text-xs text-[var(--text-4)]">{requested.length === 0 ? 'Enter the quantity returned on at least one line. ' : ''}{anyOver ? 'Fix the quantities marked in red. ' : ''}</div>}
            </div>
          </div>
        </>
      )}

      <Modal open={confirmOpen} onClose={() => setConfirmOpen(false)} title="Post this return?" size="sm"
        footer={<><Button variant="secondary" onClick={() => setConfirmOpen(false)}>Back</Button><Button variant="primary" onClick={post} disabled={saving}>Post Return</Button></>}>
        <div className="text-sm space-y-2">
          <div>Return against invoice <b>{inv?.invoice_no}</b>: credit <b>{fmt(netCredit)}</b>. The goods go back to the batches they were sold from.</div>
          <div className="text-xs text-[var(--text-3)]">Settlement: <b>{SETTLE_LABEL[settlement]}</b>{isRefund ? ` — ${fmt(walkinInvoice ? netCredit : refundValue)} paid out` : ''}. A posted return cannot be edited; it can be cancelled later.</div>
        </div>
      </Modal>
    </div>
  )
}

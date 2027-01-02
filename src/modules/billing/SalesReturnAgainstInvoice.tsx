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
import { Search, WifiOff, FileText, User, Hash, CalendarDays, Wallet, ShoppingCart, CreditCard, RotateCcw, Receipt } from 'lucide-react'
import { salesReturnsAPI } from '@/services/api'
import useUIStore from '@/store/uiStore'
import { useOffline } from '@/offline/OfflineProvider'
import DateSystemInput from '@/components/shared/DateSystemInput'
import FiscalYearHint, { useFiscalYearCheck } from '@/components/forms/FiscalYearHint'
import { Button, Modal, Alert, Empty, Kbd } from '@/components/ui'
import { FieldLabel, SummaryRow } from '@/components/shared/PosParts'
import { useViewportWidth, isPhoneW, isDesktopW } from '@/hooks/useViewportWidth'
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts'
import { fmt, calcRowAmount } from '@/utils'
import { formatDisplayDate } from '@/utils/dateSystem'
import { type Settlement, type ReturnDetail, WRAP_PILL, SETTLE_LABEL, num, d10, errMsg, uuid, effectiveVatPct } from './salesReturnShared'

const today = () => new Date().toISOString().slice(0, 10)

interface InvoiceRow { id: string; invoice_no: string; date_ad: string; party_name?: string; party_phone?: string; net_total: number; returnable_qty: number; returnable_value: number }
interface InvItem { id: string; product_id: string; product_name: string; batch_no?: string; expiry?: string; sold_qty: number; returned_qty: number; remaining_qty: number; rate: number; discount_pct: number; expired: boolean
  bonus?: number; cc_pct?: number; cc_amount?: number; returned_bonus?: number; remaining_bonus?: number }
interface InvoiceFull {
  id: string; invoice_no: string; date_ad: string; party_id?: string | null; party?: { name?: string } | null; net_total: number; due_amount: number
  returnable_value: number; previous_returns: { id: string; return_no: string; net_credit: number }[]; items: InvItem[]
}
interface Preview { lines?: { sale_item_id: string; net: number; cc?: number; tax?: number }[]; totals: { goods: number; discount: number; cc?: number; tax: number; round_off: number; net_credit: number }; refundable: number; invoice_due: number; applied_if_adjusted: number }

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
  const [bonus, setBonus] = useState<Record<string, string>>({})     // blank = original pro-rata C.C; a number = that bonus comes back
  const [ccPct, setCcPct] = useState<Record<string, string>>({})     // override of the invoice line's C.C %
  const [date, setDate] = useState(today())
  const [narration, setNarration] = useState('')
  const [settlement, setSettlement] = useState<Settlement>('adjust')
  const [refundAmt, setRefundAmt] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewErr, setPreviewErr] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState<ReturnDetail | null>(null)
  const vw = useViewportWidth()
  const wide = isDesktopW(vw)
  const phone = isPhoneW(vw)   // phone ≤767 → compact rows; tablet + desktop keep the table, exactly like the Sales page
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
      setInv(full); setQty({}); setBonus({}); setCcPct({}); setPreview(null); setPreviewErr(''); setRefundAmt(''); setNarration('')
      setSettlement(full.party_id ? 'adjust' : 'cash_refund')
      setDate(d => (d < d10(full.date_ad) ? d10(full.date_ad) : d)); txn.current = uuid()
    } catch (e) { toastError('Could not open the invoice', errMsg(e, '')) } finally { setLoadingInv(false) }
  }

  function clearInvoice() { setInv(null); setQty({}); setBonus({}); setCcPct({}); setPreview(null); setQ(''); setRefundAmt(''); txn.current = uuid() }

  const walkinInvoice = !!inv && !inv.party_id
  const bonusLeft = (i: InvItem) => Number(i.remaining_bonus ?? 0)
  const hasBonus = (i: InvItem) => bonus[i.id] != null && bonus[i.id] !== ''
  const ccVal = (i: InvItem) => ccPct[i.id] ?? (i.cc_pct ? String(i.cc_pct) : '')       // defaults to the C.C % the invoice line was sold with
  const bonusBad = (i: InvItem) => hasBonus(i) && (!(Number(bonus[i.id]) >= 0) || Number(bonus[i.id]) > bonusLeft(i) + 1e-9)
  const ccBad = (i: InvItem) => hasBonus(i) && ccVal(i) !== '' && !(Number(ccVal(i)) >= 0 && Number(ccVal(i)) <= 100)
  // bonus / cc_pct are sent ONLY when a bonus was typed — otherwise the request is the plain { sale_item_id, qty } it always was
  const requested = useMemo(() => (inv?.items ?? []).map(i => ({
    sale_item_id: i.id, qty: Number(qty[i.id]) || 0,
    ...(bonus[i.id] != null && bonus[i.id] !== '' ? { bonus: Number(bonus[i.id]) || 0, cc_pct: Number(ccPct[i.id] ?? i.cc_pct) || 0 } : {}),
  })).filter(r => r.qty > 0), [inv, qty, bonus, ccPct])
  const overLimit = (i: InvItem) => (Number(qty[i.id]) || 0) > i.remaining_qty + 1e-9
  const anyOver = !!inv && inv.items.some(overLimit)
  const anyBadNumber = !!inv && inv.items.some(i => (qty[i.id] != null && qty[i.id] !== '' && !(Number(qty[i.id]) >= 0)) || bonusBad(i) || ccBad(i))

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


  useKeyboardShortcuts([
    { combo: 'f9', description: 'Review & post', handler: () => { if (canPost) setConfirmOpen(true) } },
    { combo: 'f12', description: 'Review & post', handler: () => { if (canPost) setConfirmOpen(true) } },
  ], { enabled: active && !!inv })

  const t = preview?.totals
  const lineCc = (i: InvItem) => {
    if (!(Number(qty[i.id]) > 0)) return 0
    const srv = preview?.lines?.find(l => l.sale_item_id === i.id)?.cc
    if (srv != null) return srv
    return hasBonus(i) ? calcRowAmount({ qty: 0, rate: i.rate, bonus: Number(bonus[i.id]) || 0, discount_pct: 0, cc_pct: Number(ccVal(i)) || 0 }).cc_amount : 0
  }
  const lineCredit = (id: string) => preview?.lines?.find(l => l.sale_item_id === id)?.net
  const lineVat = (id: string) => { const l = preview?.lines?.find(x => x.sale_item_id === id); return l ? effectiveVatPct(l.tax, l.net) : '' }
  const itemCount = requested.length
  const hint = `${inv?.items.some(bonusBad) ? 'Bonus is more than what is left to return. ' : ''}${requested.length === 0 ? 'Enter the quantity returned on at least one line. ' : ''}${anyOver ? 'Fix the quantities marked in red. ' : ''}`

  if (!active) return null
  return (
    <div className="space-y-4 pos-txn-screen">
      {!isOnline && <Alert type="warning" message={<span className="flex items-center gap-2"><WifiOff size={14} /> You are offline. A return is validated against the invoice on the server, so it can only be posted while you are online.</span>} />}
      {done && <Alert type="success" onClose={() => setDone(null)} message={<span className="flex items-center gap-3">Return <b>{done.return_no}</b> posted against <b>{done.invoice_no}</b> — credit {fmt(done.net_credit)}. <Button variant="secondary" size="sm" onClick={() => onPrint?.(done)}>Print</Button></span>} />}

      {!inv && (
        <div className="pos-card">
          <div className="pos-card-title mb-4"><FileText size={14} className="text-brand" />Select the original sales invoice</div>
          <div className="relative pos-cf-select-wrap">
            <Search size={16} className="pos-cf-lead-icon" aria-hidden="true" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Invoice no., customer name or phone…" aria-label="Search sales invoices" className="erp-input pos-cf-select" />
          </div>
          <div className="text-xs text-[var(--text-4)] mt-2 mb-3">Only invoices that still have something left to return are listed.</div>
          <div className="rounded-lg border border-[var(--border)] divide-y divide-[var(--border)] max-h-96 overflow-auto">
            {searching && <div className="px-3 py-3 text-sm text-[var(--text-4)]">Searching…</div>}
            {!searching && invoices.length === 0 && <Empty message="No returnable invoices found" />}
            {invoices.map(r => (
              <button key={r.id} type="button" disabled={loadingInv} onClick={() => pick(r)} data-testid="invoice-option"
                className="w-full text-left px-3 py-3 hover:bg-[var(--surface-3)] flex justify-between gap-3" style={{ minHeight: 48 }}>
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
          {/* ROW 1 — invoice information + total credit (same grid as Sales) */}
          <div className="pos-grid-main">
            <div className="pos-card">
              <div className="pos-card-title"><Receipt size={14} className="text-brand" />Invoice Information</div>
              <div className="pos-accordion-body pos-accordion-body--open">
                <div className="pos-customer-grid">
                  <div className="pos-span2">
                    <FieldLabel icon={<Hash size={11} />}>Original Invoice</FieldLabel>
                    <div className="flex gap-2 items-stretch pos-cf-party-row">
                      <div className="erp-input pos-readonly pos-cf-readonly flex-1"><span className="pos-cf-readonly-text font-semibold">{inv.invoice_no}</span></div>
                      <button type="button" onClick={clearInvoice} className="pos-add-party-btn" title="Choose a different invoice" aria-label="Change invoice"><RotateCcw size={16} /></button>
                    </div>
                  </div>
                  <div className="pos-span2 pos-cf-quad">
                    <div className="pos-cf-field pos-cf-address">
                      <FieldLabel icon={<User size={11} />}>Customer</FieldLabel>
                      <div className="erp-input pos-readonly pos-cf-readonly"><span className="pos-cf-readonly-text">{inv.party?.name || 'Walk-in'}</span></div>
                    </div>
                    <div className="pos-cf-field pos-cf-pan">
                      <FieldLabel icon={<CalendarDays size={11} />}>Invoice Date</FieldLabel>
                      <div className="erp-input pos-readonly pos-cf-readonly"><span className="pos-cf-readonly-text">{formatDisplayDate(d10(inv.date_ad), dateMode)}</span></div>
                    </div>
                    <div className="pos-cf-field pos-cf-phone">
                      <FieldLabel icon={<Wallet size={11} />}>Outstanding</FieldLabel>
                      <div className="erp-input pos-readonly pos-cf-readonly"><span className="pos-cf-readonly-text">{fmt(inv.due_amount)}</span></div>
                    </div>
                    <div className="pos-cf-field pos-cf-date">
                      <FieldLabel icon={<CalendarDays size={11} />}>Return Date</FieldLabel>
                      <div className="pos-cf-date-wrap">
                        <DateSystemInput id="ai-date" className="erp-input pos-cf-date-input" valueAD={date} onChangeAD={setDate} min={d10(inv.date_ad)} />
                        <CalendarDays size={14} className="pos-cf-trailing-icon pos-cf-date-icon" aria-hidden="true" />
                      </div>
                      <FiscalYearHint check={fyCheck} />
                    </div>
                  </div>
                </div>
                <div className="text-xs text-[var(--text-3)] mt-3">Invoice total {fmt(inv.net_total)}{inv.previous_returns.length > 0 ? ` · Earlier returns: ${inv.previous_returns.map(r => `${r.return_no} (${fmt(r.net_credit)})`).join(', ')}` : ''}</div>
              </div>
            </div>

            <div className="pos-total-card pos-total-card-desktop">
              <div className="text-[11px] font-bold uppercase tracking-widest text-brand/80 mb-2">Total Credit</div>
              <div className="pos-total-amount" data-testid="invoice-net-credit">{fmt(netCredit)}</div>
              {previewErr && <div className="text-xs text-red-600 mt-2" role="alert">{previewErr}</div>}
              <div className="w-full mt-4 space-y-0.5">
                <SummaryRow label="Goods" value={fmt(t?.goods ?? 0)} />
                <SummaryRow label="Discount reversed" value={`-${fmt(t?.discount ?? 0)}`} muted={!t?.discount} />
                <SummaryRow label="C.C Charge" value={fmt(t?.cc ?? 0)} muted={!t?.cc} />
                <SummaryRow label="VAT incl." value={fmt(t?.tax ?? 0)} muted={!t?.tax} />
                <SummaryRow label="Round Off" value={`${(t?.round_off ?? 0) >= 0 ? '+' : '-'}${fmt(Math.abs(t?.round_off ?? 0))}`} muted={!t?.round_off} />
                <SummaryRow label="Net Credit" value={fmt(netCredit)} highlight large />
              </div>
            </div>
          </div>

          {/* RETURN ITEMS */}
          <div className="pos-card pos-items-card">
            <div className="flex items-center justify-between mb-4 pos-invoice-header">
              <div className="pos-card-title"><ShoppingCart size={14} className="text-brand" />Return Items</div>
              <div className="pos-kbd-hints flex items-center gap-3 text-xs text-[var(--text-4)]" title="F12 Review & post">
                <span className="flex items-center gap-1"><Kbd>Tab</Kbd> Next field</span>
                <span className="flex items-center gap-1"><Kbd>F12</Kbd> Post</span>
              </div>
            </div>

            {!phone ? (
              <>
                <div className="pos-table-wrap pos-desktop-only">
                  <table className="pos-table">
                    <thead><tr>
                      <th style={{ minWidth: 170, textAlign: 'left' }}>Product / Particular</th><th style={{ minWidth: 90, textAlign: 'left' }}>Batch</th>
                      {wide && <><th style={{ width: 64, textAlign: 'right' }}>Sold</th><th style={{ width: 76, textAlign: 'right' }}>Returned</th></>}
                      <th style={{ width: 84, textAlign: 'right' }}>Can Return</th>
                      <th style={{ width: 80, textAlign: 'right' }}>Rate</th><th style={{ width: 60, textAlign: 'right' }}>Disc%</th>
                      <th style={{ width: 64, textAlign: 'right' }} title="VAT follows the original invoice, so it is shown here and not editable.">VAT %</th>
                      <th style={{ width: 84 }}>Return Qty</th>
                      <th style={{ width: 76 }} title="Bonus coming back. Empty = C.C is credited pro-rata with the quantity; 0 = no C.C credit.">Bonus</th>
                      <th style={{ width: 64 }}>C.C %</th>{wide && <th style={{ width: 84, textAlign: 'right' }}>C.C Amount</th>}
                      <th style={{ width: 88, textAlign: 'right' }}>Credit</th>
                    </tr></thead>
                    <tbody>
                      {inv.items.map(i => {
                        const over = overLimit(i); const net = lineCredit(i.id)
                        return (
                          <tr key={i.id} data-testid="invoice-line" style={{ verticalAlign: 'top' }}>
                            <td>
                              <div className="font-medium text-sm">{i.product_name}{i.expired && <span className="ml-1 text-[10px] text-amber-600">expired batch</span>}</div>
                              {!wide && <div className="text-[11px] text-[var(--text-4)]">sold {num(i.sold_qty)} · returned {num(i.returned_qty)}</div>}
                            </td>
                            <td className="pos-cell-display">{i.batch_no || '—'}</td>
                            {wide && <><td className="pos-cell-display pos-cell-display--right">{num(i.sold_qty)}</td>
                            <td className="pos-cell-display pos-cell-display--right">{num(i.returned_qty)}</td></>}
                            <td className="pos-cell-display pos-cell-display--right pos-cell-display--bold">{num(i.remaining_qty)}</td>
                            <td className="pos-cell-display pos-cell-display--right">{fmt(i.rate)}</td>
                            <td className="pos-cell-display pos-cell-display--right">{i.discount_pct ? i.discount_pct : <span className="text-[var(--text-4)]">—</span>}</td>
                            <td className="pos-cell-display pos-cell-display--right" title="VAT follows the original invoice (not editable)">{lineVat(i.id) || <span className="text-[var(--text-4)]">—</span>}</td>
                            <td>
                              <input inputMode="decimal" aria-label={`Return quantity of ${i.product_name}`} disabled={i.remaining_qty <= 0}
                                className={`pos-cell-input pos-cell-num ${over ? 'border-red-500' : ''}`} value={qty[i.id] ?? ''} placeholder="0"
                                onChange={e => setQty(st => ({ ...st, [i.id]: e.target.value }))} />
                              {over && <div className="text-[10px] text-red-600" role="alert">Only {num(i.remaining_qty)} left to return</div>}
                            </td>
                            <td>
                              {bonusLeft(i) > 0 ? (
                                <>
                                  <input inputMode="decimal" aria-label={`Bonus returned of ${i.product_name}`} placeholder="—" className={`pos-cell-input pos-cell-num ${bonusBad(i) ? 'border-red-500' : ''}`}
                                    value={bonus[i.id] ?? ''} onChange={e => setBonus(st => ({ ...st, [i.id]: e.target.value }))} />
                                  <div className="text-[10px] text-[var(--text-4)] text-right">of {num(bonusLeft(i))}</div>
                                  {bonusBad(i) && <div className="text-[10px] text-red-600" role="alert">Only {num(bonusLeft(i))} bonus left</div>}
                                </>
                              ) : <div className="pos-cell-display pos-cell-display--right text-[var(--text-4)]">—</div>}
                            </td>
                            <td>
                              <input inputMode="decimal" aria-label={`C.C % of ${i.product_name}`} disabled={!hasBonus(i)} placeholder="0" className={`pos-cell-input pos-cell-num ${ccBad(i) ? 'border-red-500' : ''}`}
                                value={ccVal(i)} onChange={e => setCcPct(st => ({ ...st, [i.id]: e.target.value }))} />
                            </td>
                            {wide && <td className="pos-cell-display pos-cell-display--right">{lineCc(i) > 0 ? fmt(lineCc(i)) : <span className="text-[var(--text-4)]">—</span>}</td>}
                            <td className="pos-cell-display pos-cell-display--right pos-cell-display--bold">
                              {net != null ? fmt(net) : <span className="text-[var(--text-4)]">—</span>}
                              {!wide && lineCc(i) > 0 && <div className="text-[10px] font-normal text-[var(--text-4)]">incl. C.C {fmt(lineCc(i))}</div>}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="hidden md:flex items-center justify-end mt-3 pos-desktop-only">
                  <div className="pos-subtotal"><span className="pos-subtotal-label">Total Credit</span><span className="pos-subtotal-value">{preview ? fmt(netCredit) : '—'}</span></div>
                </div>
              </>
            ) : (
              <div className="pos-mobile-items pmic-table">
                <div className="pmic-thead" aria-hidden="true">
                  <div className="pmic-th pmic-th-product">Product</div><div className="pmic-th">Qty</div><div className="pmic-th">Disc%</div>
                  <div className="pmic-th">Rate</div><div className="pmic-th">Credit</div><div className="pmic-th pmic-th-action" />
                </div>
                {inv.items.map(i => {
                  const over = overLimit(i); const net = lineCredit(i.id)
                  return (
                    <div key={i.id} data-testid="invoice-line" className="pmic-row2">
                      <div className="pmic-row2-product">
                        <div style={{ fontWeight: 700, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.product_name}</div>
                        <div className="text-[10.5px] text-[var(--text-4)]">{i.batch_no || '—'} · sold {num(i.sold_qty)} · returned {num(i.returned_qty)} · can return <b className="text-[var(--text-3)]">{num(i.remaining_qty)}</b>{i.expired && <span className="ml-1 text-amber-600">expired batch</span>}</div>
                        {over && <div className="text-[10.5px] text-red-600" role="alert">Only {num(i.remaining_qty)} left to return</div>}
                        {bonusLeft(i) > 0 && (
                          <div className="flex gap-2 mt-1">
                            <div className="pmic-row2-cc-wrap"><span className="pmic-row2-cc-label">Bonus</span>
                              <input type="number" inputMode="decimal" min={0} step="any" aria-label={`Bonus returned of ${i.product_name}`} placeholder={`of ${num(bonusLeft(i))}`} className={`pmic-row2-cc-input ${bonusBad(i) ? 'border-red-500' : ''}`}
                                value={bonus[i.id] ?? ''} onChange={e => setBonus(st => ({ ...st, [i.id]: e.target.value }))} /></div>
                            <div className="pmic-row2-cc-wrap"><span className="pmic-row2-cc-label">CC%</span>
                              <input type="number" inputMode="decimal" min={0} step="0.01" aria-label={`C.C % of ${i.product_name}`} disabled={!hasBonus(i)} placeholder="0" className={`pmic-row2-cc-input ${ccBad(i) ? 'border-red-500' : ''}`}
                                value={ccVal(i)} onChange={e => setCcPct(st => ({ ...st, [i.id]: e.target.value }))} /></div>
                          </div>
                        )}
                        {bonusBad(i) && <div className="text-[10.5px] text-red-600" role="alert">Only {num(bonusLeft(i))} bonus left to return</div>}
                      </div>
                      <input inputMode="decimal" aria-label={`Return quantity of ${i.product_name}`} disabled={i.remaining_qty <= 0} className={`pmic-row2-input ${over ? 'border-red-500' : ''}`} value={qty[i.id] ?? ''} placeholder="0"
                        onChange={e => setQty(st => ({ ...st, [i.id]: e.target.value }))} />
                      <div className="pmic-row2-amount" style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-3)' }}>{i.discount_pct ? i.discount_pct : '—'}</div>
                      <div className="pmic-row2-amount" style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-3)' }}>{fmt(i.rate)}</div>
                      <div className="pmic-row2-amount">{net != null ? fmt(net) : '—'}</div>
                      <span />
                    </div>
                  )
                })}
              </div>
            )}
            {inv.items.some(i => Number(i.bonus) > 0) && (
              <div className="mt-3 text-xs text-[var(--text-3)]">Bonus: leave empty to credit the C.C pro-rata with the quantity; enter the bonus quantity coming back to credit C.C on exactly that bonus (0 = no C.C credit). Bonus never goes back into stock.</div>
            )}
            {previewErr && phone && <div className="mt-3 text-xs text-red-600" role="alert">{previewErr}</div>}
          </div>

          {/* mobile credit summary */}
          <div className="pos-card pos-mobile-only">
            <div className="pos-card-title mb-3"><span aria-hidden="true" style={{ fontSize: 14 }}>🧾</span> Credit Summary</div>
            <SummaryRow label="Goods" value={fmt(t?.goods ?? 0)} />
            <SummaryRow label="Discount reversed" value={`-${fmt(t?.discount ?? 0)}`} muted={!t?.discount} />
            <SummaryRow label="C.C Charge" value={fmt(t?.cc ?? 0)} muted={!t?.cc} />
                <SummaryRow label="VAT incl." value={fmt(t?.tax ?? 0)} muted={!t?.tax} />
            <SummaryRow label="Round Off" value={`${(t?.round_off ?? 0) >= 0 ? '+' : '-'}${fmt(Math.abs(t?.round_off ?? 0))}`} muted={!t?.round_off} />
            <SummaryRow label="Net Credit" value={fmt(netCredit)} highlight large />
          </div>

          {/* SETTLEMENT SUMMARY */}
          <div className="pos-card">
            <div className="pos-card-title mb-4"><CreditCard size={14} className="text-brand" />Settlement Summary</div>
            <div className="pos-billing-grid">
              <div className="pos-summary-block">
                <div className="pos-summary-block-icon" style={{ background: '#fef3c7' }}>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M2 8h12M8 2v12" stroke="#d97706" strokeWidth="1.5" strokeLinecap="round" /></svg>
                </div>
                <div className="space-y-2 w-full">
                  <FieldLabel icon={<CreditCard size={11} />}>Settlement</FieldLabel>
                  <div className="flex flex-wrap gap-2">
                    {(['adjust', 'cash_refund', 'bank_refund'] as Settlement[]).filter(k => !(walkinInvoice && k === 'adjust')).map(k => (
                      <button key={k} type="button" aria-pressed={settlement === k} onClick={() => { setSettlement(k); setRefundAmt('') }} style={WRAP_PILL} className={`pos-mode-pill ${settlement === k ? 'pos-mode-pill--active' : ''}`}>{SETTLE_LABEL[k]}</button>
                    ))}
                  </div>
                  {preview && settlement === 'adjust' && inv.party_id && <div className="text-xs text-[var(--text-3)]">{fmt(Math.min(preview.applied_if_adjusted, netCredit))} reduces this invoice's outstanding; any balance stays as customer credit.</div>}
                </div>
              </div>
              <div className="pos-summary-block">
                <div className="pos-summary-block-icon" style={{ background: '#f0fdf4' }}>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6" stroke="#16a34a" strokeWidth="1.5" /><path d="M8 5v1.5M8 9.5V11" stroke="#16a34a" strokeWidth="1.2" strokeLinecap="round" /></svg>
                </div>
                <div className="space-y-2 w-full">
                  {isRefund && !walkinInvoice ? (
                    <>
                      <label className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] block" htmlFor="ai-refund">Refund amount</label>
                      <input id="ai-refund" inputMode="decimal" className={`erp-input pmic-billing-input text-right ${refundBad ? 'border-red-500' : ''}`} placeholder={netCredit ? String(netCredit) : '0.00'} value={refundAmt} onChange={e => setRefundAmt(e.target.value)} />
                      {refundBad && <div className="text-xs text-red-600">Refund must be more than 0, at most the credit value, and no more than the customer is owed ({preview ? fmt(preview.refundable) : '—'}).</div>}
                    </>
                  ) : (
                    <div className="text-xs text-[var(--text-3)]">{walkinInvoice ? 'A walk-in has no account — the full credit is paid out as a refund.' : 'Adjusted against the customer’s account. No money moves.'}</div>
                  )}
                </div>
              </div>
            </div>
            <label className="text-xs text-[var(--text-3)] flex flex-col gap-1 mt-3" htmlFor="ai-narr">Narration (optional)
              <input id="ai-narr" className="erp-input" value={narration} maxLength={500} onChange={e => setNarration(e.target.value)} />
            </label>
            {!canPost && hint && <div className="mt-3 text-xs text-[var(--text-4)]">{hint}</div>}
          </div>

          {/* ACTIONS — desktop / tablet */}
          {!phone && (
            <div className="pos-desktop-actions flex items-center justify-between pt-1 pb-2">
              <button type="button" onClick={clearInvoice} className="pos-action-btn pos-action-btn--clear" title="Choose a different invoice"><RotateCcw size={14} /> Change Invoice</button>
              <button type="button" onClick={() => setConfirmOpen(true)} disabled={!canPost} className="pos-action-btn pos-action-btn--post" title="Review & post (F12)">
                {saving ? <span className="pos-spinner" /> : <FileText size={14} />}Post Return
              </button>
            </div>
          )}

          {/* ACTIONS — phone sticky bar */}
          {phone && (
            <div className="pos-mobile-actionbar">
              <div className="pma-row">
                <button type="button" className="pma-draft" onClick={clearInvoice} title="Change invoice" aria-label="Change invoice"><RotateCcw size={20} /></button>
                <button type="button" className="pma-post" onClick={() => setConfirmOpen(true)} disabled={!canPost}>
                  <span className="pma-stack">
                    <span className="pma-stack-label"><FileText size={14} /> Review &amp; Post →</span>
                    <span className="pma-stack-sub">{itemCount} item{itemCount === 1 ? '' : 's'} • {fmt(netCredit)}</span>
                  </span>
                </button>
              </div>
              {!isOnline && <div className="pma-offline-pill"><span className="pma-offline-dot" aria-hidden="true" />Offline – returns can only be posted online</div>}
            </div>
          )}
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

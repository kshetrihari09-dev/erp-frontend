/**
 * SalesReturnDirect.tsx — Sales Return WITHOUT an original sales invoice ("Direct Return").
 *
 * For goods a customer (or a walk-in) brings back that cannot be matched to an invoice in the system. The user chooses the
 * customer (or walk-in), searches/scans the products from the product master, picks the batch the goods belong to (or types
 * a new batch + expiry), and enters quantity, return rate and discount. VAT comes from the product; every total shown here is
 * the SERVER's preview (POST /returns/sales/direct/preview) — this screen never decides money.
 *
 * Nothing touches stock or accounts until "Post Return". "Save Draft" stores the entry only (no stock, no voucher, no number)
 * and it can be reopened from All Returns → Drafts, edited, posted or deleted.
 *
 * This screen never sends an invoice id: a direct return is recorded as return_type = 'direct' on the server.
 */
import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { Trash2, WifiOff, Info, User, MapPin, Hash, Phone as PhoneIcon, CalendarDays, ShoppingCart, CreditCard, RotateCcw, FileText, Save, ChevronDown, Home } from 'lucide-react'
import { salesReturnsAPI } from '@/services/api'
import useUIStore from '@/store/uiStore'
import { useOffline } from '@/offline/OfflineProvider'
import UnifiedProductInput, { type UnifiedProductInputHandle } from '@/components/forms/UnifiedProductInput'
import DateSystemInput from '@/components/shared/DateSystemInput'
import FiscalYearHint, { useFiscalYearCheck } from '@/components/forms/FiscalYearHint'
import MobileProductSheet from '@/components/forms/MobileProductSheet'
import { FieldLabel, SummaryRow } from '@/components/shared/PosParts'
import { useViewportWidth, isPhoneW, isDesktopW } from '@/hooks/useViewportWidth'
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts'
import { Button, Modal, Alert, Kbd } from '@/components/ui'
import { fmt, calcRowAmount, productCcPct } from '@/utils'
import { CustomerPicker, type CustomerOpt } from './SalesReturnCustomerPicker'
import { type Settlement, type ReturnDetail, WRAP_PILL, SETTLE_LABEL, NO_INVOICE_TEXT, num, d10, errMsg, errCode, uuid } from './salesReturnShared'

const today = () => new Date().toISOString().slice(0, 10)
const NEW_BATCH = '__new__'
const REASONS = ['Damaged', 'Expired', 'Wrong item supplied', 'Quality complaint', 'Customer changed mind', 'Other']

interface BatchOpt { id: string; batch_no: string | null; expiry_date: string | null; qty_remaining: number; unit_cost: number; expired: boolean }
interface DLine {
  key: number; product_id: string; name: string; unit?: string; taxRate: number
  qty: string; bonus: string; rate: string; discount: string; ccPct: string
  batchChoice: string; newBatchNo: string; newExpiry: string
  batches: BatchOpt[] | null
}
interface Preview { totals: { goods: number; discount: number; cc?: number; tax: number; round_off: number; net_credit: number }; lines: { net: number; tax: number; cc?: number }[] }

export interface SalesReturnDirectProps {
  active: boolean
  /** Open this saved draft for editing (set by All Returns → Drafts → Edit). */
  draftId?: string | null
  onDraftHandled?: () => void
  onPosted?: (d: ReturnDetail) => void
  onPrint?: (d: ReturnDetail) => void
}

let keySeq = 0

export default function SalesReturnDirect({ active, draftId, onDraftHandled, onPosted, onPrint }: SalesReturnDirectProps) {
  const { success, error: toastError, warning } = useUIStore()
  const { isOnline } = useOffline()
  const inputRef = useRef<UnifiedProductInputHandle>(null)

  const [walkin, setWalkin] = useState(false)
  const [customer, setCustomer] = useState<CustomerOpt | null>(null)
  const [date, setDate] = useState(today())
  const [reason, setReason] = useState('')
  const [narration, setNarration] = useState('')
  const [settlement, setSettlement] = useState<Settlement>('adjust')
  const [refundAmt, setRefundAmt] = useState('')
  const [acceptExpired, setAcceptExpired] = useState(false)
  const [lines, setLines] = useState<DLine[]>([])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewErr, setPreviewErr] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedDraftId, setSavedDraftId] = useState<string | null>(null)
  const [done, setDone] = useState<ReturnDetail | null>(null)
  const [customerOpen, setCustomerOpen] = useState(true)
  const [sheetKey, setSheetKey] = useState<number | null>(null)
  const vw = useViewportWidth()
  const wide = isDesktopW(vw)
  const phone = isPhoneW(vw)   // phone ≤767 → compact rows; tablet + desktop keep the table, exactly like the Sales page
  const txn = useRef(uuid())
  const savingRef = useRef(false)
  const seq = useRef(0)
  const fyCheck = useFiscalYearCheck(date)

  const partyId = !walkin && customer ? customer.id : ''
  const isRefund = settlement !== 'adjust'

  // a walk-in has no account to credit
  useEffect(() => { if (walkin) setSettlement(s => (s === 'adjust' ? 'cash_refund' : s)) }, [walkin])

  const patchLine = useCallback((key: number, p: Partial<DLine>) => setLines(ls => ls.map(l => (l.key === key ? { ...l, ...p } : l))), [])

  const loadBatches = useCallback(async (key: number, productId: string, preferred?: { batchId?: string | null; batchNo?: string | null; expiry?: string | null }) => {
    try {
      const r = await salesReturnsAPI.productBatches(productId)
      const bs = ((r.data?.data?.batches ?? []) as BatchOpt[]).map(b => ({ ...b, expiry_date: d10(b.expiry_date) || null }))
      setLines(ls => ls.map(l => {
        if (l.key !== key) return l
        let choice = l.batchChoice
        if (preferred?.batchId && bs.some(b => b.id === preferred.batchId)) choice = preferred.batchId
        else if (preferred?.batchNo) choice = NEW_BATCH
        else if (!choice) choice = (bs.find(b => !b.expired) ?? bs[0])?.id ?? NEW_BATCH
        return { ...l, batches: bs, batchChoice: choice, newBatchNo: preferred?.batchNo ?? l.newBatchNo, newExpiry: preferred?.expiry ?? l.newExpiry }
      }))
    } catch { patchLine(key, { batches: [], batchChoice: NEW_BATCH }) }
  }, [patchLine])

  function addProduct(p: { id: string; name: string; unit?: string; sales_rate?: number | string; mrp?: number | string; tax_rate?: number | string; cc_pct?: number | string }) {
    const key = ++keySeq
    setLines(ls => [...ls, {
      key, product_id: String(p.id), name: p.name, unit: p.unit, taxRate: num(p.tax_rate),
      // C.C % is filled from the product's saved cc_pct (same helper the Sales page uses); it stays editable per line
      qty: '1', bonus: '', rate: String(num(p.sales_rate) || num(p.mrp) || ''), discount: '0', ccPct: productCcPct(p) ? String(productCcPct(p)) : '', batchChoice: '', newBatchNo: '', newExpiry: '', batches: null,
    }])
    void loadBatches(key, String(p.id))
  }

  // ── open a saved draft ──
  useEffect(() => {
    if (!draftId) return
    let live = true
    ;(async () => {
      try {
        const d = (await salesReturnsAPI.record(draftId)).data?.data as ReturnDetail
        if (!live || !d) return
        setSavedDraftId(d.id); setDate(d10(d.return_date) || today()); setReason(d.return_reason || ''); setNarration(d.narration || '')
        setSettlement(d.settlement); setRefundAmt(''); setAcceptExpired(false)
        if (d.party_id) { setWalkin(false); setCustomer({ id: d.party_id, name: d.party_name || 'Customer', phone: d.party_phone, address: d.party_address, pan_no: d.party_pan }) } else { setWalkin(true); setCustomer(null) }
        const ls: DLine[] = d.items.map(i => ({
          key: ++keySeq, product_id: String(i.product_id), name: i.product_name, taxRate: num(i.tax_rate),
          qty: String(num(i.qty)), bonus: num(i.bonus) ? String(num(i.bonus)) : '', rate: String(num(i.rate)), discount: String(num(i.discount_pct)), ccPct: num(i.cc_pct) ? String(num(i.cc_pct)) : '',
          batchChoice: '', newBatchNo: i.batch_id ? '' : (i.batch_no || ''), newExpiry: i.batch_id ? '' : d10(i.expiry_date || i.expiry), batches: null,
        }))
        setLines(ls); txn.current = uuid()
        ls.forEach((l, idx) => { const it = d.items[idx]; void loadBatches(l.key, l.product_id, { batchId: it.batch_id, batchNo: it.batch_id ? null : it.batch_no, expiry: d10(it.expiry_date || it.expiry) }) })
      } catch (e) { toastError('Could not open the draft', errMsg(e, '')) } finally { onDraftHandled?.() }
    })()
    return () => { live = false }
  }, [draftId]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── request body (only what the user entered; the server prices it) ──
  const bodyLines = useMemo(() => lines.map(l => ({
    product_id: l.product_id, qty: Number(l.qty), rate: Number(l.rate), discount_pct: Number(l.discount) || 0,
    ...(Number(l.bonus) > 0 ? { bonus: Number(l.bonus), cc_pct: Number(l.ccPct) || 0 } : {}),
    ...(l.batchChoice === NEW_BATCH ? { batch_no: l.newBatchNo.trim() || undefined, expiry_date: l.newExpiry || undefined } : l.batchChoice ? { batch_id: l.batchChoice } : {}),
  })), [lines])
  const bonusOk = (l: DLine) => l.bonus === '' || (Number.isFinite(Number(l.bonus)) && Number(l.bonus) >= 0)
  const ccOk = (l: DLine) => l.ccPct === '' || (Number.isFinite(Number(l.ccPct)) && Number(l.ccPct) >= 0 && Number(l.ccPct) <= 100)
  /** Row credit — the SAME calcRowAmount the Sales page uses: qty·rate·(1−disc%) + bonus·rate·cc%/100. */
  const rowCalc = (l: DLine) => calcRowAmount({ qty: Number(l.qty) || 0, rate: Number(l.rate) || 0, bonus: Number(l.bonus) || 0, discount_pct: Number(l.discount) || 0, cc_pct: Number(l.ccPct) || 0 })
  const lineProblems = useMemo(() => lines.map(l => {
    if (!(Number(l.qty) > 0)) return 'Enter a quantity'
    if (!(Number(l.rate) > 0)) return 'Enter a rate'
    const d = Number(l.discount) || 0
    if (d < 0 || d >= 100) return 'Discount must be 0–99.99%'
    if (!bonusOk(l)) return 'Bonus must be 0 or more'
    if (!ccOk(l)) return 'C.C % must be 0–100'
    if (l.batches === null) return 'Loading batches…'
    if (l.batchChoice === NEW_BATCH) { if (!l.newBatchNo.trim()) return 'Enter the batch number'; if (!/^\d{4}-\d{2}-\d{2}$/.test(l.newExpiry)) return 'Enter the expiry date' }
    else if (!l.batchChoice) return 'Choose a batch'
    return ''
  }), [lines])
  const numbersOk = lines.length > 0 && lines.every(l => Number(l.qty) > 0 && Number(l.rate) > 0 && (Number(l.discount) || 0) >= 0 && (Number(l.discount) || 0) < 100 && bonusOk(l) && ccOk(l))
  const expiredPicked = lines.some(l => l.batches?.find(b => b.id === l.batchChoice)?.expired || (l.batchChoice === NEW_BATCH && l.newExpiry && l.newExpiry <= date))

  // ── server preview (debounced, newest answer wins) ──
  useEffect(() => {
    if (!active || !numbersOk) { setPreview(null); setPreviewErr(''); return }
    const mine = ++seq.current
    const t = setTimeout(async () => {
      try {
        const r = await salesReturnsAPI.previewDirect({ lines: bodyLines, date_ad: date, settlement })
        if (mine === seq.current) { setPreview(r.data?.data as Preview); setPreviewErr('') }
      } catch (e) { if (mine === seq.current) { setPreview(null); setPreviewErr(errMsg(e, 'Could not calculate')) } }
    }, 350)
    return () => clearTimeout(t)
  }, [active, numbersOk, bodyLines, date, settlement])

  const netCredit = preview?.totals.net_credit ?? 0
  const refundValue = refundAmt === '' ? netCredit : Number(refundAmt)
  const refundBad = isRefund && !walkin && !!preview && (!(refundValue > 0) || refundValue > netCredit + 0.004)
  const reasonOk = reason.trim().length > 0
  const allLinesOk = lines.length > 0 && lineProblems.every(p => !p)
  const customerOk = walkin || !!customer
  const canPost = allLinesOk && reasonOk && customerOk && !!preview && !refundBad && !fyCheck.blocked && isOnline && !saving
  const canDraft = numbersOk && customerOk && !fyCheck.blocked && isOnline && !saving && lines.length > 0

  function fullBody(saveAs: 'draft' | 'post') {
    return {
      save_as: saveAs, party_id: partyId || undefined, date_ad: date, return_reason: reason.trim(), narration: narration || undefined,
      settlement, lines: bodyLines, accept_expired: acceptExpired || undefined,
      ...(isRefund && !walkin ? { refund_amount: refundValue } : {}), client_txn_id: txn.current,
    }
  }

  function reset() {
    setLines([]); setReason(''); setNarration(''); setRefundAmt(''); setAcceptExpired(false); setPreview(null)
    setCustomer(null); setWalkin(false); setSettlement('adjust'); setDate(today()); setSavedDraftId(null); txn.current = uuid()
    setTimeout(() => inputRef.current?.focus(), 50)
  }

  async function saveDraft() {
    if (!canDraft || savingRef.current) return
    savingRef.current = true; setSaving(true)
    try {
      const r = savedDraftId
        ? await salesReturnsAPI.updateDirectDraft(savedDraftId, fullBody('draft'))
        : await salesReturnsAPI.createDirect(fullBody('draft'))
      setSavedDraftId((r.data?.data as ReturnDetail).id)
      success('Draft saved', 'No stock or accounts are changed until you post it.')
    } catch (e) { toastError('Could not save the draft', errMsg(e, '')) } finally { savingRef.current = false; setSaving(false) }
  }

  async function post() {
    if (!canPost || savingRef.current) return
    savingRef.current = true; setSaving(true); setConfirmOpen(false)
    try {
      let d: ReturnDetail
      if (savedDraftId) {                       // save the latest edits to the draft first, then post that very draft (exactly once, server-side)
        await salesReturnsAPI.updateDirectDraft(savedDraftId, fullBody('draft'))
        d = (await salesReturnsAPI.postDirectDraft(savedDraftId, { accept_expired: acceptExpired || undefined, ...(isRefund && !walkin ? { refund_amount: refundValue } : {}) })).data?.data as ReturnDetail
      } else {
        d = (await salesReturnsAPI.createDirect(fullBody('post'))).data?.data as ReturnDetail
      }
      setDone(d); success(`Return ${d.return_no} posted`, `Credit ${fmt(d.net_credit)}`)
      onPosted?.(d); reset()
    } catch (e) {
      const code = errCode(e)
      if (code === 'EXPIRED_BATCH') warning('Expired goods', errMsg(e, '') + ' Tick "Restock expired goods" to continue.')
      else toastError('Return not posted', errMsg(e, ''))
    } finally { savingRef.current = false; setSaving(false) }
  }


  useKeyboardShortcuts([
    { combo: 'f2', description: 'Product search', handler: () => inputRef.current?.focus() },
    { combo: 'ctrl+f', description: 'Product search', handler: () => inputRef.current?.focus() },
    { combo: 'f9', description: 'Save draft', handler: () => { void saveDraft() } },
    { combo: 'f12', description: 'Review & post', handler: () => { if (canPost) setConfirmOpen(true) } },
  ], { enabled: active })

  const initials = (walkin ? 'W' : customer?.name || '?').trim().charAt(0).toUpperCase()
  const itemCount = lines.length
  const t = preview?.totals
  const missing = `${!customerOk ? 'Choose a customer or walk-in. ' : ''}${!reasonOk ? 'Enter the return reason. ' : ''}${!allLinesOk ? 'Complete every product line. ' : ''}`

  /** Batch picker (+ new-batch fields) — one definition used by the table and the phone sheet. */
  const batchControl = (l: DLine, cls: string) => (
    <>
      {l.batches === null ? <div className="text-[11px] text-[var(--text-4)]">Loading batches…</div> : (
        <select aria-label={`Batch for ${l.name}`} className={`${cls} pos-select`} style={{ width: '100%', textAlign: 'left' }} value={l.batchChoice} onChange={e => patchLine(l.key, { batchChoice: e.target.value })}>
          {l.batches.map(b => <option key={b.id} value={b.id}>{b.batch_no || '—'} · exp {b.expiry_date || '—'} · stock {b.qty_remaining}{b.expired ? ' · EXPIRED' : ''}</option>)}
          <option value={NEW_BATCH}>＋ New / other batch…</option>
        </select>
      )}
      {l.batchChoice === NEW_BATCH && (
        <div className="flex gap-1.5 mt-1.5">
          <input aria-label={`New batch number for ${l.name}`} placeholder="Batch no." className={cls} style={{ minWidth: 0, textAlign: 'left' }} value={l.newBatchNo} maxLength={100} onChange={e => patchLine(l.key, { newBatchNo: e.target.value })} />
          <input type="date" aria-label={`Expiry for ${l.name}`} className={cls} style={{ minWidth: 0, textAlign: 'left' }} value={l.newExpiry} onChange={e => patchLine(l.key, { newExpiry: e.target.value })} />
        </div>
      )}
    </>
  )
  const lineNotes = (l: DLine, idx: number) => {
    const sel = l.batches?.find(b => b.id === l.batchChoice)
    const problem = lineProblems[idx]
    return (
      <>
        {sel?.expired && <div className="text-[11px] text-amber-600">This batch has expired ({sel.expiry_date}).</div>}
        {problem && problem !== 'Loading batches…' && <div className="text-[11px] text-red-600" role="alert">{problem}</div>}
      </>
    )
  }
  const removeLine = (key: number) => setLines(ls => ls.filter(x => x.key !== key))
  const sheetLine = sheetKey != null ? lines.find(l => l.key === sheetKey) : undefined
  const sheetIdx = sheetLine ? lines.indexOf(sheetLine) : -1

  if (!active) return null
  return (
    <div className="space-y-4 pos-txn-screen">
      {!isOnline && <Alert type="warning" message={<span className="flex items-center gap-2"><WifiOff size={14} /> You are offline. A return is validated and posted on the server, so it can only be saved while you are online.</span>} />}
      <Alert type="info" message={<span className="flex items-start gap-2"><Info size={14} className="mt-0.5 flex-shrink-0" /><span><b>Direct return — no original invoice.</b> Use this only when the goods cannot be matched to an invoice. It is recorded as a direct return in all reports and is never linked to an invoice. {savedDraftId ? <b>Editing a saved draft.</b> : null}</span></span>} />
      {done && <Alert type="success" onClose={() => setDone(null)} message={<span className="flex items-center gap-3">Return <b>{done.return_no}</b> posted — credit {fmt(done.net_credit)}. <Button variant="secondary" size="sm" onClick={() => onPrint?.(done)}>Print</Button></span>} />}

      {/* ROW 1 — customer card + total credit card (same grid as Sales) */}
      <div className="pos-grid-main">
        <div className="pos-card">
          <div className="pos-card-title pos-accordion-header" onClick={() => setCustomerOpen(v => !v)}>
            <User size={14} className="text-brand" />
            Customer Information
            {phone && (
              <div className="pos-customer-summary pos-mobile-only">
                <div className="pos-customer-summary-avatar">{initials}</div>
                <div>
                  <div className="pos-customer-summary-name">{walkin ? 'Walk-in' : customer?.name || ''}</div>
                  {customer?.phone && <div className="pos-customer-summary-meta">{customer.phone}</div>}
                </div>
              </div>
            )}
            <ChevronDown size={16} className="pos-accordion-chevron pos-mobile-only-chevron" style={{ transform: customerOpen ? 'rotate(0deg)' : 'rotate(-90deg)', transition: 'transform .22s' }} />
          </div>

          <div className={`pos-accordion-body ${customerOpen ? 'pos-accordion-body--open' : 'pos-accordion-body--closed'}`}>
            <div className="pos-customer-grid">
              <div className="pos-span2">
                <FieldLabel icon={<User size={11} />}>Party <span style={{ color: 'var(--danger,#dc2626)' }}>*</span></FieldLabel>
                <div className="flex gap-2 flex-wrap mb-2">
                  <button type="button" aria-pressed={!walkin} onClick={() => setWalkin(false)} style={WRAP_PILL} className={`pos-mode-pill ${!walkin ? 'pos-mode-pill--active' : ''}`}>Existing customer</button>
                  <button type="button" aria-pressed={walkin} onClick={() => { setWalkin(true); setCustomer(null) }} style={WRAP_PILL} className={`pos-mode-pill ${walkin ? 'pos-mode-pill--active' : ''}`}>Walk-in customer</button>
                </div>
                {walkin
                  ? <div className="text-xs text-[var(--text-3)]">Walk-in: no customer account — the return is paid out as a cash or bank refund.</div>
                  : <div className="flex gap-2 items-stretch pos-cf-party-row"><CustomerPicker variant="pos" id="pos-customer-select" value={customer} onChange={c => { setCustomer(c); if (c) setCustomerOpen(false) }} /></div>}
              </div>

              <div className="pos-span2 pos-cf-quad">
                <div className="pos-cf-field pos-cf-address">
                  <FieldLabel icon={<MapPin size={11} />}>Address</FieldLabel>
                  <div className="erp-input pos-readonly pos-cf-readonly"><Home size={14} className="pos-cf-lead-icon-static" aria-hidden="true" />
                    <span className="pos-cf-readonly-text">{customer?.address || <span className="text-[var(--text-4)]">—</span>}</span></div>
                </div>
                <div className="pos-cf-field pos-cf-pan">
                  <FieldLabel icon={<Hash size={11} />}>PAN</FieldLabel>
                  <div className="erp-input pos-readonly pos-cf-readonly"><span className="pos-cf-readonly-text">{customer?.pan_no || <span className="text-[var(--text-4)]">—</span>}</span></div>
                </div>
                <div className="pos-cf-field pos-cf-phone">
                  <FieldLabel icon={<PhoneIcon size={11} />}>Telephone</FieldLabel>
                  <div className="erp-input pos-readonly pos-cf-readonly"><span className="pos-cf-readonly-text">{customer?.phone || <span className="text-[var(--text-4)]">—</span>}</span>
                    <PhoneIcon size={14} className="pos-cf-trailing-icon" aria-hidden="true" /></div>
                </div>
                <div className="pos-cf-field pos-cf-date">
                  <FieldLabel icon={<CalendarDays size={11} />}>Return Date</FieldLabel>
                  <div className="pos-cf-date-wrap">
                    <DateSystemInput id="dr-date" className="erp-input pos-cf-date-input" valueAD={date} onChangeAD={setDate} />
                    <CalendarDays size={14} className="pos-cf-trailing-icon pos-cf-date-icon" aria-hidden="true" />
                  </div>
                  <FiscalYearHint check={fyCheck} />
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="pos-total-card pos-total-card-desktop">
          <div className="text-[11px] font-bold uppercase tracking-widest text-brand/80 mb-2">Total Credit</div>
          <div className="pos-total-amount" data-testid="direct-net-credit">{fmt(netCredit)}</div>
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

      {/* RETURN REASON (required) */}
      <div className="pos-card">
        <div className="pos-card-title mb-3"><Info size={14} className="text-brand" />Return Reason <span style={{ color: 'var(--danger,#dc2626)' }}>*</span></div>
        <div className="flex flex-wrap gap-1.5 mb-2">
          {REASONS.map(r => (
            <button key={r} type="button" onClick={() => setReason(r === 'Other' ? '' : r)} aria-pressed={reason === r}
              className={`pos-mode-pill ${reason === r ? 'pos-mode-pill--active' : ''}`} style={{ ...WRAP_PILL, flex: '0 0 auto' }}>{r}</button>
          ))}
        </div>
        <label className="sr-only" htmlFor="dr-reason">Return reason</label>
        <input id="dr-reason" className="erp-input" value={reason} maxLength={500} onChange={e => setReason(e.target.value)} placeholder="Why are the goods being returned?" />
      </div>

      {/* RETURN ITEMS */}
      <div className="pos-card pos-items-card">
        <div className="flex items-center justify-between mb-4 pos-invoice-header">
          <div className="pos-card-title"><ShoppingCart size={14} className="text-brand" />Return Items</div>
          <div className="flex items-center gap-3 pos-invoice-actions">
            <UnifiedProductInput ref={inputRef} context="sales" placeholder="Scan or search product to return…" onProductResolved={p => addProduct(p as never)} />
            <div className="pos-kbd-hints flex items-center gap-3 text-xs text-[var(--text-4)]" title="F2 Product · F9 Save draft · F12 Review & post">
              <span className="flex items-center gap-1"><Kbd>F2</Kbd> Product</span>
              <span className="flex items-center gap-1"><Kbd>F9</Kbd> Draft</span>
              <span className="flex items-center gap-1"><Kbd>F12</Kbd> Post</span>
            </div>
          </div>
        </div>

        {!phone ? (
          <>
            <div className="pos-table-wrap pos-desktop-only">
              <table className="pos-table">
                <thead><tr>
                  <th style={{ minWidth: 150, textAlign: 'left' }}>Product / Particular</th><th style={{ minWidth: 150, textAlign: 'left' }}>Batch</th>
                  <th style={{ width: 64, textAlign: 'right' }}>Qty</th><th style={{ width: 64, textAlign: 'right' }}>Bonus</th>
                  <th style={{ width: 80, textAlign: 'right' }}>Rate</th><th style={{ width: 64, textAlign: 'right' }}>Disc%</th>
                  <th style={{ width: 64, textAlign: 'right' }}>C.C %</th>{wide && <th style={{ width: 84, textAlign: 'right' }}>C.C Amount</th>}
                  <th style={{ width: 88, textAlign: 'right' }}>Credit</th><th style={{ width: 36 }} />
                </tr></thead>
                <tbody>
                  {lines.length === 0 && (
                    <tr><td colSpan={wide ? 9 : 8} className="pos-cell-display" style={{ textAlign: 'center', padding: '22px 8px', color: 'var(--text-4)' }}>
                      No items yet — scan a barcode or search a product above (F2). You can add several.</td></tr>
                  )}
                  {lines.map((l, idx) => (
                    <tr key={l.key} data-testid="direct-line" style={{ verticalAlign: 'top' }}>
                      <td>
                        <div className="font-medium text-sm">{l.name}</div>
                        <div className="text-[11px] text-[var(--text-4)]">{l.unit || ''}{l.taxRate > 0 ? ` · VAT ${l.taxRate}% (included in the rate)` : ''}</div>
                        {lineNotes(l, idx)}
                      </td>
                      <td>{batchControl(l, 'pos-cell-input')}</td>
                      <td><input inputMode="decimal" aria-label={`Quantity of ${l.name}`} className="pos-cell-input pos-cell-num" value={l.qty} onChange={e => patchLine(l.key, { qty: e.target.value })} /></td>
                      <td><input inputMode="decimal" aria-label={`Bonus of ${l.name}`} className="pos-cell-input pos-cell-num" placeholder="0" value={l.bonus} onChange={e => patchLine(l.key, { bonus: e.target.value })} /></td>
                      <td><input inputMode="decimal" aria-label={`Rate of ${l.name}`} className="pos-cell-input pos-cell-num" value={l.rate} onChange={e => patchLine(l.key, { rate: e.target.value })} /></td>
                      <td><input inputMode="decimal" aria-label={`Discount of ${l.name}`} className="pos-cell-input pos-cell-num" value={l.discount} onChange={e => patchLine(l.key, { discount: e.target.value })} /></td>
                      <td><input inputMode="decimal" aria-label={`C.C % of ${l.name}`} className="pos-cell-input pos-cell-num" placeholder="0" value={l.ccPct} onChange={e => patchLine(l.key, { ccPct: e.target.value })} /></td>
                      {wide && <td className="pos-cell-display pos-cell-display--right">{rowCalc(l).cc_amount > 0 ? fmt(rowCalc(l).cc_amount) : <span className="text-[var(--text-4)]">—</span>}</td>}
                      <td className="pos-cell-display pos-cell-display--right pos-cell-display--bold">
                        {Number(l.qty) > 0 && Number(l.rate) > 0 ? fmt(rowCalc(l).amount) : <span className="text-[var(--text-4)]">—</span>}
                        {!wide && rowCalc(l).cc_amount > 0 && <div className="text-[10px] font-normal text-[var(--text-4)]">incl. C.C {fmt(rowCalc(l).cc_amount)}</div>}
                      </td>
                      <td><button type="button" className="pos-row-delete" onClick={() => removeLine(l.key)} tabIndex={-1} title="Remove row" aria-label={`Remove ${l.name}`}><Trash2 size={13} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="hidden md:flex items-center justify-end mt-3 pos-desktop-only">
              <div className="pos-subtotal"><span className="pos-subtotal-label">Total Credit</span><span className="pos-subtotal-value">{preview ? fmt(netCredit) : '—'}</span></div>
            </div>
          </>
        ) : (
          <div className="pos-mobile-items pmic-table pmic-table--summary">
            {lines.length === 0 && <div className="text-center text-xs text-[var(--text-4)] py-4">No items yet — scan or search a product above.</div>}
            {lines.map((l, idx) => {
              return (
                  <div key={l.key} data-testid="direct-line" className="pmic-row2 pmic-row2--summary" role="button" tabIndex={0} onClick={() => setSheetKey(l.key)}
                    onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setSheetKey(l.key) } }}>
                    <div className="pmic-row2-product">
                      <span className="pmic-sum-name">{l.name}</span>
                      <span className="pmic-sum-cc">CC% {Number(l.ccPct) || 0}{Number(l.discount) > 0 ? ` · Disc ${Number(l.discount)}%` : ''}</span>
                      {lineProblems[idx] && lineProblems[idx] !== 'Loading batches…' && <span className="text-[10.5px] text-red-600">{lineProblems[idx]}</span>}
                    </div>
                    <button type="button" className="pmic-row2-remove" onClick={e => { e.stopPropagation(); removeLine(l.key) }} aria-label={`Remove ${l.name}`}><Trash2 size={14} /></button>
                    <div className="pmic-sum-metrics">
                      <div className="pmic-sum-m"><span>Qty</span><b>{l.qty || 0}</b></div>
                      <div className="pmic-sum-m"><span>Bonus</span><b>{l.bonus || 0}</b></div>
                      <div className="pmic-sum-m"><span>Rate</span><b>{l.rate || 0}</b></div>
                      <div className="pmic-sum-m pmic-sum-m--amount"><span>Credit</span><b>{Number(l.qty) > 0 && Number(l.rate) > 0 ? fmt(rowCalc(l).amount) : '—'}</b></div>
                    </div>
                  </div>
                )
            })}
            {sheetLine && (
              <MobileProductSheet open title={sheetLine.name} onClose={() => setSheetKey(null)}>
                <div className="mps-field"><span className="mps-label">Batch</span>{batchControl(sheetLine, 'mps-input')}</div>
                <div className="mps-grid">
                  <label className="mps-field"><span className="mps-label">Qty</span>
                    <input inputMode="decimal" aria-label={`Quantity of ${sheetLine.name}`} className="mps-input" value={sheetLine.qty} onChange={e => patchLine(sheetLine.key, { qty: e.target.value })} /></label>
                  <label className="mps-field"><span className="mps-label">Bonus</span>
                    <input inputMode="decimal" aria-label={`Bonus of ${sheetLine.name}`} className="mps-input" placeholder="0" value={sheetLine.bonus} onChange={e => patchLine(sheetLine.key, { bonus: e.target.value })} /></label>
                  <label className="mps-field"><span className="mps-label">Disc %</span>
                    <input inputMode="decimal" aria-label={`Discount of ${sheetLine.name}`} className="mps-input" value={sheetLine.discount} onChange={e => patchLine(sheetLine.key, { discount: e.target.value })} /></label>
                  <label className="mps-field"><span className="mps-label">Return rate</span>
                    <input inputMode="decimal" aria-label={`Rate of ${sheetLine.name}`} className="mps-input" value={sheetLine.rate} onChange={e => patchLine(sheetLine.key, { rate: e.target.value })} /></label>
                  <label className="mps-field"><span className="mps-label">C.C %</span>
                    <input inputMode="decimal" aria-label={`C.C % of ${sheetLine.name}`} className="mps-input" placeholder="0" value={sheetLine.ccPct} onChange={e => patchLine(sheetLine.key, { ccPct: e.target.value })} /></label>
                </div>
                {lineNotes(sheetLine, sheetIdx)}
                <div className="mps-amount"><span className="mps-label">Credit</span><strong>{Number(sheetLine.qty) > 0 && Number(sheetLine.rate) > 0 ? fmt(rowCalc(sheetLine).amount) : '—'}</strong></div>
              </MobileProductSheet>
            )}
          </div>
        )}

        {expiredPicked && (
          <label className="flex items-center gap-2 text-sm mt-3"><input type="checkbox" checked={acceptExpired} onChange={e => setAcceptExpired(e.target.checked)} />
            Restock expired goods into batch stock (expired batches are refused unless you confirm)</label>
        )}
        {previewErr && phone && <div className="mt-3 text-xs text-red-600" role="alert">{previewErr}</div>}
      </div>

      {/* mobile credit summary (the desktop one lives in the Total Credit card above) */}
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
                {(['adjust', 'cash_refund', 'bank_refund'] as Settlement[]).filter(k => !(walkin && k === 'adjust')).map(k => (
                  <button key={k} type="button" aria-pressed={settlement === k} onClick={() => { setSettlement(k); setRefundAmt('') }} style={WRAP_PILL}
                    className={`pos-mode-pill ${settlement === k ? 'pos-mode-pill--active' : ''}`}>{SETTLE_LABEL[k]}</button>
                ))}
              </div>
            </div>
          </div>
          <div className="pos-summary-block">
            <div className="pos-summary-block-icon" style={{ background: '#f0fdf4' }}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6" stroke="#16a34a" strokeWidth="1.5" /><path d="M8 5v1.5M8 9.5V11" stroke="#16a34a" strokeWidth="1.2" strokeLinecap="round" /></svg>
            </div>
            <div className="space-y-2 w-full">
              {isRefund && !walkin ? (
                <>
                  <label className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] block" htmlFor="dr-refund">Refund amount</label>
                  <input id="dr-refund" inputMode="decimal" className={`erp-input pmic-billing-input text-right ${refundBad ? 'border-red-500' : ''}`} placeholder={netCredit ? String(netCredit) : '0.00'} value={refundAmt} onChange={e => setRefundAmt(e.target.value)} />
                  {refundBad && <div className="text-xs text-red-600">Refund must be more than 0 and at most the credit value.</div>}
                  <div className="text-xs text-[var(--text-3)]">The rest stays as credit on the customer's account. The server also checks the customer is actually owed this much.</div>
                </>
              ) : (
                <div className="text-xs text-[var(--text-3)]">{walkin ? 'A walk-in has no account — the full credit is paid out as a refund.' : 'The credit is added to the customer’s account. No money moves.'}</div>
              )}
            </div>
          </div>
        </div>
        <label className="text-xs text-[var(--text-3)] flex flex-col gap-1 mt-3" htmlFor="dr-narr">Narration (optional)
          <input id="dr-narr" className="erp-input" value={narration} maxLength={500} onChange={e => setNarration(e.target.value)} />
        </label>
        {!canPost && lines.length > 0 && missing && <div className="mt-3 text-xs text-[var(--text-4)]">{missing}</div>}
      </div>

      {/* ACTIONS — desktop / tablet */}
      {!phone && (
        <div className="pos-desktop-actions flex items-center justify-between pt-1 pb-2">
          <button type="button" onClick={reset} className="pos-action-btn pos-action-btn--clear" title="Clear"><RotateCcw size={14} /> Clear</button>
          <div className="flex items-center gap-3">
            <button type="button" onClick={saveDraft} disabled={!canDraft} className="pos-action-btn pos-action-btn--draft" title="Save draft (F9)"><Save size={14} />{savedDraftId ? 'Update Draft' : 'Save Draft'}</button>
            <button type="button" onClick={() => setConfirmOpen(true)} disabled={!canPost} className="pos-action-btn pos-action-btn--post" title="Review & post (F12)">
              {saving ? <span className="pos-spinner" /> : <FileText size={14} />}Post Return
            </button>
          </div>
        </div>
      )}

      {/* ACTIONS — phone sticky bar */}
      {phone && (
        <div className="pos-mobile-actionbar">
          <div className="pma-row">
            <button type="button" className="pma-draft" onClick={reset} title="Clear" aria-label="Clear"><RotateCcw size={20} /></button>
            <button type="button" className="pma-draft" onClick={saveDraft} disabled={!canDraft} title={savedDraftId ? 'Update draft' : 'Save draft'} aria-label={savedDraftId ? 'Update draft' : 'Save draft'}><Save size={20} /></button>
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

      <Modal open={confirmOpen} onClose={() => setConfirmOpen(false)} title="Post this direct return?" size="sm"
        footer={<><Button variant="secondary" onClick={() => setConfirmOpen(false)}>Back</Button><Button variant="primary" onClick={post} disabled={saving}>Post Return</Button></>}>
        <div className="text-sm space-y-2">
          <div>{lines.length} product line{lines.length === 1 ? '' : 's'} will be <b>added back to stock</b> and <b>{fmt(netCredit)}</b> credited to <b>{walkin ? 'a walk-in customer' : customer?.name}</b>.</div>
          <div className="text-xs text-[var(--text-3)]">{NO_INVOICE_TEXT}. Settlement: <b>{SETTLE_LABEL[settlement]}</b>{isRefund ? ` — ${fmt(walkin ? netCredit : refundValue)} paid out` : ''}. A posted return cannot be edited; it can be cancelled later if stock has not been sold.</div>
        </div>
      </Modal>
    </div>
  )
}

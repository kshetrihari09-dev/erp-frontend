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
import { Trash2, Save, Send, WifiOff, PackagePlus, Info } from 'lucide-react'
import { salesReturnsAPI } from '@/services/api'
import useUIStore from '@/store/uiStore'
import { useOffline } from '@/offline/OfflineProvider'
import UnifiedProductInput, { type UnifiedProductInputHandle } from '@/components/forms/UnifiedProductInput'
import DateSystemInput from '@/components/shared/DateSystemInput'
import FiscalYearHint, { useFiscalYearCheck } from '@/components/forms/FiscalYearHint'
import { Button, Modal, Alert } from '@/components/ui'
import { fmt } from '@/utils'
import { CustomerPicker, type CustomerOpt } from './SalesReturnCustomerPicker'
import { type Settlement, type ReturnDetail, WRAP_PILL, SETTLE_LABEL, NO_INVOICE_TEXT, num, d10, errMsg, errCode, uuid } from './salesReturnShared'

const today = () => new Date().toISOString().slice(0, 10)
const NEW_BATCH = '__new__'
const REASONS = ['Damaged', 'Expired', 'Wrong item supplied', 'Quality complaint', 'Customer changed mind', 'Other']

interface BatchOpt { id: string; batch_no: string | null; expiry_date: string | null; qty_remaining: number; unit_cost: number; expired: boolean }
interface DLine {
  key: number; product_id: string; name: string; unit?: string; taxRate: number
  qty: string; rate: string; discount: string
  batchChoice: string; newBatchNo: string; newExpiry: string
  batches: BatchOpt[] | null
}
interface Preview { totals: { goods: number; discount: number; tax: number; round_off: number; net_credit: number }; lines: { net: number; tax: number }[] }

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

  function addProduct(p: { id: string; name: string; unit?: string; sales_rate?: number | string; mrp?: number | string; tax_rate?: number | string }) {
    const key = ++keySeq
    setLines(ls => [...ls, {
      key, product_id: String(p.id), name: p.name, unit: p.unit, taxRate: num(p.tax_rate),
      qty: '1', rate: String(num(p.sales_rate) || num(p.mrp) || ''), discount: '0', batchChoice: '', newBatchNo: '', newExpiry: '', batches: null,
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
        if (d.party_id) { setWalkin(false); setCustomer({ id: d.party_id, name: d.party_name || 'Customer' }) } else { setWalkin(true); setCustomer(null) }
        const ls: DLine[] = d.items.map(i => ({
          key: ++keySeq, product_id: String(i.product_id), name: i.product_name, taxRate: num(i.tax_rate),
          qty: String(num(i.qty)), rate: String(num(i.rate)), discount: String(num(i.discount_pct)),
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
    ...(l.batchChoice === NEW_BATCH ? { batch_no: l.newBatchNo.trim() || undefined, expiry_date: l.newExpiry || undefined } : l.batchChoice ? { batch_id: l.batchChoice } : {}),
  })), [lines])
  const lineProblems = useMemo(() => lines.map(l => {
    if (!(Number(l.qty) > 0)) return 'Enter a quantity'
    if (!(Number(l.rate) > 0)) return 'Enter a rate'
    const d = Number(l.discount) || 0
    if (d < 0 || d >= 100) return 'Discount must be 0–99.99%'
    if (l.batches === null) return 'Loading batches…'
    if (l.batchChoice === NEW_BATCH) { if (!l.newBatchNo.trim()) return 'Enter the batch number'; if (!/^\d{4}-\d{2}-\d{2}$/.test(l.newExpiry)) return 'Enter the expiry date' }
    else if (!l.batchChoice) return 'Choose a batch'
    return ''
  }), [lines])
  const numbersOk = lines.length > 0 && lines.every(l => Number(l.qty) > 0 && Number(l.rate) > 0 && (Number(l.discount) || 0) >= 0 && (Number(l.discount) || 0) < 100)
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

  if (!active) return null
  return (
    <div className="space-y-4">
      {!isOnline && <Alert type="warning" message={<span className="flex items-center gap-2"><WifiOff size={14} /> You are offline. A return is validated and posted on the server, so it can only be saved while you are online.</span>} />}
      <Alert type="info" message={<span className="flex items-start gap-2"><Info size={14} className="mt-0.5 flex-shrink-0" /><span><b>Direct return — no original invoice.</b> Use this only when the goods cannot be matched to an invoice. It is recorded as a direct return in all reports and is never linked to an invoice. {savedDraftId ? <b>Editing a saved draft.</b> : null}</span></span>} />
      {done && <Alert type="success" onClose={() => setDone(null)} message={<span className="flex items-center gap-3">Return <b>{done.return_no}</b> posted — credit {fmt(done.net_credit)}. <Button variant="secondary" size="sm" onClick={() => onPrint?.(done)}>Print</Button></span>} />}

      {/* customer, date, reason */}
      <div className="pos-card space-y-3">
        <div className="pos-card-title">Customer &amp; reason</div>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1.5">
            <div className="flex gap-2">
              <button type="button" aria-pressed={!walkin} onClick={() => setWalkin(false)} style={WRAP_PILL} className={`pos-mode-pill ${!walkin ? 'pos-mode-pill--active' : ''}`}>Existing customer</button>
              <button type="button" aria-pressed={walkin} onClick={() => { setWalkin(true); setCustomer(null) }} style={WRAP_PILL} className={`pos-mode-pill ${walkin ? 'pos-mode-pill--active' : ''}`}>Walk-in customer</button>
            </div>
            {walkin ? <div className="text-xs text-[var(--text-3)]">Walk-in: no customer account — the return is paid out as a cash or bank refund.</div>
              : <CustomerPicker value={customer} onChange={setCustomer} />}
          </div>
          <div>
            <label className="text-xs font-semibold text-[var(--text-3)]" htmlFor="dr-date">Return date</label>
            <DateSystemInput id="dr-date" className="erp-input" valueAD={date} onChangeAD={setDate} />
            <FiscalYearHint check={fyCheck} />
          </div>
        </div>
        <div>
          <label className="text-xs font-semibold text-[var(--text-3)]" htmlFor="dr-reason">Return reason <span style={{ color: 'var(--danger,#dc2626)' }}>*</span></label>
          <div className="flex flex-wrap gap-1.5 my-1.5">
            {REASONS.map(r => (
              <button key={r} type="button" onClick={() => setReason(r === 'Other' ? '' : r)} aria-pressed={reason === r}
                className={`px-2.5 h-7 rounded-full border text-xs ${reason === r ? 'border-brand bg-brand/10 text-brand font-semibold' : 'border-[var(--border)] text-[var(--text-3)]'}`}>{r}</button>
            ))}
          </div>
          <input id="dr-reason" className="erp-input" value={reason} maxLength={500} onChange={e => setReason(e.target.value)} placeholder="Why are the goods being returned?" />
        </div>
      </div>

      {/* products */}
      <div className="pos-card space-y-3">
        <div className="pos-card-title"><PackagePlus size={14} className="text-brand" />Products being returned</div>
        <UnifiedProductInput ref={inputRef} context="sales" placeholder="Search or scan a product…" onProductResolved={p => addProduct(p as never)} />
        {lines.length === 0 && <div className="text-sm text-[var(--text-4)] py-3 text-center">Search or scan the products that were brought back. You can add several.</div>}
        <div className="space-y-2">
          {lines.map((l, idx) => {
            const sel = l.batches?.find(b => b.id === l.batchChoice)
            const problem = lineProblems[idx]
            const lineNet = preview?.lines?.[idx]?.net
            return (
              <div key={l.key} className="rounded-lg border border-[var(--border)] p-3 space-y-2" data-testid="direct-line">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-sm truncate">{l.name}</div>
                    <div className="text-xs text-[var(--text-4)]">{l.unit || ''}{l.taxRate > 0 ? ` · VAT ${l.taxRate}% (included in the rate)` : ''}</div>
                  </div>
                  <button type="button" aria-label={`Remove ${l.name}`} onClick={() => setLines(ls => ls.filter(x => x.key !== l.key))} className="text-[var(--text-4)] hover:text-red-600"><Trash2 size={15} /></button>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-12 gap-2 items-end">
                  <div className="col-span-2 md:col-span-4">
                    <label className="text-[11px] text-[var(--text-4)]">Batch</label>
                    {l.batches === null ? <div className="text-xs text-[var(--text-4)] h-9 flex items-center">Loading batches…</div> : (
                      <select aria-label={`Batch for ${l.name}`} className="erp-input pos-select" value={l.batchChoice} onChange={e => patchLine(l.key, { batchChoice: e.target.value })}>
                        {l.batches.map(b => <option key={b.id} value={b.id}>{b.batch_no || '—'} · exp {b.expiry_date || '—'} · stock {b.qty_remaining}{b.expired ? ' · EXPIRED' : ''}</option>)}
                        <option value={NEW_BATCH}>＋ New / other batch…</option>
                      </select>
                    )}
                  </div>
                  {l.batchChoice === NEW_BATCH && <>
                    <div className="col-span-1 md:col-span-2"><label className="text-[11px] text-[var(--text-4)]">Batch no.</label>
                      <input aria-label={`New batch number for ${l.name}`} className="erp-input" value={l.newBatchNo} maxLength={100} onChange={e => patchLine(l.key, { newBatchNo: e.target.value })} /></div>
                    <div className="col-span-1 md:col-span-2"><label className="text-[11px] text-[var(--text-4)]">Expiry</label>
                      <input type="date" aria-label={`Expiry for ${l.name}`} className="erp-input" value={l.newExpiry} onChange={e => patchLine(l.key, { newExpiry: e.target.value })} /></div>
                  </>}
                  <div className="md:col-span-1"><label className="text-[11px] text-[var(--text-4)]">Qty</label>
                    <input inputMode="decimal" aria-label={`Quantity of ${l.name}`} className="erp-input text-right" value={l.qty} onChange={e => patchLine(l.key, { qty: e.target.value })} /></div>
                  <div className="md:col-span-2"><label className="text-[11px] text-[var(--text-4)]">Return rate</label>
                    <input inputMode="decimal" aria-label={`Rate of ${l.name}`} className="erp-input text-right" value={l.rate} onChange={e => patchLine(l.key, { rate: e.target.value })} /></div>
                  <div className="md:col-span-1"><label className="text-[11px] text-[var(--text-4)]">Disc %</label>
                    <input inputMode="decimal" aria-label={`Discount of ${l.name}`} className="erp-input text-right" value={l.discount} onChange={e => patchLine(l.key, { discount: e.target.value })} /></div>
                  <div className="col-span-2 md:col-span-2 text-right"><div className="text-[11px] text-[var(--text-4)]">Line credit</div><div className="font-semibold h-9 flex items-center justify-end">{lineNet != null ? fmt(lineNet) : '—'}</div></div>
                </div>
                {sel?.expired && <div className="text-xs text-amber-600">This batch has expired ({sel.expiry_date}).</div>}
                {problem && problem !== 'Loading batches…' && <div className="text-xs text-red-600" role="alert">{problem}</div>}
              </div>
            )
          })}
        </div>
        {expiredPicked && (
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={acceptExpired} onChange={e => setAcceptExpired(e.target.checked)} />
            Restock expired goods into batch stock (expired batches are refused unless you confirm)</label>
        )}
      </div>

      {/* settlement + totals */}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="pos-card space-y-3">
          <div className="pos-card-title">Settlement</div>
          <div className="flex flex-wrap gap-2">
            {(['adjust', 'cash_refund', 'bank_refund'] as Settlement[]).filter(k => !(walkin && k === 'adjust')).map(k => (
              <button key={k} type="button" aria-pressed={settlement === k} onClick={() => { setSettlement(k); setRefundAmt('') }} style={WRAP_PILL}
                className={`pos-mode-pill ${settlement === k ? 'pos-mode-pill--active' : ''}`}>{SETTLE_LABEL[k]}</button>
            ))}
          </div>
          {isRefund && !walkin && (
            <div>
              <label className="text-xs font-semibold text-[var(--text-3)]" htmlFor="dr-refund">Refund amount</label>
              <input id="dr-refund" inputMode="decimal" className="erp-input text-right" placeholder={netCredit ? String(netCredit) : '0.00'} value={refundAmt} onChange={e => setRefundAmt(e.target.value)} />
              {refundBad && <div className="text-xs text-red-600 mt-1">Refund must be more than 0 and at most the credit value.</div>}
              <div className="text-xs text-[var(--text-3)] mt-1">The rest stays as credit on the customer's account. The server also checks the customer is actually owed this much.</div>
            </div>
          )}
          <div>
            <label className="text-xs font-semibold text-[var(--text-3)]" htmlFor="dr-narr">Narration (optional)</label>
            <input id="dr-narr" className="erp-input" value={narration} maxLength={500} onChange={e => setNarration(e.target.value)} />
          </div>
        </div>
        <div className="pos-card space-y-2">
          <div className="pos-card-title">Totals</div>
          {previewErr && <div className="text-xs text-red-600" role="alert">{previewErr}</div>}
          <div className="text-sm space-y-1">
            <div className="flex justify-between"><span>Goods</span><span>{preview ? fmt(preview.totals.goods) : '—'}</span></div>
            <div className="flex justify-between"><span>Discount reversed</span><span>{preview ? fmt(preview.totals.discount) : '—'}</span></div>
            <div className="flex justify-between"><span>VAT (included)</span><span>{preview ? fmt(preview.totals.tax) : '—'}</span></div>
            <div className="flex justify-between"><span>Round off</span><span>{preview ? fmt(preview.totals.round_off) : '—'}</span></div>
            <div className="flex justify-between text-base font-bold border-t border-[var(--border)] pt-1"><span>Net credit</span><span data-testid="direct-net-credit">{preview ? fmt(preview.totals.net_credit) : '—'}</span></div>
          </div>
          <div className="flex gap-2 pt-2">
            <Button variant="secondary" icon={<Save size={14} />} disabled={!canDraft} onClick={saveDraft}>{savedDraftId ? 'Update Draft' : 'Save Draft'}</Button>
            <Button variant="primary" icon={<Send size={14} />} disabled={!canPost} onClick={() => setConfirmOpen(true)}>Post Return</Button>
          </div>
          {!canPost && lines.length > 0 && <div className="text-xs text-[var(--text-4)]">{!customerOk ? 'Choose a customer or walk-in. ' : ''}{!reasonOk ? 'Enter the return reason. ' : ''}{!allLinesOk ? 'Complete every product line. ' : ''}</div>}
        </div>
      </div>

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

/**
 * SalesReturnDirect.tsx — Direct Sales Return: the only return-entry screen (no original sales invoice).
 *
 * The user chooses an existing customer (required — there are no walk-in returns), searches/scans the products from the
 * product master, picks the batch the goods belong to (or types a new batch + expiry), and enters quantity, return rate
 * and discount. Product entry and the item rows work as on the Sales Invoice page: the same search / scan field, the same
 * InvoiceRowsTable (in-row product search, Enter-as-Tab, Add Row) and the same phone item sheet. Only the batch control
 * differs, because a return may restock an empty, expired or brand-new batch.
 *
 * VAT comes from the product; every total shown here is the SERVER's preview
 * (POST /returns/sales/direct/preview) — this screen never decides money.
 *
 * Nothing touches stock or accounts until "Post Return". "Save Draft" stores the entry only (no stock, no voucher, no number)
 * and it can be reopened from All Returns → Drafts, edited, posted or deleted.
 *
 * This screen never sends an invoice id: a direct return is recorded as return_type = 'direct' on the server.
 */
import { useState, useEffect, useRef, useMemo } from 'react'
import { Trash2, WifiOff, Info, User, MapPin, Hash, Phone as PhoneIcon, CalendarDays, ShoppingCart, CreditCard, RotateCcw, FileText, Save, ChevronDown, Home, Plus } from 'lucide-react'
import { salesReturnsAPI } from '@/services/api'
import useUIStore from '@/store/uiStore'
import { useOffline } from '@/offline/OfflineProvider'
import UnifiedProductInput, { type UnifiedProductInputHandle } from '@/components/forms/UnifiedProductInput'
import DateSystemInput from '@/components/shared/DateSystemInput'
import FiscalYearHint, { useFiscalYearCheck } from '@/components/forms/FiscalYearHint'
import MobileProductSheet from '@/components/forms/MobileProductSheet'
import InvoiceRowsTable, { newRow, exceedsMaxSaleRate, type InvoiceRow, type InvoiceRowsTableHandle } from '@/components/forms/InvoiceRowsTable'
import ProductSearchCell, { type ProductSearchCellHandle } from '@/components/forms/ProductSearchCell'
import QtyGate from '@/components/forms/QtyGate'
import ProductNotFoundDialog from '@/components/scanner/ProductNotFoundDialog'
import { playSuccessBeep, playErrorBeep } from '@/utils/beep'
import type { Product } from '@/types'
import { FieldLabel, SummaryRow } from '@/components/shared/PosParts'
import { useViewportWidth, isPhoneW } from '@/hooks/useViewportWidth'
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts'
import { Button, Modal, Alert, Kbd } from '@/components/ui'
import { fmt, calcRowAmount, productCcPct } from '@/utils'
import { CustomerPicker, type CustomerOpt } from './SalesReturnCustomerPicker'
import { type Settlement, type ReturnDetail, WRAP_PILL, SETTLE_LABEL, NO_INVOICE_TEXT, num, d10, errMsg, errCode, uuid } from './salesReturnShared'

const today = () => new Date().toISOString().slice(0, 10)
const NEW_BATCH = '__new__'
const REASONS = ['Damaged', 'Expired', 'Wrong item supplied', 'Quality complaint', 'Customer changed mind', 'Other']

interface BatchOpt { id: string; batch_no: string | null; expiry_date: string | null; qty_remaining: number; unit_cost: number; expired: boolean }
/** A Sales invoice row plus what only a return needs: which batch (or new batch) the goods go back into. */
interface ReturnRow extends InvoiceRow {
  unit?: string; taxRate: number; taxEdited?: boolean   // taxEdited: user typed the VAT %, so the product's rate no longer overwrites it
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

/** Fills in the return-only fields (a row added by the shared table's "Add Row" / Enter has none yet). */
const asReturnRow = (r: InvoiceRow): ReturnRow => ({ taxRate: 0, batchChoice: '', newBatchNo: '', newExpiry: '', batches: null, ...r })
const blankRow = () => asReturnRow(newRow())
/** Row credit — the SAME calcRowAmount the Sales page uses: qty·rate·(1−disc%) + bonus·rate·cc%/100. */
const priced = (r: ReturnRow): ReturnRow => ({ ...r, ...calcRowAmount({ qty: Number(r.qty) || 0, rate: Number(r.rate) || 0, bonus: Number(r.bonus) || 0, discount_pct: Number(r.discount_pct) || 0, cc_pct: Number(r.cc_pct) || 0 }) })
/** What a newly chosen product brings to a row. Any batch belonged to the previous product, so it is cleared. */
const withProduct = (r: ReturnRow, p: Product & { tax_rate?: number | string }): ReturnRow => priced({
  ...r, product_id: String(p.id), product_name: p.name, unit: p.unit, taxRate: num(p.tax_rate ?? p.vat_percent), taxEdited: false,
  rate: num(p.sales_rate) || num(p.mrp) || '', cc_pct: productCcPct(p),
  batch_no: '', batch_id: undefined, expiry: '', batchChoice: '', newBatchNo: '', newExpiry: '', batches: null,
})

export default function SalesReturnDirect({ active, draftId, onDraftHandled, onPosted, onPrint }: SalesReturnDirectProps) {
  const { success, error: toastError, warning } = useUIStore()
  const { isOnline } = useOffline()
  const inputRef = useRef<UnifiedProductInputHandle>(null)

  const [customer, setCustomer] = useState<CustomerOpt | null>(null)
  const [date, setDate] = useState(today())
  const [reason, setReason] = useState('')
  const [narration, setNarration] = useState('')
  const [settlement, setSettlement] = useState<Settlement>('adjust')
  const [refundAmt, setRefundAmt] = useState('')
  const [acceptExpired, setAcceptExpired] = useState(false)
  const [rows, setRows] = useState<ReturnRow[]>(() => [blankRow()])
  const rowsRef = useRef(rows)                    // always the latest rows: searches and batch loads finish asynchronously
  const [products, setProducts] = useState<Product[]>([])
  const productsRef = useRef(products)
  const tableRef = useRef<InvoiceRowsTableHandle>(null)
  const sheetProductRef = useRef<ProductSearchCellHandle>(null)
  const [flashRowId, setFlashRowId] = useState<number | undefined>(undefined)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [notFoundCode, setNotFoundCode] = useState<string | null>(null)
  const [mismatchMsg, setMismatchMsg] = useState<string | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewErr, setPreviewErr] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedDraftId, setSavedDraftId] = useState<string | null>(null)
  const [done, setDone] = useState<ReturnDetail | null>(null)
  const [customerOpen, setCustomerOpen] = useState(true)
  const [draftNeedsCustomer, setDraftNeedsCustomer] = useState(false)
  const [sheetRowId, setSheetRowId] = useState<number | null>(null)
  const vw = useViewportWidth()
  const phone = isPhoneW(vw)   // phone ≤767 → compact rows + item sheet, as on the Sales page
  const txn = useRef(uuid())
  const savingRef = useRef(false)
  const seq = useRef(0)
  const fyCheck = useFiscalYearCheck(date)

  const partyId = customer?.id ?? ''
  const isRefund = settlement !== 'adjust'

  function changeRows(fn: (rs: ReturnRow[]) => ReturnRow[]) { rowsRef.current = fn(rowsRef.current); setRows(rowsRef.current) }
  const patchRow = (id: number, p: Partial<ReturnRow>) => changeRows(rs => rs.map(r => (r._id === id ? priced({ ...r, ...p }) : r)))
  const removeRow = (id: number) => changeRows(rs => rs.filter(r => r._id !== id))

  function keepProducts(list: Product[]) { productsRef.current = list; setProducts(list) }
  const rememberProduct = (p: Product) => { if (!productsRef.current.some(x => x.id === p.id)) keepProducts([...productsRef.current, p]) }

  function flashRow(id: number) {
    setFlashRowId(id)
    if (flashTimer.current) clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlashRowId(undefined), 600)
  }
  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current) }, [])

  async function loadBatches(rowId: number, productId: string, preferred?: { batchId?: string | null; batchNo?: string | null; expiry?: string | null }) {
    // ignore an answer for a product the row no longer holds
    const apply = (fn: (r: ReturnRow) => ReturnRow) => changeRows(rs => rs.map(r => (r._id === rowId && r.product_id === productId ? fn(r) : r)))
    try {
      const res = await salesReturnsAPI.productBatches(productId)
      const bs = ((res.data?.data?.batches ?? []) as BatchOpt[]).map(b => ({ ...b, expiry_date: d10(b.expiry_date) || null }))
      apply(r => {
        let choice = r.batchChoice
        if (preferred?.batchId && bs.some(b => b.id === preferred.batchId)) choice = preferred.batchId
        else if (preferred?.batchNo) choice = NEW_BATCH
        else if (!choice) choice = (bs.find(b => !b.expired) ?? bs[0])?.id ?? NEW_BATCH
        const productVat = res.data?.data?.product?.tax_rate   // the server prices with this unless the row says otherwise
        return { ...r, taxRate: r.taxEdited || productVat == null ? r.taxRate : num(productVat), batches: bs, batchChoice: choice, newBatchNo: preferred?.batchNo ?? r.newBatchNo, newExpiry: preferred?.expiry ?? r.newExpiry }
      })
    } catch { apply(r => ({ ...r, batches: [], batchChoice: NEW_BATCH })) }
  }

  /** Changes coming from the shared table (typing, Add Row, delete, or a product picked inside a row). */
  function handleTableChange(next: InvoiceRow[]) {
    const before = new Map(rowsRef.current.map(r => [r._id, r.product_id]))
    const changed: ReturnRow[] = []
    const mapped = next.map(x => {
      let r = asReturnRow(x)
      if (r.product_id && before.get(r._id) !== r.product_id) {
        const p = productsRef.current.find(q => q.id === r.product_id)
        if (p) r = withProduct(r, p)
        changed.push(r)
      }
      return r
    })
    changeRows(() => mapped)
    changed.forEach(r => void loadBatches(r._id, r.product_id))
  }

  /** A product picked in the phone sheet (the table handles its own rows). */
  function setRowProduct(rowId: number, p: Product) {
    rememberProduct(p)
    changeRows(rs => rs.map(r => (r._id === rowId ? withProduct(r, p) : r)))
    void loadBatches(rowId, String(p.id))
  }

  const focusSearch = () => requestAnimationFrame(() => inputRef.current?.focusSilently())

  /** Search pick / barcode / QR — same rule as the Sales page: already listed → quantity +1, otherwise a new row. */
  function handleProductResolved(p: Product) {
    playSuccessBeep()
    rememberProduct(p)
    const current = rowsRef.current
    const existing = current.find(r => r.product_id === String(p.id) && Number(r.qty) > 0)
    if (existing) {
      patchRow(existing._id, { qty: Number(existing.qty) + 1 })
      flashRow(existing._id)
      focusSearch()
      return
    }
    const row = withProduct(blankRow(), p)
    const last = current[current.length - 1]
    changeRows(rs => (last && !last.product_id ? [...rs.slice(0, -1), row] : [...rs, row]))
    void loadBatches(row._id, row.product_id)
    flashRow(row._id)
    if (phone) setSheetRowId(row._id)
    else focusSearch()
  }

  const handleNotFound = (code: string) => { playErrorBeep(); setNotFoundCode(code) }
  const handleMismatch = (message: string) => { playErrorBeep(); setMismatchMsg(message) }
  const closeLookupDialog = () => { setNotFoundCode(null); setMismatchMsg(null); requestAnimationFrame(() => inputRef.current?.focus()) }

  // ── open a saved draft ──
  useEffect(() => {
    if (!draftId) return
    let live = true
    ;(async () => {
      try {
        const d = (await salesReturnsAPI.record(draftId)).data?.data as ReturnDetail
        if (!live || !d) return
        setSavedDraftId(d.id); setDate(d10(d.return_date) || today()); setReason(d.return_reason || ''); setNarration(d.narration || '')
        setRefundAmt(''); setAcceptExpired(false)
        // a draft saved before customers became mandatory has none: ask for one, and don't carry its forced refund over
        setDraftNeedsCustomer(!d.party_id); setSettlement(d.party_id ? d.settlement : 'adjust')
        setCustomer(d.party_id ? { id: d.party_id, name: d.party_name || 'Customer', phone: d.party_phone, address: d.party_address, pan_no: d.party_pan } : null)
        if (!d.party_id) setCustomerOpen(true)
        keepProducts(d.items.map(i => ({ id: String(i.product_id), name: i.product_name }) as Product))
        const loaded = d.items.map(i => priced(asReturnRow({
          ...newRow(), product_id: String(i.product_id), product_name: i.product_name,
          qty: num(i.qty), bonus: num(i.bonus), rate: num(i.rate), discount_pct: num(i.discount_pct), cc_pct: num(i.cc_pct),
        })))
        loaded.forEach((r, idx) => {
          const it = d.items[idx]
          r.taxRate = num(it.tax_rate); r.taxEdited = true     // a saved draft keeps the VAT % it was saved with
          if (!it.batch_id) { r.newBatchNo = it.batch_no || ''; r.newExpiry = d10(it.expiry_date || it.expiry) }
        })
        changeRows(() => loaded); txn.current = uuid()
        loaded.forEach((r, idx) => { const it = d.items[idx]; void loadBatches(r._id, r.product_id, { batchId: it.batch_id, batchNo: it.batch_id ? null : it.batch_no, expiry: d10(it.expiry_date || it.expiry) }) })
      } catch (e) { toastError('Could not open the draft', errMsg(e, '')) } finally { onDraftHandled?.() }
    })()
    return () => { live = false }
  }, [draftId]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── request body (only what the user entered; the server prices it) ──
  const lines = useMemo(() => rows.filter(r => r.product_id), [rows])        // the blank entry row is not a line
  const bodyLines = useMemo(() => lines.map(l => ({
    product_id: l.product_id, qty: Number(l.qty), rate: Number(l.rate), discount_pct: Number(l.discount_pct) || 0, tax_rate: Number(l.taxRate) || 0,
    ...(Number(l.bonus) > 0 ? { bonus: Number(l.bonus), cc_pct: Number(l.cc_pct) || 0 } : {}),
    ...(l.batchChoice === NEW_BATCH ? { batch_no: l.newBatchNo.trim() || undefined, expiry_date: l.newExpiry || undefined } : l.batchChoice ? { batch_id: l.batchChoice } : {}),
  })), [lines])
  const numberProblem = (l: ReturnRow) => {
    if (!(Number(l.qty) > 0)) return 'Enter a quantity'
    if (!(Number(l.rate) > 0)) return 'Enter a rate'
    const d = Number(l.discount_pct) || 0, bonus = Number(l.bonus || 0), cc = Number(l.cc_pct || 0)
    if (d < 0 || d >= 100) return 'Discount must be 0–99.99%'
    if (!(Number(l.taxRate || 0) >= 0 && Number(l.taxRate || 0) <= 100)) return 'VAT % must be 0–100'
    if (!(bonus >= 0)) return 'Bonus must be 0 or more'
    if (!(cc >= 0 && cc <= 100)) return 'C.C % must be 0–100'
    return ''
  }
  const lineProblem = (l: ReturnRow) => {
    if (!l.product_id) return ''
    const n = numberProblem(l)
    if (n) return n
    if (l.batches === null) return 'Loading batches…'
    if (l.batchChoice === NEW_BATCH) { if (!l.newBatchNo.trim()) return 'Enter the batch number'; if (!/^\d{4}-\d{2}-\d{2}$/.test(l.newExpiry)) return 'Enter the expiry date' }
    else if (!l.batchChoice) return 'Choose a batch'
    return ''
  }
  const numbersOk = lines.length > 0 && lines.every(l => !numberProblem(l))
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
  const refundBad = isRefund && !!preview && (!(refundValue > 0) || refundValue > netCredit + 0.004)
  const reasonOk = reason.trim().length > 0
  const allLinesOk = lines.length > 0 && lines.every(l => !lineProblem(l))
  const customerOk = !!partyId
  const canPost = allLinesOk && reasonOk && customerOk && !!preview && !refundBad && !fyCheck.blocked && isOnline && !saving
  const canDraft = numbersOk && customerOk && !fyCheck.blocked && isOnline && !saving && lines.length > 0

  function fullBody(saveAs: 'draft' | 'post') {
    return {
      save_as: saveAs, party_id: partyId, date_ad: date, return_reason: reason.trim(), narration: narration || undefined,
      settlement, lines: bodyLines, accept_expired: acceptExpired || undefined,
      ...(isRefund ? { refund_amount: refundValue } : {}), client_txn_id: txn.current,
    }
  }

  function reset() {
    changeRows(() => [blankRow()]); setSheetRowId(null); setReason(''); setNarration(''); setRefundAmt(''); setAcceptExpired(false); setPreview(null)
    setCustomer(null); setDraftNeedsCustomer(false); setSettlement('adjust'); setDate(today()); setSavedDraftId(null); txn.current = uuid()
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
        d = (await salesReturnsAPI.postDirectDraft(savedDraftId, { accept_expired: acceptExpired || undefined, ...(isRefund ? { refund_amount: refundValue } : {}) })).data?.data as ReturnDetail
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


  /** F4: the batch control of the row being worked on (else the last item). */
  function focusBatch() {
    const id = (document.activeElement?.closest('tr[data-row-id]') as HTMLElement | null)?.dataset.rowId ?? lines[lines.length - 1]?._id
    document.querySelector<HTMLElement>(`tr[data-row-id="${id}"] [data-row-batch]`)?.focus()
  }

  useKeyboardShortcuts([
    { combo: 'f2', description: 'Product search', handler: () => tableRef.current?.focusProductSearch() },
    { combo: 'ctrl+f', description: 'Product search', handler: () => tableRef.current?.focusProductSearch() },
    { combo: 'f3', description: 'Customer search', handler: () => document.getElementById('pos-customer-select')?.focus() },
    { combo: 'f4', description: 'Batch selection', handler: focusBatch },
    { combo: 'ctrl+b', description: 'Batch selection', handler: focusBatch },
    { combo: 'f5', description: 'New product', handler: () => tableRef.current?.openCreateProduct() },
    { combo: 'ctrl+d', description: 'Delete current line', handler: () => tableRef.current?.deleteRow() },
    { combo: 'ctrl+enter', description: 'Add new row', handler: () => tableRef.current?.addRow() },
    { combo: 'ctrl+l', description: 'Clear items', handler: () => changeRows(() => [blankRow()]) },
    { combo: 'f9', description: 'Save draft', handler: () => { void saveDraft() } },
    { combo: 'f12', description: 'Review & post', handler: () => { if (canPost) setConfirmOpen(true) } },
  ], { enabled: active })

  const initials = (customer?.name || '?').trim().charAt(0).toUpperCase()
  const itemCount = lines.length
  const t = preview?.totals
  const missing = `${!customerOk ? 'Select a customer. ' : ''}${!reasonOk ? 'Enter the return reason. ' : ''}${!allLinesOk ? 'Complete every product line. ' : ''}`

  /** Batch dropdown — every batch of the product, plus "new batch". Used by the table and the phone sheet. */
  const batchSelect = (l: ReturnRow, cls: string) => {
    if (!l.product_id) return <div className="text-[11px] text-[var(--text-4)]">—</div>
    if (l.batches === null) return <div className="text-[11px] text-[var(--text-4)]">Loading batches…</div>
    return (
      <select data-row-batch aria-label={`Batch for ${l.product_name}`} className={`${cls} pos-select`} style={{ width: '100%', textAlign: 'left' }} value={l.batchChoice}
        onChange={e => patchRow(l._id, { batchChoice: e.target.value })}
        onKeyDown={e => {
          if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return
          e.preventDefault()                                        // Enter moves on to Qty, as after picking a batch on Sales
          e.currentTarget.closest('tr, .mps-sheet')?.querySelector<HTMLInputElement>('.pos-qty-input')?.focus()
        }}>
        {l.batches.map(b => <option key={b.id} value={b.id}>{b.batch_no || '—'} · exp {b.expiry_date || '—'} · stock {b.qty_remaining}{b.expired ? ' · EXPIRED' : ''}</option>)}
        <option value={NEW_BATCH}>＋ New / other batch…</option>
      </select>
    )
  }
  const newBatchNoInput = (l: ReturnRow, cls: string) => l.batchChoice === NEW_BATCH && (
    <input aria-label={`New batch number for ${l.product_name}`} placeholder="Batch no." className={cls} style={{ width: '100%', textAlign: 'left', marginTop: 4 }} value={l.newBatchNo} maxLength={100} onChange={e => patchRow(l._id, { newBatchNo: e.target.value })} />
  )
  /** Typed for a new batch; otherwise the chosen batch's own expiry, read-only. */
  const expiryControl = (l: ReturnRow, cls: string) => l.batchChoice === NEW_BATCH
    ? <input type="date" aria-label={`Expiry for ${l.product_name}`} className={cls} style={{ width: '100%', textAlign: 'left' }} value={l.newExpiry} onChange={e => patchRow(l._id, { newExpiry: e.target.value })} />
    : <span className="text-xs text-[var(--text-3)]">{l.batches?.find(b => b.id === l.batchChoice)?.expiry_date || '—'}</span>
  const rowNote = (l: ReturnRow, withVat = true) => {
    if (!l.product_id) return null
    const sel = l.batches?.find(b => b.id === l.batchChoice)
    const problem = lineProblem(l)
    return (
      <>
        <div className="text-[11px] text-[var(--text-4)]">{l.unit || ''}</div>
        {withVat && <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-3)]" onClick={e => e.stopPropagation()}>
          <span>VAT %</span>
          <input type="number" inputMode="decimal" min={0} max={100} step="0.01" aria-label={`VAT % of ${l.product_name}`} placeholder="0"
            className="pos-cell-input" style={{ width: 64, textAlign: 'right' }} value={l.taxRate === 0 ? '' : l.taxRate}
            onChange={e => patchRow(l._id, { taxRate: e.target.value === '' ? 0 : Number(e.target.value), taxEdited: true })} />
          <span className="text-[var(--text-4)]">included in the rate</span>
        </label>}
        {sel?.expired && <div className="text-[11px] text-amber-600">This batch has expired ({sel.expiry_date}).</div>}
        {problem && problem !== 'Loading batches…' && <div className="text-[11px] text-red-600" role="alert">{problem}</div>}
      </>
    )
  }

  const sheetRow = sheetRowId != null ? rows.find(r => r._id === sheetRowId) : undefined
  const closeSheet = () => { setSheetRowId(null); focusSearch() }
  const addFromButton = () => {
    const last = rowsRef.current[rowsRef.current.length - 1]
    const row = last && !last.product_id ? last : blankRow()
    if (row !== last) changeRows(rs => [...rs, row])
    setSheetRowId(row._id); setTimeout(() => sheetProductRef.current?.focus(), 80)
  }
  const numberValue = (v: number | string) => (v === 0 ? '' : v)
  const numberInput = (v: string) => (v === '' ? 0 : Number(v))

  if (!active) return null
  return (
    <div className="space-y-4 pos-txn-screen">
      {!isOnline && <Alert type="warning" message={<span className="flex items-center gap-2"><WifiOff size={14} /> You are offline. A return is validated and posted on the server, so it can only be saved while you are online.</span>} />}
      <Alert type="info" message={<span className="flex items-start gap-2"><Info size={14} className="mt-0.5 flex-shrink-0" /><span><b>Direct return — no original invoice.</b> The return updates stock and the customer’s account. It is not linked to an invoice, so no invoice’s due amount changes. {savedDraftId ? <b>Editing a saved draft.</b> : null}</span></span>} />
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
                  <div className="pos-customer-summary-name">{customer?.name || ''}</div>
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
                <div className="flex gap-2 items-stretch pos-cf-party-row"><CustomerPicker variant="pos" id="pos-customer-select" value={customer} onChange={c => { setCustomer(c); if (c) { setCustomerOpen(false); setDraftNeedsCustomer(false) } }} /></div>
                {draftNeedsCustomer && <div className="text-xs text-amber-600 mt-1.5" role="alert">This draft has no customer. Select one before saving or posting.</div>}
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
            <UnifiedProductInput ref={inputRef} context="sales" autoFocus onProductResolved={handleProductResolved}
              onNotFound={handleNotFound} onAccountMismatch={handleMismatch} placeholder={phone ? 'Scan or search product…' : undefined} />
            <div className="pos-kbd-hints flex items-center gap-3 text-xs text-[var(--text-4)]" title="F2 Product · F3 Customer · F4 Batch · F5 New Product · F9 Save draft · F12 Review & post">
              <span className="flex items-center gap-1"><Kbd>F2</Kbd> Product</span>
              <span className="flex items-center gap-1"><Kbd>F9</Kbd> Draft</span>
              <span className="flex items-center gap-1"><Kbd>F12</Kbd> Post</span>
              <span className="flex items-center gap-1"><Kbd>↵</Kbd> Add row</span>
              <span className="flex items-center gap-1"><Kbd>Tab</Kbd> Next field</span>
            </div>
          </div>
        </div>

        {!phone ? (
          // the Sales CSS hides `.pos-desktop-only` at ≤768px, so 768 itself (portrait iPad) must not carry it
          <div className={`dr-items${vw > 768 ? ' pos-table-wrap pos-desktop-only' : ''}`}>
            <InvoiceRowsTable
              ref={tableRef}
              rows={rows}
              products={products}
              onChange={handleTableChange}
              onProductsChange={keepProducts}
              showDiscount
              showVat
              freeQty
              labelInputs
              renderBatch={r => <>{batchSelect(r as ReturnRow, 'pos-cell-input')}{newBatchNoInput(r as ReturnRow, 'pos-cell-input')}</>}
              renderExpiry={r => expiryControl(r as ReturnRow, 'pos-cell-input')}
              renderRowNote={r => rowNote(r as ReturnRow, false)}
              flashRowId={flashRowId}
              autoScrollToSelected
            />
          </div>
        ) : (
          <div className="pmic-table pmic-table--summary" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {rows.map(l => (
              <div key={l._id} data-testid="direct-line" className="pmic-row2 pmic-row2--summary" role="button" tabIndex={0} onClick={() => setSheetRowId(l._id)}
                onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setSheetRowId(l._id) } }}>
                <div className="pmic-row2-product">
                  <span className={`pmic-sum-name${l.product_id ? '' : ' pmic-sum-name--empty'}`}>{l.product_name || 'Select product…'}</span>
                  {l.product_id && <span className="pmic-sum-cc">CC% {l.cc_pct || 0}{Number(l.discount_pct) > 0 ? ` · Disc ${l.discount_pct}%` : ''}</span>}
                  {lineProblem(l) && lineProblem(l) !== 'Loading batches…' && <span className="text-[10.5px] text-red-600">{lineProblem(l)}</span>}
                </div>
                <button type="button" className="pmic-row2-remove" onClick={e => { e.stopPropagation(); removeRow(l._id) }} aria-label={`Remove ${l.product_name || 'item'}`}><Trash2 size={14} /></button>
                <div className="pmic-sum-metrics">
                  <div className="pmic-sum-m"><span>Qty</span><b>{l.qty || 0}</b></div>
                  <div className="pmic-sum-m"><span>Bonus</span><b>{l.bonus || 0}</b></div>
                  <div className="pmic-sum-m"><span>Rate</span><b>{l.rate || 0}</b></div>
                  <div className="pmic-sum-m pmic-sum-m--amount"><span>Amount</span><b>{fmt(l.amount)}</b></div>
                </div>
              </div>
            ))}
            <button type="button" className="pmic-add-btn" onClick={addFromButton}><Plus size={15} /> Add Product</button>
          </div>
        )}

        {sheetRow && phone && (
          <MobileProductSheet open title={sheetRow.product_name || 'Add Product'} onClose={closeSheet}>
            <div className="mps-field"><span className="mps-label">Product</span>
              <ProductSearchCell ref={sheetProductRef} value={sheetRow.product_id} products={products} onChange={p => setRowProduct(sheetRow._id, p)} onCreated={rememberProduct} /></div>
            <div className="mps-field"><span className="mps-label">Batch</span>{batchSelect(sheetRow, 'mps-input')}{newBatchNoInput(sheetRow, 'mps-input')}</div>
            <div className="mps-field"><span className="mps-label">Expiry</span>{expiryControl(sheetRow, 'mps-input')}</div>
            <div className="mps-grid">
              <label className="mps-field"><span className="mps-label">Qty</span>
                <QtyGate value={numberValue(sheetRow.qty)} label={`Quantity of ${sheetRow.product_name}`} className="mps-input" onChange={v => patchRow(sheetRow._id, { qty: v === '' ? 0 : v })} /></label>
              <label className="mps-field"><span className="mps-label">Bonus</span>
                <input type="number" inputMode="numeric" min={0} aria-label={`Bonus of ${sheetRow.product_name}`} className="mps-input" placeholder="0" value={numberValue(sheetRow.bonus)} onChange={e => patchRow(sheetRow._id, { bonus: numberInput(e.target.value) })} /></label>
              <label className="mps-field"><span className="mps-label">Rate</span>
                <input type="number" inputMode="decimal" min={0} step="0.01" aria-label={`Rate of ${sheetRow.product_name}`} className="mps-input" placeholder="0.00" value={numberValue(sheetRow.rate)} onChange={e => { if (!exceedsMaxSaleRate(e.target.value)) patchRow(sheetRow._id, { rate: numberInput(e.target.value) }) }} /></label>
              <label className="mps-field"><span className="mps-label">Disc %</span>
                <input type="number" inputMode="decimal" min={0} max={100} aria-label={`Discount of ${sheetRow.product_name}`} className="mps-input" placeholder="0" value={numberValue(sheetRow.discount_pct)} onChange={e => patchRow(sheetRow._id, { discount_pct: numberInput(e.target.value) })} /></label>
              <label className="mps-field"><span className="mps-label">C.C %</span>
                <input type="number" inputMode="decimal" min={0} step="0.01" aria-label={`C.C % of ${sheetRow.product_name}`} className="mps-input" placeholder="0" value={numberValue(sheetRow.cc_pct)} onChange={e => patchRow(sheetRow._id, { cc_pct: numberInput(e.target.value) })} /></label>
            </div>
            {rowNote(sheetRow)}
            <div className="mps-amount"><span className="mps-label">Amount</span><strong>{fmt(sheetRow.amount)}</strong></div>
          </MobileProductSheet>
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
                {(['adjust', 'cash_refund', 'bank_refund'] as Settlement[]).map(k => (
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
              {isRefund ? (
                <>
                  <label className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] block" htmlFor="dr-refund">Refund amount</label>
                  <input id="dr-refund" inputMode="decimal" className={`erp-input pmic-billing-input text-right ${refundBad ? 'border-red-500' : ''}`} placeholder={netCredit ? String(netCredit) : '0.00'} value={refundAmt} onChange={e => setRefundAmt(e.target.value)} />
                  {refundBad && <div className="text-xs text-red-600">Refund must be more than 0 and at most the credit value.</div>}
                  <div className="text-xs text-[var(--text-3)]">The rest stays as credit on the customer's account. The server also checks the customer is actually owed this much.</div>
                </>
              ) : (
                <div className="text-xs text-[var(--text-3)]">The credit is added to the customer’s account. No money moves.</div>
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

      <ProductNotFoundDialog code={notFoundCode} onClose={closeLookupDialog} />
      <ProductNotFoundDialog code={mismatchMsg} onClose={closeLookupDialog} title="QR Code Not Valid Here" message={mismatchMsg ?? undefined} />

      <Modal open={confirmOpen} onClose={() => setConfirmOpen(false)} title="Post this direct return?" size="sm"
        footer={<><Button variant="secondary" onClick={() => setConfirmOpen(false)}>Back</Button><Button variant="primary" onClick={post} disabled={saving}>Post Return</Button></>}>
        <div className="text-sm space-y-2">
          <div>{lines.length} product line{lines.length === 1 ? '' : 's'} will be <b>added back to stock</b> and <b>{fmt(netCredit)}</b> credited to <b>{customer?.name}</b>.</div>
          <div className="text-xs text-[var(--text-3)]">{NO_INVOICE_TEXT}. Settlement: <b>{SETTLE_LABEL[settlement]}</b>{isRefund ? ` — ${fmt(refundValue)} paid out` : ''}. A posted return cannot be edited; it can be cancelled later if stock has not been sold.</div>
        </div>
      </Modal>
    </div>
  )
}

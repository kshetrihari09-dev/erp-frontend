/**
 * SalesPage.tsx — Responsive redesign.
 *
 * DESKTOP (≥769px): Every div, className, prop and layout is identical to the
 *   original. Zero visual difference for desktop users.
 *
 * MOBILE (≤768px): Mobile-only elements (total bar, product cards, sticky
 *   action bar) are toggled purely by CSS classes defined in globals.css.
 *   No JS breakpoint detection. No inline style overrides.
 *
 * Business logic, calculations, API calls, validation — 100% unchanged.
 */

import FiscalYearHint, { useFiscalYearCheck } from '@/components/forms/FiscalYearHint'
import { usePermission } from '@/hooks/usePermission'
import { DateRangeFilter } from '@/components/ui/DateRangePopup'
import { useState, useEffect, useCallback, useRef } from 'react'
import UnifiedProductInput, { type UnifiedProductInputHandle } from '@/components/forms/UnifiedProductInput'
import ProductNotFoundDialog from '@/components/scanner/ProductNotFoundDialog'
import { playSuccessBeep, playErrorBeep } from '@/utils/beep'
import { useForm } from 'react-hook-form'
import { useNavigate } from 'react-router-dom'
import {
  Printer, FilePlus, List, FileText, ShoppingCart,
  CalendarDays, CreditCard, User, MapPin, Hash, Home,
  Phone as PhoneIcon, ChevronDown, AlertCircle,
  CheckCircle2, RotateCcw, Save, Plus, UserPlus,
  ArrowLeft, HelpCircle, Trash2, XCircle, Lock,
} from 'lucide-react'
import { salesAPI, partiesAPI, productsAPI } from '@/services/api'
import { generateClientTxnId } from '@/offline/idGen'
import { useOffline } from '@/offline/OfflineProvider'
import { isNetworkError } from '@/offline/syncEngine'
import { getAllProductsOffline, toProduct as toOfflineProduct } from '@/offline/productLookup'
import useAuthStore from '@/store/authStore'
import { CreditRiskBillingCheck } from '@/modules/creditRisk/CreditRiskBillingCheck'
import useUIStore from '@/store/uiStore'
import {
  Button, Tabs, Modal, Badge, Pagination,
  SkeletonRows, Empty, SearchInput, ConfirmDialog, Kbd, Alert,
} from '@/components/ui'
import TransactionSuccessAlert, { type TransactionSuccessInfo } from '@/components/shared/TransactionSuccessAlert'
import InvoiceRowsTable, { newRow, exceedsMaxSaleRate, type InvoiceRow, type InvoiceRowsTableHandle } from '@/components/forms/InvoiceRowsTable'
import ProductSearchCell, { type ProductSearchCellHandle } from '@/components/forms/ProductSearchCell'
import MobileProductSheet, { SheetBatchField } from '@/components/forms/MobileProductSheet'
import BatchSelect from '@/components/forms/BatchSelect'
import QtyGate from '@/components/forms/QtyGate'
import QuickAddPartyModal from '@/components/forms/QuickAddPartyModal'
import CustomerSelect from '@/components/forms/CustomerSelect'
import type { PrintExtra } from '@/components/print/InvoiceTemplate'
import { fmt, calcRowAmount, productCcPct } from '@/utils'
import { formatDisplayDate } from '@/utils/dateSystem'
import DateSystemInput from '@/components/shared/DateSystemInput'
import DiscountReviewModal from '@/components/forms/discount/DiscountReviewModal'
import {
  computeItemDiscounts, computeTotals, emptyDiscount, validRows as validDiscountRows,
  derivePrintDiscount, grossItemAmount,
  type DiscountScope, type DiscountEntry,
} from '@/components/forms/discount/discountUtils'
import { PrintPreviewModal } from '@/components/print'
import type { PrintData } from '@/components/print'
import { balanceFieldsFromSale } from '@/components/print/saleBalances'
import AutoCloudBackup from '@/components/cloudStorage/AutoCloudBackup'
import { PAYMENT_MODES, PATHS } from '@/constants'
import type { Product, Party, Sale } from '@/types'
import PostingStatusBadge from '@/components/PostingStatusBadge'
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts'
import { DATE_RANGE_ATTR, DATE_RANGE_KEY_LABEL, pickTrigger } from '@/utils/dateRangeShortcut'
import { getSaleLock, friendlyProtectionError } from './salesProtection'
import { parseHandoff } from '../retail/retailBasket'
import { useSensitiveConfirm } from '@/modules/settings/hooks/useSensitiveConfirm'
import UpdatePartyModal from './UpdatePartyModal'

const LIMIT = 20

/* ── Flash — now the same Alert/TransactionSuccessAlert used by Purchase ──
 * (see PurchasePage.tsx). The bespoke local component that used to live
 * here has been removed so both pages share one implementation instead of
 * duplicating the success/error banner markup. */
type Flash =
  | { type: 'danger';  msg:  string }
  | { type: 'info';    msg:  string }
  | { type: 'success'; info: TransactionSuccessInfo }

/* ── FieldLabel — IDENTICAL to original ─────────────────────────────────── */
function FieldLabel({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-3)] uppercase tracking-wider mb-1.5">
      <span className="text-[var(--text-4)]">{icon}</span>
      {children}
    </label>
  )
}

/* ── Auto-scroll a focused field into view on mobile ─────────────────────
   The Android on-screen keyboard resizes the viewport AFTER layout, so a
   scrollIntoView called synchronously on focus often runs before the
   keyboard has finished animating in and undershoots. A short delay lets
   it settle first. Attached once per product card via onFocusCapture
   (capture phase — React's focus events don't bubble in the DOM sense,
   but do fire during capture), so it applies to every input inside
   (product search, C.C %, Bonus, Rate, Qty) without wiring it onto each
   one individually. Desktop/tablet never trigger this in practice (no
   on-screen keyboard to cover anything), so it's harmless there too. */
function scrollFocusedIntoView(e: React.FocusEvent<HTMLElement>) {
  const el = e.target
  setTimeout(() => { el.scrollIntoView({ behavior: 'smooth', block: 'center' }) }, 300)
}

/* ── SummaryRow — IDENTICAL to original ─────────────────────────────────── */
function SummaryRow({
  label, value, highlight = false, muted = false, large = false,
}: {
  label: string; value: string; highlight?: boolean; muted?: boolean; large?: boolean
}) {
  return (
    <div className={`flex items-center justify-between py-2 ${highlight ? 'border-t-2 border-[var(--border)] mt-1 pt-3' : ''}`}>
      <span className={`text-xs font-semibold uppercase tracking-wide ${muted ? 'text-[var(--text-4)]' : 'text-[var(--text-3)]'}`}>
        {label}
      </span>
      <span className={`font-bold tabular-nums ${large ? 'text-xl text-brand' : highlight ? 'text-base text-brand' : 'text-sm text-[var(--text)]'}`}>
        {value}
      </span>
    </div>
  )
}

/* ═══════════════════════════════════════════════════════════════════════════
   MAIN PAGE
═══════════════════════════════════════════════════════════════════════════ */
export default function SalesPage() {
  const { success, error, info, theme, dateMode } = useUIStore()
  const [tab, setTab] = useState('new')

  const [customers, setCustomers] = useState<Party[]>([])
  const [products,  setProducts]  = useState<Product[]>([])

  const [sales,   setSales]   = useState<Sale[]>([])
  const [total,   setTotal]   = useState(0)
  const [page,    setPage]    = useState(1)
  const [search,  setSearch]  = useState('')
  // List date range (AD, inclusive). '' / '' = no date filter. Sent to the list API as date_from / date_to.
  const [dFrom, setDFrom] = useState('')
  const [dTo,   setDTo]   = useState('')
  const [loading, setLoading] = useState(false)

  const [rows,        setRows]        = useState<InvoiceRow[]>([newRow()])
  const tableRef = useRef<InvoiceRowsTableHandle>(null)
  const [saving,      setSaving]      = useState(false)
  const [flash,       setFlash]       = useState<Flash | null>(null)
  const [lastInvDate, setLastInvDate] = useState<string | null>(null)
  const [printData,   setPrintData]   = useState<PrintData | null>(null)
  const [detailId,    setDetailId]    = useState<string | null>(null)
  const [detail,      setDetail]      = useState<Sale | null>(null)
  // Offline-first billing (see src/offline/) — isOnline gates whether
  // onSubmit even attempts the network call at all; enqueueOfflineSale is
  // the fallback path when it can't reach the server. See onSubmit below.
  const { isOnline, enqueueOfflineSale } = useOffline()
  const companyId = useAuthStore(s => s.company?.id)
  const user      = useAuthStore(s => s.user)
  const hasRole   = useAuthStore(s => s.hasRole)
  // Update Party is a ledger-affecting edit (see routes/sales.js PUT
  // /:id/party) — same trust bar as editing a posted voucher, so it's
  // gated by the same permission the Vouchers/Receipts tabs already use.
  const canUpdateParty = hasRole(['owner', 'admin']) || !!user?.can_reverse_entries
  const { runWithConfirm, dialog: sensitiveConfirmDialog } = useSensitiveConfirm()
  const [tender,      setTender]      = useState<number | ''>('')

  // Phone-width detection (same window-width + resize-listener pattern
  // used by BatchSelectionPopup.tsx / usePrintResponsive.ts elsewhere in
  // this project, same 767px cutoff the CSS in globals.css now uses for
  // "genuine phone" vs. tablet/desktop) — the ONLY thing this drives is
  // which placeholder string gets passed to the barcode input below
  // (BarcodeScanInput itself renders identically either way, and is a
  // single shared element for every breakpoint, so a CSS-only swap of its
  // placeholder text isn't possible). Nothing else about the page's
  // rendering, layout, or logic depends on this.
  const [barcodeInputWidth, setBarcodeInputWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280))
  useEffect(() => {
    const onResize = () => setBarcodeInputWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    window.addEventListener('orientationchange', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('orientationchange', onResize)
    }
  }, [])
  const isPhoneWidth = barcodeInputWidth <= 767

  // Mobile accordion states (ignored on desktop — CSS keeps bodies visible)
  const [customerOpen, setCustomerOpen] = useState(true)
  const [billingOpen,  setBillingOpen]  = useState(true)

  // ── Mobile/tablet two-step billing flow (UI-only — see globals.css
  // ".pos-step1-only"/".pos-step2-only"/".pos-mt-hide" rules scoped under
  // .sales-two-step). Desktop ignores this entirely: both steps' markup
  // renders unconditionally there via CSS, exactly like before this
  // change. `mobileStep` never gates any calculation, validation, or the
  // posting call itself — it only decides which already-existing block
  // of JSX is visible at phone/tablet widths (≤1024px). Not persisted:
  // navigating away and back (or a hard refresh) always starts at Step 1.
  const [mobileStep, setMobileStep] = useState<1 | 2>(1)

  const [confirmCancel, setConfirmCancel] = useState<string | null>(null)
  // Cancel-invoice dialog: the invoice is cancelled by an automatic Sales Return, so the dialog collects a reason, stays open
  // until the server has COMMITTED, and then shows the generated Sales Return number (never a success before that).
  const navigate = useNavigate()
  const [cancelReason, setCancelReason] = useState('')
  const [cancelBusy, setCancelBusy] = useState(false)
  const [cancelErr, setCancelErr] = useState('')
  const [cancelTxn, setCancelTxn] = useState('')
  const [cancelResult, setCancelResult] = useState<null | { invoice_no: string; status: string; sales_return_no: string; net_credit: number; replay?: boolean }>(null)
  const { can } = usePermission()   // hides controls the user may not use; the API enforces the same permissions
  // Sale currently open in the "Update Party" modal — null means closed.
  const [updatePartySale, setUpdatePartySale] = useState<Sale | null>(null)

  // "Are you sure you want to create this sale?" — same confirm-before-post
  // pattern PurchasePage uses (see its confirmCreate state / ConfirmDialog).
  const [confirmPost, setConfirmPost] = useState(false)
  const [showNewCustomer, setShowNewCustomer] = useState(false)

  // ── Discount Review workflow ────────────────────────────────────────────
  // Next (F12) opens the review popup; the popup's own Post Invoice button
  // is what actually posts (see onSubmit below). Only one scope is active
  // at a time — see handleDiscountScopeChange for the "clear on switch" rule.
  const [discountScope,     setDiscountScope]     = useState<DiscountScope>('invoice')
  const [invoiceDiscount,   setInvoiceDiscount]   = useState<DiscountEntry>(emptyDiscount())
  const [companyDiscounts,  setCompanyDiscounts]  = useState<Record<string, DiscountEntry>>({})
  const [productDiscounts,  setProductDiscounts]  = useState<Record<number, DiscountEntry>>({})
  const [discountModalOpen, setDiscountModalOpen] = useState(false)

  // ── Unified product entry (UnifiedProductInput) ─────────────────────────
  // Single resolution point for every way a product can enter this
  // invoice — hardware scanner, manual barcode/code entry, name/code/SKU
  // search pick, camera barcode scan, camera QR scan. All five used to
  // funnel through two nearly-identical copies of this same dedupe/add
  // logic (handleBarcodeProduct for the hardware-scanner field,
  // handleScanResult for the camera flow); UnifiedProductInput now
  // resolves a Product by whichever method the user used and hands it
  // here just once, so there's exactly one place this logic lives.
  //
  // Batch is intentionally left blank here: BatchSelect (rendered once
  // this row mounts) picks up the fresh product_id and runs its own
  // auto-select/auto-open logic — a resolved product goes through the
  // exact same batch popup no matter how it was found, so nothing ever
  // silently locks in a batch the user didn't confirm.
  const unifiedInputRef = useRef<UnifiedProductInputHandle>(null)
  const [notFoundCode, setNotFoundCode] = useState<string | null>(null)
  const [accountMismatchMsg, setAccountMismatchMsg] = useState<string | null>(null)
  const [flashRowId,   setFlashRowId]   = useState<number | undefined>(undefined)
  const flashTimerRef  = useRef<ReturnType<typeof setTimeout> | null>(null)

  function flashRow(id: number) {
    setFlashRowId(id)
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
    flashTimerRef.current = setTimeout(() => setFlashRowId(undefined), 600)
  }

  // Auto-focus the unified field the moment the Sale page mounts — the
  // cashier should never have to click it before the very first scan.
  useEffect(() => {
    unifiedInputRef.current?.focus()
    return () => { if (flashTimerRef.current) clearTimeout(flashTimerRef.current) }
  }, [])

  // ── Retail Sale hand-off ────────────────────────────────────────────────
  // The Retail Sale page (blister cutting) puts its basket in sessionStorage and
  // navigates here. We turn it into ordinary invoice rows — loose tablets as a
  // fraction of a strip — and nothing else: no save, no posting. Batch picking,
  // customer, payment, discount and Save all run through this page's normal flow.
  // The key is removed as soon as it is read, so it can never apply twice.
  useEffect(() => {
    let raw: string | null = null
    try {
      raw = sessionStorage.getItem('retailSaleHandoff')
      sessionStorage.removeItem('retailSaleHandoff')
    } catch { return }
    if (!raw) return
    try {
      // nothing in browser storage is trusted: parseHandoff checks age, size, every product and every number
      const items = parseHandoff(raw)
      if (!items.length) return
      const built: InvoiceRow[] = items
        .map(it => {
          const row: InvoiceRow = { ...newRow(), _scanned: true }
          row.product_id   = it.product.id
          row.product_name = it.product.name
          row.qty          = it.qty
          row.rate         = it.rate
          row.cc_pct       = productCcPct(it.product)
          const { amount, cc_amount } = calcRowAmount({ qty: row.qty, rate: Number(row.rate), bonus: 0, discount_pct: 0, cc_pct: Number(row.cc_pct) || 0 })
          row.amount = amount
          row.cc_amount = cc_amount
          return row
        })
      if (!built.length) return
      setRows(prev => {
        const last = prev[prev.length - 1]
        return [...((last && !last.product_id) ? prev.slice(0, -1) : prev), ...built]
      })
      setProducts(prev => [...prev, ...items.map(i => i.product).filter(p => p?.id && !prev.some(x => x.id === p.id))])
      info('Loaded from Retail Sale', `${built.length} item${built.length > 1 ? 's' : ''} added. Choose batches and confirm as usual.`)
    } catch { /* malformed hand-off: ignore, invoice stays as it was */ }
  }, [])

  // ── Phone-only product sheet (≤767px) ───────────────────────────────────
  // The compact mobile row only SUMMARISES an item; its existing fields (Product, Qty,
  // Bonus, Rate, CC%) are edited in one reusable bottom sheet bound live to that very
  // row — so editing updates the row in place (never a duplicate) and every figure is
  // still calculated by the same calcRowAmount call as the inline fields were.
  // Desktop/tablet never render the sheet or the summary row (isPhoneWidth gate).
  const [sheetRowId, setSheetRowId] = useState<number | null>(null)
  const sheetIdx = sheetRowId == null ? -1 : rows.findIndex(r => r._id === sheetRowId)
  const sheetProductRef = useRef<ProductSearchCellHandle>(null)

  const updateRowAt = (idx: number, patch: Partial<InvoiceRow>) =>
    setRows(prev => prev.map((r, i) => i === idx ? { ...r, ...patch } : r))

  const recalcRow = (row: InvoiceRow, o: Partial<{ qty: number; rate: number; bonus: number; cc_pct: number }>) =>
    calcRowAmount({
      qty:          Number(o.qty   ?? row.qty),
      rate:         Number(o.rate  ?? row.rate),
      bonus:        Number(o.bonus ?? row.bonus) || 0,
      discount_pct: Number(row.discount_pct) || 0,
      cc_pct:       Number(o.cc_pct ?? row.cc_pct) || 0,
    })

  // A product picked inside a row (mobile card / sheet). CC% comes from the NEW product;
  // batch_no / batch_id / expiry are cleared because they belonged to whatever product was
  // there before — leaving the old batch_id behind would post the wrong batch.
  const applyProductToRow = (idx: number, p: Product) => {
    const row = rows[idx]
    if (!row) return
    const cc_pct = productCcPct(p)
    const { amount, cc_amount } = recalcRow(row, { rate: Number(p.sales_rate), cc_pct })
    updateRowAt(idx, { product_id: p.id, product_name: p.name, rate: p.sales_rate, cc_pct, amount, cc_amount, batch_no: '', batch_id: undefined, expiry: '' })
    setProducts(prev => prev.some(x => x.id === p.id) ? prev : [...prev, p])
  }

  const closeSheet = () => {
    setSheetRowId(null)
    requestAnimationFrame(() => unifiedInputRef.current?.focusSilently())
  }

  // Blank row → put the cursor in the sheet's Product field.
  useEffect(() => {
    if (sheetIdx < 0 || rows[sheetIdx]?.product_id) return
    const t = setTimeout(() => sheetProductRef.current?.focus(), 80)
    return () => clearTimeout(t)
  }, [sheetRowId]) // eslint-disable-line react-hooks/exhaustive-deps

  // A batch just got picked while the sheet is open → continue at Qty (the mobile card has
  // no inline Qty for BatchSelect's own focus hop to find).
  const sheetBatchNo = sheetIdx >= 0 ? rows[sheetIdx]?.batch_no : undefined
  const prevSheetBatch = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (sheetRowId == null) { prevSheetBatch.current = undefined; return }
    const prev = prevSheetBatch.current
    prevSheetBatch.current = sheetBatchNo
    if (prev !== undefined && sheetBatchNo && sheetBatchNo !== prev) {
      requestAnimationFrame(() => {
        const q = document.querySelector<HTMLInputElement>('.mps-sheet .pos-qty-input')
        if (q && !q.disabled) { q.focus(); q.select?.() }
      })
    }
  }, [sheetRowId, sheetBatchNo])

  const handleProductSelected = useCallback((p: Product) => {
    playSuccessBeep()

    // Already on the invoice? Increase quantity instead of adding a
    // duplicate row — "qty > 0" excludes the still-blank placeholder row
    // a fresh invoice always starts with. Reads `rows` from this render's
    // closure (this callback is recreated each time `rows` changes, so
    // it's never stale) rather than a functional setRows updater, so the
    // side effects below (flashRow/focus) can run as plain effects after
    // the state update instead of living inside the updater itself.
    const existingIdx = rows.findIndex(r => r.product_id === p.id && Number(r.qty) > 0)

    if (existingIdx !== -1) {
      const next = rows.map((r, i) => {
        if (i !== existingIdx) return r
        const qty = Number(r.qty || 0) + 1
        const { amount, cc_amount } = calcRowAmount({
          qty, rate: Number(r.rate), bonus: Number(r.bonus) || 0,
          discount_pct: Number(r.discount_pct) || 0, cc_pct: Number(r.cc_pct) || 0,
        })
        return { ...r, qty, amount, cc_amount }
      })
      setRows(next)
      setProducts(prev => prev.some(x => x.id === p.id) ? prev : [...prev, p])
      flashRow(next[existingIdx]._id)
      // Existing row already has its batch resolved — nothing further to
      // wait on, so return focus to the entry field right away. Silent
      // on touch devices — see UnifiedProductInputHandle.focusSilently's
      // doc comment — since this fires automatically after every re-scan
      // of an already-added product, with no tap from the user at all.
      requestAnimationFrame(() => unifiedInputRef.current?.focusSilently())
      return
    }

    // New product — add a row flagged `_scanned` so BatchSelect knows to
    // auto-pick a single batch (or show the popup for 2+) and to hand
    // focus back to the entry field once resolved, instead of to Qty
    // (see BatchSelect.tsx / InvoiceRowsTable.tsx). Applies equally
    // whether this product came from a scan or a typed search pick —
    // either way it just resolved for the first time on this invoice.
    const row: InvoiceRow = { ...newRow(), _scanned: true }
    row.product_id   = p.id
    row.product_name = p.name
    row.rate         = p.sales_rate
    row.cc_pct       = productCcPct(p)
    const { amount, cc_amount } = calcRowAmount({
      qty: row.qty, rate: Number(row.rate), bonus: 0,
      discount_pct: 0, cc_pct: Number(row.cc_pct) || 0,
    })
    row.amount = amount
    row.cc_amount = cc_amount

    const last = rows[rows.length - 1]
    const next = (last && !last.product_id) ? [...rows.slice(0, -1), row] : [...rows, row]
    setRows(next)
    setProducts(prev => prev.some(x => x.id === p.id) ? prev : [...prev, p])

    flashRow(row._id)
    // Baseline refocus: covers the "0 batches" case, where BatchSelect
    // never opens a popup or calls onAutoResolved at all. For the 1- or
    // 2+-batch cases, BatchSelect's own popup (which auto-focuses itself)
    // or its onAutoResolved callback takes over a moment later — see
    // BatchSelect.tsx. Silent on touch devices for the same reason as
    // the existing-row branch above — this also fires with no user tap.
    requestAnimationFrame(() => unifiedInputRef.current?.focusSilently())
  }, [rows])

  const handleProductNotFound = useCallback((code: string) => {
    playErrorBeep()
    setNotFoundCode(code)
  }, [])

  // Distinct from handleProductNotFound: this is a deliberate block (QR
  // printed under a different account), not a missing product, so it
  // gets its own dialog with a plain message instead of "no product
  // matches this code: <raw JSON>".
  const handleAccountMismatch = useCallback((message: string) => {
    playErrorBeep()
    setAccountMismatchMsg(message)
  }, [])

  function closeAccountMismatchDialog() {
    setAccountMismatchMsg(null)
    requestAnimationFrame(() => unifiedInputRef.current?.focus())
  }

  function closeNotFoundDialog() {
    setNotFoundCode(null)
    // "Product Not Found dialog closes" -> focus the entry field automatically.
    requestAnimationFrame(() => unifiedInputRef.current?.focus())
  }

  const { register, handleSubmit, reset, watch, setValue } = useForm({
    defaultValues: {
      customer_id: '', date: new Date().toISOString().split('T')[0],
      payment_mode: '', notes: '',
    },
  })

  useEffect(() => {
    partiesAPI.customers({ limit: 500 }).then(r => setCustomers(r.data.data || [])).catch(() => {})

    // Products for the Sale page's picker (ProductSearchCell) and manual
    // search: online, exactly as before (GET /products, capped at 500) —
    // completely unchanged. Offline (page opened with no connection, or
    // the request fails mid-flight), or the moment connectivity comes
    // back, fall back to / refresh from the same IndexedDB catalog cache
    // catalogSync.ts already keeps populated — no mock data, no new
    // store, just the existing offline product cache mapped to the same
    // `Product` shape the online list already uses.
    if (!isOnline) {
      if (companyId) {
        getAllProductsOffline(companyId).then(rows => setProducts(rows.map(toOfflineProduct))).catch(() => {})
      }
      return
    }
    productsAPI.list({ limit: 500 }).then(r => setProducts(r.data.data || [])).catch(async (err: any) => {
      if (isNetworkError(err) && companyId) {
        try {
          const rows = await getAllProductsOffline(companyId)
          setProducts(rows.map(toOfflineProduct))
        } catch { /* leave products as-is */ }
      }
    })
  }, [isOnline, companyId])

  const loadList = useCallback(async () => {
    setLoading(true)
    try {
      const r = await salesAPI.list({ page, limit: LIMIT, search: search || undefined, date_from: dFrom || undefined, date_to: dTo || undefined })
      setSales(r.data.data || [])
      setTotal(r.data.pagination?.total || 0)
    } catch (e: any) { error('Load failed', e.message) }
    finally { setLoading(false) }
  }, [page, search, dFrom, dTo])

  useEffect(() => { if (tab === 'list') loadList() }, [tab, loadList])

  // Leaving the New Sale tab closes every popup that belongs to it. Only popup visibility is reset here — the invoice
  // rows, customer, payment and discount entries are untouched, so unsaved billing data survives the round trip.
  // (The batch / product-history popups live inside the form and are unmounted with it; see BatchSelect's `handledPick`
  // for why they must not re-open when the form comes back.)
  useEffect(() => {
    if (tab === 'new') return
    setSheetRowId(null); setDiscountModalOpen(false); setConfirmPost(false); setShowNewCustomer(false)
    setNotFoundCode(null); setAccountMismatchMsg(null)
  }, [tab])

  useEffect(() => {
    if (!detailId) { setDetail(null); return }
    salesAPI.get(detailId).then(r => setDetail(r.data.data)).catch(() => setDetail(null))
  }, [detailId])

  useEffect(() => {
    salesAPI.list({ limit: 1, status: 'active' })
      .then(r => {
        const list = r.data?.data ?? []
        // date_ad comes back as a full ISO timestamp (e.g.
        // "2026-07-07T00:00:00.000Z"), but the date <input> and
        // `data.date` below are plain YYYY-MM-DD. Comparing those two
        // formats directly as strings both breaks same-day posting
        // (a 10-char date string is lexicographically "less than" a
        // longer ISO string sharing that same prefix) and shows the raw
        // timestamp in the error message. Slicing to the date part fixes
        // both.
        if (list.length && list[0].date_ad) setLastInvDate(String(list[0].date_ad).slice(0, 10))
      }).catch(() => {})
  }, [])

  // ── Calculations ─────────────────────────────────────────────────────
  const customerId       = watch('customer_id')
  // customer_id is now written by <CustomerSelect> via setValue; keep it registered with the form.
  useEffect(() => { register('customer_id') }, [register])

  // ── Extra details for the Pharma invoice layout (ignored by the standard layout) ──
  const mrpOf = (productId?: string) => {
    const p = products.find(x => x.id === productId)
    return p ? Number(p.mrp) || 0 : undefined
  }
  const unitOf = (productId?: string) => products.find(x => x.id === productId)?.unit || undefined
  const partyExtra = (partyId?: string, d?: any): PrintExtra => {
    const c = customers.find(x => x.id === partyId)
    return {
      partyCode:    c?.code,
      partyAddress: c?.address || d?.party_address || undefined,
      partyPhone:   c?.phone   || d?.party_phone   || undefined,
      partyPan:     c?.pan_no  || d?.party_pan     || undefined,
    }
  }
  const currentPayMode   = watch('payment_mode')
  const selectedCustomer = customers.find(c => c.id === customerId)
  const subtotal         = rows.reduce((s, r) => s + r.amount, 0)
  // CC (credit-card surcharge) total — each row already carries its own
  // computed cc_amount (see calcRowAmount above, used identically when
  // rows are built/edited); this just sums what's already there for the
  // new mobile Billing Summary's "CC Charge" row. Same figure the offline-
  // post path already computes as `ccTotal` inside handleSubmit, just
  // hoisted here so it's also available for on-screen display.
  const ccTotal           = rows.reduce((s, r) => s + (Number(r.cc_amount) || 0), 0)
  // Display-only count for the Step 1/Step 2 mobile footers ("2 items •
  // Rs. X") — just counts rows that already have a product on them,
  // nothing new computed.
  const itemCount        = rows.filter(r => r.product_id).length

  // Discount — resolved per the active scope (Invoice / Company / Product)
  // into a per-line discount_pct, exactly what gets posted to the backend.
  // See discountUtils.ts for the full rationale.
  const { totalDiscount: discountAmt } = computeItemDiscounts(
    rows, products, discountScope, invoiceDiscount, companyDiscounts, productDiscounts,
  )
  // ── Round Off — display only; the authoritative value is computed
  // server-side (same nearest-whole-number rule) and saved with the
  // invoice. Shown here so the on-screen Grand Total matches what gets
  // posted. When netTotal is already a whole number, roundOff is 0 and
  // grandTotal === netTotal — Grand Total only changes when a round off
  // is actually applied.
  const { roundOff, grandTotal } = computeTotals(rows, discountAmt)
  const change            = typeof tender === 'number' && tender > 0 ? Math.max(0, tender - grandTotal) : 0

  // Auto-collapse customer accordion + focus product search on mobile
  const prevCustId = useRef(customerId)
  useEffect(() => {
    if (prevCustId.current === '' && customerId !== '') {
      setCustomerOpen(false)
      setTimeout(() => document.querySelector<HTMLElement>('.psc-input,.psc-trigger')?.focus(), 350)
    }
    prevCustId.current = customerId
  }, [customerId])

  // ── onSubmit — now requires a customer to be selected before posting ────
  const onSubmit = handleSubmit(async (data) => {
    if (fyCheck.blocked) { error('Fiscal year', fyCheck.message || ''); return }   // re-validate on submit (server is authoritative)
    const validRows = rows.filter(r => r.product_id && Number(r.qty) > 0)
    if (!validRows.length) { setFlash({ type: 'danger', msg: 'Add at least one product' }); return }
    if (!data.customer_id) { setFlash({ type: 'danger', msg: 'Select a customer before posting the sale' }); setCustomerOpen(true); return }
    if (!data.payment_mode) { setFlash({ type: 'danger', msg: 'Please select a payment mode.' }); return }
    if (lastInvDate && data.date && data.date < lastInvDate) {
      setFlash({ type: 'danger', msg: `Date cannot be earlier than the previous invoice date (${formatDisplayDate(lastInvDate, dateMode)}).` })
      return
    }
    setSaving(true); setFlash(null)
    // Resolve the final per-line discount_pct from whichever scope is
    // active (Invoice / Company / Product) — see discountUtils.ts. Built
    // once, shared by both the online and offline paths below so the
    // exact same figures end up on the printed receipt either way.
    const { pctById } = computeItemDiscounts(
      rows, products, discountScope, invoiceDiscount, companyDiscounts, productDiscounts,
    )
    // ONE idempotency key per submit, used by the online attempt AND the offline queue. If the server commits but the response is
    // lost (timeout / dropped connection) the request is queued under the SAME key, so the later upload is replayed by the server
    // instead of creating a second invoice (a duplicate sale + a second stock deduction).
    const payload = {
      client_txn_id: generateClientTxnId(),
      party_id: data.customer_id || undefined,
      date_ad: data.date, payment_mode: data.payment_mode,
      notes: data.notes,
      items: validRows.map(r => ({
        product_id: r.product_id, product_name: r.product_name,
        batch_no: r.batch_no || undefined, batch_id: r.batch_id || undefined, expiry: r.expiry || undefined,
        qty: Number(r.qty), bonus: Number(r.bonus) || 0,
        rate: Number(r.rate), cc_pct: Number(r.cc_pct) || 0,
        amount: r.amount, cc_amount: r.cc_amount,
        discount_pct: pctById[r._id] || 0,
      })),
    }
    const resetFormAfterSave = () => {
      reset(); setRows([newRow()]); setTender('')
      setDiscountModalOpen(false)
      setDiscountScope('invoice'); setInvoiceDiscount(emptyDiscount())
      setCompanyDiscounts({}); setProductDiscounts({})
      setMobileStep(1) // back to Step 1 for the next bill (mobile/tablet only — no-op on desktop)
      requestAnimationFrame(() => unifiedInputRef.current?.focus())
    }

    // ── Online path ──────────────────────────────────────────────────────
    // Skipped entirely when the offline indicator already knows we're
    // offline (see useOffline() above) — no point waiting out a doomed
    // request before falling through to the queue.
    if (isOnline) {
      try {
        const res = await salesAPI.create(payload)
        const saved      = res.data.data
        // Prefer the server's saved items (already carrying the applied
        // discount_pct/amount) so the print preview matches exactly what was
        // posted; validRows is only a fallback for older/unexpected responses.
        const savedItems: any[] = Array.isArray(saved.items) && saved.items.length ? saved.items : validRows
        // `saved.subtotal` from the backend is the sum of already-discounted
        // item amounts (see routes/sales.js), not a pre-discount gross figure,
        // and the API doesn't return a discount total either. Recover both
        // for display from the actual saved item amounts — see
        // derivePrintDiscount in discountUtils.ts. This does not touch how
        // the discount/total were calculated or saved, only how the already-
        // applied discount is displayed on the printed invoice.
        const { grossSubtotal, discountAmt: printDiscount } = derivePrintDiscount(savedItems)
        setPrintData({
          voucherNo: saved.invoice_no, saleId: saved.id, type: 'SALE',
          date: saved.date_ad || saved.date_bs || data.date,
          paymentMode: saved.payment_mode,
          partyName: customers.find(c => c.id === data.customer_id)?.name,
          extra: { ...partyExtra(data.customer_id), issuedAt: saved.created_at || new Date().toISOString() },
          items: savedItems.map((it: any) => ({
            product_name: it.product_name, batch_no: it.batch_no, expiry: it.expiry,
            qty: Number(it.qty), bonus: Number(it.bonus) || 0, rate: Number(it.rate),
            discount_pct: Number(it.discount_pct) || 0, cc_pct: Number(it.cc_pct) || 0,
            cc_amount: Number(it.cc_amount) || 0, amount: grossItemAmount(it.qty, it.rate),
                      mrp: it.mrp != null ? Number(it.mrp) : mrpOf(it.product_id),
                      unit: it.unit || unitOf(it.product_id),
          })),
          subtotal: grossSubtotal, discountAmt: printDiscount, ccAmount: saved.cc_amount,
          roundOff: Number(saved.round_off) || 0,
          netTotal: saved.net_total, paidAmount: saved.paid_amount, dueAmount: saved.due_amount,
          ...balanceFieldsFromSale(saved),
        })
        // Success confirmation only fires here, after the backend has
        // actually confirmed the sale was saved (res.data.data above) —
        // same rule PurchasePage.tsx follows for its own success alert.
        setFlash({
          type: 'success',
          info: {
            voucherLabel: 'Invoice',
            voucherNo:    saved.invoice_no,
            partyLabel:   'Customer',
            partyName:    customers.find(c => c.id === data.customer_id)?.name,
            grandTotal:   Number(saved.net_total),
          },
        })
        resetFormAfterSave()
        setSaving(false)
        return
      } catch (e: any) {
        if (!isNetworkError(e)) {
          // A real response came back and the server rejected the sale
          // (validation, stock conflict, etc.) — surface it immediately
          // so the cashier can fix it now (pick a different batch, etc.)
          // rather than silently queuing something the server has
          // already told us it won't accept.
          setFlash({ type: 'danger', msg: e.message })
          setSaving(false)
          return
        }
        // Network error — connection genuinely dropped between the
        // indicator's last check and this request. Fall through to the
        // offline queue below exactly as if isOnline had already been
        // false.
      }
    }

    // ── Offline path (requirement #3) ───────────────────────────────────
    // Same payload, same validation already done above — just queued in
    // IndexedDB instead of posted directly. The server is still the only
    // thing that will ever actually deduct stock or post accounting
    // entries for this sale (requirement #7) — this only stores it for
    // syncEngine.ts to upload once the connection returns.
    try {
      const txn = await enqueueOfflineSale(payload, { amount: grandTotal, party_name: customers.find(c => c.id === data.customer_id)?.name, doc_date: data.date })
      const ccTotal = validRows.reduce((s, r) => s + (Number(r.cc_amount) || 0), 0)
      setPrintData({
        // txn.temp_ref ("OFFLINE-xxxxxx") — deliberately NOT invoice-
        // number-shaped, and offlinePending below makes sure the printed
        // copy itself says so too (requirement #9).
        voucherNo: txn.temp_ref, type: 'SALE',
        date: data.date, paymentMode: data.payment_mode,
        partyName: customers.find(c => c.id === data.customer_id)?.name,
        extra: partyExtra(data.customer_id),
        items: validRows.map(r => ({
          product_name: r.product_name, batch_no: r.batch_no, expiry: r.expiry,
          qty: Number(r.qty), bonus: Number(r.bonus) || 0, rate: Number(r.rate),
          discount_pct: pctById[r._id] || 0, cc_pct: Number(r.cc_pct) || 0,
          cc_amount: Number(r.cc_amount) || 0, amount: Number(r.amount),
          mrp: mrpOf(r.product_id),
          unit: unitOf(r.product_id),
        })),
        // Client-computed — the same figures already on screen (see
        // subtotal/discountAmt/roundOff/grandTotal above), since there's no
        // server response to read them from yet. Provisional until synced;
        // the server recomputes and owns the real numbers the moment it does.
        subtotal, discountAmt, ccAmount: ccTotal, roundOff, netTotal: grandTotal,
        // credit sales are NOT paid at the counter: the provisional copy must not claim they are
        paidAmount: data.payment_mode === 'credit' ? 0 : grandTotal, dueAmount: data.payment_mode === 'credit' ? grandTotal : 0,
        offlinePending: true,
      })
      setFlash({
        type: 'success',
        info: {
          voucherLabel: 'Offline Ref (Pending Sync)',
          voucherNo:    txn.temp_ref,
          partyLabel:   'Customer',
          partyName:    customers.find(c => c.id === data.customer_id)?.name,
          grandTotal,
        },
      })
      resetFormAfterSave()
    } catch (e: any) {
      // Couldn't even queue it locally — this is a real failure (e.g.
      // IndexedDB unavailable/full), not just "no network", so it's
      // surfaced rather than silently losing the sale.
      setFlash({ type: 'danger', msg: `Could not save sale: ${e.message}` })
    } finally {
      setSaving(false)
    }
  })

  function saveDraft() { setFlash({ type: 'info', msg: 'Draft saved locally.' }) }

  function clearForm() {
    reset({ customer_id: '', date: new Date().toISOString().split('T')[0], payment_mode: '', notes: '' })
    setRows([newRow()]); setTender(''); setFlash(null); setCustomerOpen(true)
    setDiscountModalOpen(false)
    setDiscountScope('invoice'); setInvoiceDiscount(emptyDiscount())
    setCompanyDiscounts({}); setProductDiscounts({})
    setMobileStep(1) // no-op on desktop
    requestAnimationFrame(() => unifiedInputRef.current?.focus())
  }

  /**
   * Update Party — submits from UpdatePartyModal. Goes through
   * runWithConfirm so a company that has turned on the "Sale Party Edit"
   * step-up (Settings → Users & Permissions → sensitive actions) gets the
   * PIN/password dialog automatically; when it's off (default) this just
   * calls straight through.
   */
  async function updateSaleParty(saleId: string, newPartyId: string) {
    try {
      await runWithConfirm(confirmPassword => salesAPI.updateParty(saleId, newPartyId, confirmPassword))
      success('Party updated successfully')
      setUpdatePartySale(null)
      // Keep filters/page position — just re-pull the current page/search,
      // same as any other list refresh on this page.
      loadList()
      // If the sale that was just edited is also open in the detail modal,
      // refresh it too so the new party shows up there immediately.
      if (detailId === saleId) {
        salesAPI.get(saleId).then(r => setDetail(r.data.data)).catch(() => {})
      }
    } catch (e: any) {
      if (e?.cancelled) return // step-up dialog dismissed — no error toast
      error('Could not update party', friendlyProtectionError(e))
    }
  }

  function openCancel(id: string) {
    setCancelReason(''); setCancelErr(''); setCancelResult(null); setCancelBusy(false)
    setCancelTxn(crypto.randomUUID())          // one key per dialog: a retry / double click can never create a second return
    setConfirmCancel(id)
  }
  function closeCancel() { if (!cancelBusy) setConfirmCancel(null) }
  async function cancelSale() {
    const id = confirmCancel
    if (!id || cancelBusy) return
    if (cancelReason.trim().length < 3) { setCancelErr('Enter a cancellation reason (at least 3 characters).'); return }
    setCancelBusy(true); setCancelErr('')
    try {
      const r = await salesAPI.cancel(id, { reason: cancelReason.trim(), client_txn_id: cancelTxn })
      setCancelResult((r.data as any)?.data)        // shown only after the backend transaction has committed
      loadList()
      if (detailId === id) salesAPI.get(id).then(x => setDetail(x.data.data)).catch(() => {})
    } catch (e: any) {
      if (e?.cancelled) return                      // step-up confirmation dismissed — nothing happened
      const d = e?.response?.data
      setCancelErr(d?.code === 'ALREADY_CANCELLED' ? friendlyProtectionError(e) : `Invoice was NOT cancelled. ${friendlyProtectionError(e)}`)
    } finally { setCancelBusy(false) }
  }

  // "Next (F12)" — validates the invoice itself (same checks onSubmit used
  // to run before posting), then opens the Discount Review popup. The
  // Sale page no longer posts directly; the popup's own Post Invoice
  // button is what actually calls onSubmit.
  // Fiscal year of the entered date (server re-validates everything; this blocks an obviously invalid post early).
  const fyCheck = useFiscalYearCheck(watch('date'))

  function handleNextClick() {
    if (fyCheck.blocked) { error('Fiscal year', fyCheck.message || ''); return }
    const v = validDiscountRows(rows)
    if (!v.length) { setFlash({ type: 'danger', msg: 'Add at least one product' }); return }
    if (!customerId) { setFlash({ type: 'danger', msg: 'Select a customer before posting the sale' }); setCustomerOpen(true); return }
    if (!currentPayMode) { setFlash({ type: 'danger', msg: 'Please select a payment mode.' }); return }
    setFlash(null)
    setDiscountModalOpen(true)
  }

  // Mobile/tablet "Next" (Step 1 → Step 2) — same two checks handleNextClick
  // already runs (at least one product, a customer picked), reusing the
  // exact same validDiscountRows() check and error copy. Payment mode is
  // deliberately NOT checked here: on this flow it's chosen ON Step 2 (see
  // the Payment Mode card below), and onSubmit already re-validates it
  // (along with everything else) before anything is actually posted — this
  // only decides whether to advance the step, it doesn't skip validation,
  // just relocates where the payment-mode check naturally happens.
  function goToStep2() {
    const v = validDiscountRows(rows)
    if (!v.length) { setFlash({ type: 'danger', msg: 'Add at least one product' }); return }
    if (!customerId) { setFlash({ type: 'danger', msg: 'Select a customer before posting the sale' }); setCustomerOpen(true); return }
    setFlash(null)
    setMobileStep(2)
  }

  // "Post Invoice" (from the Discount Review popup) no longer posts
  // immediately — it opens the same "are you sure?" confirm step Purchase
  // uses before it actually calls onSubmit.
  function handlePostClick() {
    setConfirmPost(true)
  }

  // Changing the discount scope clears any previously entered discount
  // values (per the spec) — but only asks for confirmation if something
  // would actually be lost.
  function handleDiscountScopeChange(next: DiscountScope) {
    if (next === discountScope) return
    const hasEntries =
      invoiceDiscount.value > 0 ||
      Object.values(companyDiscounts).some(d => d.value > 0) ||
      Object.values(productDiscounts).some(d => d.value > 0)
    if (hasEntries && !window.confirm('Switching discount scope will clear the discount values you\'ve entered. Continue?')) {
      return
    }
    setInvoiceDiscount(emptyDiscount())
    setCompanyDiscounts({})
    setProductDiscounts({})
    setDiscountScope(next)
  }

  function handleClearDiscount() {
    if (discountScope === 'invoice') setInvoiceDiscount(emptyDiscount())
    else if (discountScope === 'company') setCompanyDiscounts({})
    else setProductDiscounts({})
  }

  /* ── Keyboard shortcuts (New Invoice tab only) ─────────────────────────
   * See hooks/useKeyboardShortcuts.ts for the shared manager. Popups
   * (Quick Add modals, Batch Selection, Print Preview) each register their
   * own scope, so these automatically go quiet while any of them is open —
   * nothing here needs an "is a modal open" check. */
  useKeyboardShortcuts([
    { combo: 'f2',         description: 'Product search',    handler: () => tableRef.current?.focusProductSearch() },
    { combo: 'ctrl+f',     description: 'Product search',    handler: () => tableRef.current?.focusProductSearch() },
    { combo: 'f3',         description: 'Customer search',   handler: () => document.getElementById('pos-customer-select')?.focus() },
    { combo: 'f4',         description: 'Batch selection',   handler: () => tableRef.current?.openBatchSelect() },
    { combo: 'ctrl+b',     description: 'Batch selection',   handler: () => tableRef.current?.openBatchSelect() },
    { combo: 'f5',         description: 'New product',       handler: () => tableRef.current?.openCreateProduct() },
    { combo: 'f6',         description: 'New customer',      handler: () => setShowNewCustomer(true) },
    { combo: 'f7',         description: 'Apply discount',    handler: handleNextClick },
    {
      combo: 'f8', description: 'Payment',
      // Desktop always has #pos-tender-input visible — unchanged. On
      // mobile/tablet Step 2 (a physical keyboard on a tablet, say) the
      // desktop input is present but hidden via CSS, so prefer whichever
      // of the two tender inputs is actually visible (offsetParent is
      // null for anything display:none) instead of always focusing the
      // hidden one.
      handler: () => {
        const desktop = document.getElementById('pos-tender-input') as HTMLElement | null
        const mobile  = document.getElementById('pos-tender-input-mobile') as HTMLElement | null
        const target  = (mobile && mobile.offsetParent !== null) ? mobile : desktop
        target?.focus()
      },
    },
    { combo: 'f9',         description: 'Next',              handler: handleNextClick },
    { combo: 'ctrl+s',     description: 'Next',              handler: handleNextClick },
    { combo: 'f12',        description: 'Next',              handler: handleNextClick },
    {
      combo: 'f10', description: 'Print invoice',
      handler: () => { if (!printData) info('Nothing to print yet', 'Post a sale first.'); },
      // PrintPreviewModal auto-opens (and grabs the scope) the instant
      // printData is set — this only needs to handle "no invoice yet".
    },
    {
      combo: 'ctrl+p', description: 'Print',
      handler: () => { if (!printData) info('Nothing to print yet', 'Post a sale first.'); },
    },
    { combo: 'ctrl+n',       description: 'New bill',          handler: clearForm },
    { combo: 'ctrl+l',       description: 'Clear current bill', handler: () => setRows([newRow()]) },
    { combo: 'ctrl+d',       description: 'Delete current line', handler: () => tableRef.current?.deleteRow() },
    { combo: 'ctrl+enter',   description: 'Add new row',       handler: () => tableRef.current?.addRow() },
  ], { enabled: tab === 'new' })

  /* ── Keyboard shortcuts for the date-range popup ───────────────────────────
     Shift+D works on every page (one global handler in AppLayout finds the filter via its data-date-range marker).
     F4 is an extra here: it also works while the search box has focus (All Invoices tab only). */
  const rangeRef = useRef<HTMLDivElement>(null)
  useKeyboardShortcuts([
    { combo: 'f4', description: 'Date range', handler: () => { pickTrigger(rangeRef.current)?.click() } },
  ], { enabled: tab === 'list' })

  const tabList = [
    { id: 'new',  label: 'New Invoice',  icon: <FilePlus size={14}/> },
    { id: 'list', label: 'All Invoices', icon: <List size={14}/> },
  ]

  // Initials for mobile customer avatar
  const customerInitials = selectedCustomer?.name
    ? selectedCustomer.name.split(' ').map((w: string) => w[0]).join('').slice(0, 2).toUpperCase()
    : ''

  return (
    // pos-theme activates ALL scoped CSS variables and responsive rules in
    // globals.css. `sales-two-step` scopes the mobile/tablet two-step
    // billing flow rules to THIS page only (PurchasePage.tsx also uses
    // pos-theme but never gets this class, so it's completely unaffected —
    // see the "SALES TWO-STEP" CSS section). `data-pos-step` is read only
    // by those same scoped rules, and only below 1025px; desktop ignores
    // it entirely and always renders both steps' content, unchanged.
    <div
      className={`pos-theme sales-two-step ${theme === 'dark' ? 'dark' : ''}`}
      data-pos-step={mobileStep}
    >

      {/* ── Page header — IDENTICAL to original ─────────────────────── */}
      <div className="page-header">
        <div>
          <div className="page-breadcrumb">Transactions</div>
          <h1 className="page-title">Sales / POS</h1>
        </div>
      </div>

      <Tabs tabs={tabList} active={tab} onChange={setTab} />

      {/* ════════════════════════════════════════════════════════════════
          NEW INVOICE TAB
      ════════════════════════════════════════════════════════════════ */}
      {tab === 'new' && (
        <div className="space-y-4">

          {flash && (
            flash.type === 'success'
              ? <TransactionSuccessAlert info={flash.info} onClose={() => setFlash(null)} />
              : <Alert type={flash.type} message={flash.msg} onClose={() => setFlash(null)} />
          )}

          {/* ════════════════════════════════════════════════════════════
              ROW 1: Customer info card + Total payable card
              DESKTOP: "1fr 280px" grid — pixel-perfect to original
              MOBILE:  pos-grid-main collapses to 1fr; pos-total-card-desktop hidden
          ════════════════════════════════════════════════════════════ */}
          <div className="pos-grid-main">

            {/* ── Customer info card ──────────────────────────────────── */}
            {/* pos-step1-only: only takes effect ≤1024px (see globals.css)
                — desktop always renders this, unchanged. */}
            <div className="pos-card pos-step1-only">

              {/* Card title — on mobile also acts as accordion toggle */}
              <div
                className="pos-card-title pos-accordion-header"
                onClick={() => setCustomerOpen(v => !v)}
              >
                <User size={14} className="text-brand pos-cust-ico" />
                <span className="pos-cust-title">Customer Information</span>

                {/* MOBILE ONLY: compact summary when collapsed */}
                <div className="pos-customer-summary pos-mobile-only">
                  <div className="pos-customer-summary-avatar">{customerInitials}</div>
                  <div>
                    <div className="pos-customer-summary-name">
                      {selectedCustomer?.name || ''}
                    </div>
                    {selectedCustomer?.phone && (
                      <div className="pos-customer-summary-meta">{selectedCustomer.phone}</div>
                    )}
                  </div>
                </div>

                {/* MOBILE ONLY: chevron */}
                <ChevronDown
                  size={16}
                  className="pos-accordion-chevron pos-mobile-only-chevron"
                  style={{ transform: customerOpen ? 'rotate(0deg)' : 'rotate(-90deg)', transition: 'transform .22s' }}
                />
              </div>

              {/* Body — always visible on desktop; collapses on mobile */}
              <div className={`pos-accordion-body ${customerOpen ? 'pos-accordion-body--open' : 'pos-accordion-body--closed'}`}>
                <div className="pos-customer-grid">

                  {/* Party selector — now required (see onSubmit validation below) */}
                  {/* pos-cf-*: purely decorative mobile/tablet skin (icons,
                      spacing, order) added below in globals.css, scoped to
                      ≤1199px. Desktop gets none of these rules, so this
                      block renders byte-identical to before at ≥1200px. */}
                  <div className="pos-span2">
                    <FieldLabel icon={<User size={11}/>}>Party <span style={{ color: 'var(--danger,#dc2626)' }}>*</span></FieldLabel>
                    <div className="flex gap-2 items-stretch pos-cf-party-row">
                      <div className="relative flex-1 pos-cf-select-wrap">
                        <User size={16} className="pos-cf-lead-icon" aria-hidden="true" />
                        <CustomerSelect
                          id="pos-customer-select"
                          className="erp-input pos-select pos-cf-select"
                          required
                          customers={customers}
                          value={customerId || ''}
                          onChange={id => setValue('customer_id', id, { shouldDirty: true })}
                        />
                        <ChevronDown size={13} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-4)] pos-cf-chevron" />
                      </div>
                      <button
                        type="button"
                        className="pos-party-add-btn pos-cf-add-btn"
                        onClick={() => setShowNewCustomer(true)}
                        title="New Customer (F6)"
                        aria-label="New Customer"
                      >
                        <UserPlus size={15}/>
                      </button>
                    </div>
                  </div>

                  <CreditRiskBillingCheck
                    customerId={customerId}
                    invoiceAmount={grandTotal}
                    isCredit={currentPayMode === 'credit'}
                    onChangePaymentMethod={() => setValue('payment_mode', '')}
                  />

                  {/* Address, PAN, Telephone, Date — grouped in a wrapper so
                      they can become one equal-width row on mobile/tablet
                      (see .pos-cf-quad in globals.css). The wrapper's default
                      (non-media-query) styling reproduces the exact 2-col/16px
                      grid these four items sat in before, so desktop's output
                      is unchanged — only the ≤1199px override reflows them. */}
                  <div className="pos-span2 pos-cf-quad">
                    {/* Address — IDENTICAL to original, decorative icon added for mobile/tablet only */}
                    <div className="pos-cf-field pos-cf-address">
                      <FieldLabel icon={<MapPin size={11}/>}>Address</FieldLabel>
                      <div className="erp-input pos-readonly pos-cf-readonly">
                        <Home size={14} className="pos-cf-lead-icon-static" aria-hidden="true" />
                        <span className="pos-cf-readonly-text">
                          {selectedCustomer?.address || <span className="text-[var(--text-4)]">—</span>}
                        </span>
                      </div>
                    </div>

                    {/* PAN — IDENTICAL to original */}
                    <div className="pos-cf-field pos-cf-pan">
                      <FieldLabel icon={<Hash size={11}/>}>PAN</FieldLabel>
                      <div className="erp-input pos-readonly pos-cf-readonly">
                        <span className="pos-cf-readonly-text">
                          {selectedCustomer?.pan_no || <span className="text-[var(--text-4)]">—</span>}
                        </span>
                      </div>
                    </div>

                    {/* Telephone — IDENTICAL to original, decorative icon added for mobile/tablet only */}
                    <div className="pos-cf-field pos-cf-phone">
                      <FieldLabel icon={<PhoneIcon size={11}/>}>Telephone</FieldLabel>
                      <div className="erp-input pos-readonly pos-cf-readonly">
                        <span className="pos-cf-readonly-text">
                          {selectedCustomer?.phone || <span className="text-[var(--text-4)]">—</span>}
                        </span>
                        <PhoneIcon size={14} className="pos-cf-trailing-icon" aria-hidden="true" />
                      </div>
                    </div>

                    {/* Date — same field, now AD/BS aware via DateSystemInput.
                        Kept in its ORIGINAL DOM position (after Telephone) so
                        desktop's grid auto-placement — which relies purely on
                        source order — is completely untouched. */}
                    <div className="pos-cf-field pos-cf-date">
                      <FieldLabel icon={<CalendarDays size={11}/>}>Date</FieldLabel>
                      <div className="pos-cf-date-wrap">
                        <DateSystemInput
                          className="erp-input pos-cf-date-input"
                          min={lastInvDate || undefined}
                          valueAD={watch('date')}
                          onChangeAD={(ad) => setValue('date', ad)}
                        />
                        <CalendarDays size={14} className="pos-cf-trailing-icon pos-cf-date-icon" aria-hidden="true" />
                      </div>
                      <FiscalYearHint check={fyCheck} />
                    </div>
                  </div>

                  {/* Payment mode — IDENTICAL to original on desktop.
                      pos-mt-hide: hidden ≤1024px only — it re-appears as
                      its own card in the Step 2 panel below, using this
                      exact same PAYMENT_MODES.map/setValue('payment_mode')
                      pair, not a second implementation of it. */}
                  <div className="pos-span2 pos-mt-hide">
                    <FieldLabel icon={<CreditCard size={11}/>}>Payment Mode</FieldLabel>
                    <div className="flex gap-2 flex-wrap">
                      {PAYMENT_MODES.map(m => (
                        <button
                          key={m.value}
                          type="button"
                          onClick={() => setValue('payment_mode', m.value)}
                          className={`pos-mode-pill ${currentPayMode === m.value ? 'pos-mode-pill--active' : ''}`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                </div>
              </div>
            </div>

            {/* ── Total payable card ──────────────────────────────────────
                pos-total-card-desktop: hidden on mobile via CSS addendum   */}
            <div className="pos-total-card pos-total-card-desktop">
              <div className="text-[11px] font-bold uppercase tracking-widest text-brand/80 mb-2">
                Total Payable
              </div>
              <div className="pos-total-amount">{fmt(grandTotal)}</div>
              <div className="w-full mt-4 space-y-0.5">
                <SummaryRow label="Sub Total"     value={fmt(subtotal)} />
                <SummaryRow label="Discount"      value={`-${fmt(discountAmt)}`} muted={discountAmt === 0} />
                <SummaryRow label="Round Off"     value={`${roundOff >= 0 ? '+' : '-'}${fmt(Math.abs(roundOff))}`} muted={roundOff === 0} />
                <SummaryRow label="Total Payable" value={fmt(grandTotal)} highlight large />
              </div>
            </div>
          </div>

          {/* ════════════════════════════════════════════════════════════
              INVOICE ITEMS
              DESKTOP: InvoiceRowsTable — IDENTICAL to original
              MOBILE:  pos-table-wrap.pos-desktop-only hidden; pos-mobile-items shown
          ════════════════════════════════════════════════════════════ */}
          <div className="pos-card pos-step1-only pos-items-card">
            <div className="flex items-center justify-between mb-4 pos-invoice-header">
              <div className="pos-card-title">
                <ShoppingCart size={14} className="text-brand" />
                Invoice Items
              </div>
              <div className="flex items-center gap-3 pos-invoice-actions">
                {/* One field, one mount, every device — barcode scanning
                    (hardware + camera + QR) and name/code/SKU search
                    combined, instead of a desktop-only camera button and
                    a separate mobile-only pair (see UnifiedProductInput.tsx). */}
                <UnifiedProductInput
                  ref={unifiedInputRef}
                  context="sales"
                  autoFocus
                  onProductResolved={handleProductSelected}
                  onNotFound={handleProductNotFound}
                  onAccountMismatch={handleAccountMismatch}
                  placeholder={isPhoneWidth ? 'Scan or search product…' : undefined}
                />
                {/* pos-kbd-hints: hidden on mobile via CSS addendum */}
                <div className="pos-kbd-hints flex items-center gap-3 text-xs text-[var(--text-4)]" title="F2 Product · F3 Customer · F4 Batch · F5 New Product · F6 New Customer · F7 Discount · F8 Payment · F9 Save · F10 Print · Esc Close">
                  <span className="flex items-center gap-1">
                    <Kbd>F2</Kbd> Product
                  </span>
                  <span className="flex items-center gap-1">
                    <Kbd>F9</Kbd> Save
                  </span>
                  <span className="flex items-center gap-1">
                    <Kbd>↵</Kbd> Add row
                  </span>
                  <span className="flex items-center gap-1">
                    <Kbd>Tab</Kbd> Next field
                  </span>
                </div>
              </div>
            </div>

            {/* Desktop table — hidden on mobile */}
            <div className="pos-table-wrap pos-desktop-only">
              <InvoiceRowsTable
                ref={tableRef}
                limitRate
                rows={rows}
                products={products}
                onChange={setRows}
                onProductsChange={setProducts}
                showBonus
                showCC
                showDiscount={false}
                onBarcodeRowResolved={() => unifiedInputRef.current?.focus()}
                flashRowId={flashRowId}
                showProductHistory
                historyPartyId={customerId || undefined}
                autoScrollToSelected
              />
            </div>

            {/* Mobile/tablet Invoice Items — compact table (header row +
                one line per product): PRODUCT (with C.C% underneath) |
                QTY | BONUS | RATE | AMOUNT | ACTION. C.C% lives under the
                product name instead of its own column so Product gets
                the rest of the row's width and nothing has to shrink
                below a legible/tappable size to fit narrow phones.
                Hidden on desktop/tablet ≥1200px (see pos-mobile-items'
                display rules in globals.css). */}
            <div className={`pos-mobile-items pmic-table${isPhoneWidth ? ' pmic-table--summary' : ''}`}>
              {rows.length > 0 && (
                <div className="pmic-thead" aria-hidden="true">
                  <div className="pmic-th pmic-th-product">Product</div>
                  <div className="pmic-th">Qty</div>
                  <div className="pmic-th">Bonus</div>
                  <div className="pmic-th">Rate</div>
                  <div className="pmic-th">Amount</div>
                  <div className="pmic-th pmic-th-action">Action</div>
                </div>
              )}

              {rows.map((row, idx) => {
                const updateRow = (patch: Partial<InvoiceRow>) =>
                  setRows(prev => prev.map((r, i) => i === idx ? { ...r, ...patch } : r))

                const reCalc = (overrides: Partial<{qty:number;rate:number;bonus:number;cc_pct:number}>) => {
                  const { amount, cc_amount } = calcRowAmount({
                    qty:          Number(overrides.qty   ?? row.qty),
                    rate:         Number(overrides.rate  ?? row.rate),
                    bonus:        Number(overrides.bonus ?? row.bonus) || 0,
                    discount_pct: Number(row.discount_pct) || 0,
                    cc_pct:       Number(overrides.cc_pct ?? row.cc_pct) || 0,
                  })
                  return { amount, cc_amount }
                }

                const batchSelectEl = (
                  <div className="pmic-batch-hidden" data-batch-row={row._id}>
                    <BatchSelect
                      productId={row.product_id}
                      productName={row.product_name}
                      value={row.batch_no}
                      onSelect={batch => updateRow({
                        batch_no: batch.batch_no || '',
                        batch_id: batch.id || undefined,     // same three fields the desktop table saves
                        expiry:   batch.expiry_date || batch.expiry || '',
                      })}
                      hideTrigger
                      pickKey={row._id}
                      // Same barcode/QR-scanned-row behavior the desktop table has: a
                      // scanned/searched product with exactly one batch is auto-selected.
                      // `_scanned` is set by handleProductSelected for the main search
                      // and the scanner. On a phone, once the batch is resolved (auto,
                      // popup pick, or no batches at all) the product sheet opens.
                      autoSelectSingle={!!row._scanned}
                      onAutoResolved={row._scanned
                        ? () => { if (isPhoneWidth) setSheetRowId(row._id); else unifiedInputRef.current?.focusSilently() }
                        : undefined}
                      onNoBatches={isPhoneWidth && row._scanned ? () => setSheetRowId(row._id) : undefined}
                      tapToSelect={isPhoneWidth}
                      showHistory={!isPhoneWidth}
                      historyPartyId={customerId || undefined}
                    />
                  </div>
                )

                if (isPhoneWidth) {
                  return (
                    <div
                      key={idx}
                      className="pmic-row2 pmic-row2--summary"
                      role="button"
                      tabIndex={0}
                      onClick={() => setSheetRowId(row._id)}
                      onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setSheetRowId(row._id) } }}
                    >
                      <div className="pmic-row2-product">
                        <span className={`pmic-sum-name${row.product_id ? '' : ' pmic-sum-name--empty'}`}>
                          {row.product_name || 'Select product…'}
                        </span>
                        {row.product_id ? <span className="pmic-sum-cc">CC% {row.cc_pct || 0}</span> : null}
                        {batchSelectEl}
                      </div>
                      <button
                        type="button"
                        className="pmic-row2-remove"
                        onClick={e => { e.stopPropagation(); setRows(prev => prev.filter((_, i) => i !== idx)) }}
                        aria-label="Remove item"
                      >
                        <Trash2 size={14} />
                      </button>
                      <div className="pmic-sum-metrics">
                        <div className="pmic-sum-m"><span>Qty</span><b>{row.qty || 0}</b></div>
                        <div className="pmic-sum-m"><span>Bonus</span><b>{row.bonus || 0}</b></div>
                        <div className="pmic-sum-m"><span>Rate</span><b>{row.rate || 0}</b></div>
                        <div className="pmic-sum-m pmic-sum-m--amount"><span>Amount</span><b>{fmt(row.amount)}</b></div>
                      </div>
                    </div>
                  )
                }

                return (
                  <div key={idx} className="pmic-row2" onFocusCapture={scrollFocusedIntoView}>
                    <div className="pmic-row2-product">
                      <ProductSearchCell
                        value={row.product_id}
                        products={products}
                        onChange={p => applyProductToRow(idx, p)}
                        onCreated={p => setProducts(prev => prev.some(x => x.id === p.id) ? prev : [...prev, p])}
                      />

                      {/* C.C% — small, under the product name rather than
                          its own column (see block comment above). Still
                          the exact same value/onChange/reCalc as before,
                          just relocated. */}
                      <div className="pmic-row2-cc-wrap">
                        <span className="pmic-row2-cc-label">CC%</span>
                        <input
                          type="number" inputMode="decimal" min={0} step="0.01"
                          className="pmic-row2-cc-input"
                          aria-label="C.C %"
                          value={row.cc_pct === 0 ? '' : row.cc_pct}
                          placeholder="0"
                          onChange={e => {
                            const cc_pct = e.target.value === '' ? 0 : Number(e.target.value)
                            updateRow({ cc_pct, ...reCalc({ cc_pct }) })
                          }}
                        />
                      </div>

                      {/* Batch/Expiry have no visible field on this compact
                          row — BatchSelect stays mounted (hideTrigger) purely
                          to drive its own existing auto-open-the-popup-on-
                          product-select behavior (see BatchSelect.tsx), so
                          selection still happens through that exact same
                          popup, just without a tappable field to trigger it
                          manually here. */}
                      {batchSelectEl}
                    </div>

                    {/* Qty — QtyGate directly (skips QtyStepper's ±
                        buttons) so this reads as the same plain boxed
                        number field as Bonus/Rate below. Same
                        validation/disable-when-no-batches logic as
                        everywhere else Quantity appears — QtyGate itself
                        is the shared piece, nothing duplicated here. */}
                    <QtyGate
                      productId={row.product_id}
                      value={row.qty === 0 ? '' : row.qty}
                      className="pmic-row2-input"
                      onChange={v => {
                        const qty = v === '' ? 0 : v
                        updateRow({ qty, ...reCalc({ qty }) })
                      }}
                    />

                    <input
                      type="number" inputMode="numeric" min={0} step="1"
                      className="pmic-row2-input"
                      aria-label="Bonus"
                      value={row.bonus === 0 ? '' : row.bonus}
                      placeholder="0"
                      onChange={e => {
                        const bonus = e.target.value === '' ? 0 : Number(e.target.value)
                        updateRow({ bonus, ...reCalc({ bonus }) })
                      }}
                    />

                    <input
                      type="number" inputMode="decimal" min={0} step="0.01"
                      className="pmic-row2-input"
                      aria-label="Rate"
                      value={row.rate === 0 ? '' : row.rate}
                      placeholder="0.00"
                      onChange={e => {
                        if (exceedsMaxSaleRate(e.target.value)) return   // Rate: max 5 digits before the decimal point
                        const rate = e.target.value === '' ? 0 : Number(e.target.value)
                        updateRow({ rate, ...reCalc({ rate }) })
                      }}
                    />

                    <div className="pmic-row2-amount">{fmt(row.amount)}</div>

                    <button
                      type="button"
                      className="pmic-row2-remove"
                      onClick={() => setRows(prev => prev.filter((_, i) => i !== idx))}
                      aria-label="Remove item"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                )
              })}

              {/* Add Product button */}
              <button
                type="button"
                className="pmic-add-btn"
                onClick={() => {
                  if (!isPhoneWidth) { setRows(prev => [...prev, newRow()]); return }
                  // Phone: open the product sheet — on the trailing blank row if there is one
                  // (so repeated taps don't pile up empty rows), otherwise on a fresh row.
                  const last = rows[rows.length - 1]
                  if (last && !last.product_id) { setSheetRowId(last._id); return }
                  const r = newRow()
                  setRows(prev => [...prev, r])
                  setSheetRowId(r._id)
                }}
              >
                <Plus size={15}/> Add Product
              </button>

              {/* Phone-only product sheet — one reusable popup for adding AND editing.
                  Same fields, same labels, same handlers as the inline fields. */}
              {isPhoneWidth && sheetIdx >= 0 && (() => {
                const idx = sheetIdx
                const row = rows[idx]
                return (
                  <MobileProductSheet
                    open
                    title={row.product_name || 'Add Product'}
                    onClose={closeSheet}
                  >
                    <div className="mps-field">
                      <span className="mps-label">Product</span>
                      <ProductSearchCell
                        ref={sheetProductRef}
                        value={row.product_id}
                        products={products}
                        onChange={p => applyProductToRow(idx, p)}
                        onCreated={p => setProducts(prev => prev.some(x => x.id === p.id) ? prev : [...prev, p])}
                      />
                    </div>
                    <div className="mps-field">
                      <span className="mps-label">Batch</span>
                      <SheetBatchField rowId={row._id} productId={row.product_id} batchNo={row.batch_no} expiry={row.expiry} />
                    </div>
                    <div className="mps-grid">
                      <label className="mps-field">
                        <span className="mps-label">Qty</span>
                        <QtyGate
                          productId={row.product_id}
                          value={row.qty === 0 ? '' : row.qty}
                          className="mps-input"
                          onChange={v => {
                            const qty = v === '' ? 0 : v
                            updateRowAt(idx, { qty, ...recalcRow(row, { qty }) })
                          }}
                        />
                      </label>
                      <label className="mps-field">
                        <span className="mps-label">Bonus</span>
                        <input
                          type="number" inputMode="numeric" min={0} step="1"
                          className="mps-input"
                          value={row.bonus === 0 ? '' : row.bonus}
                          placeholder="0"
                          onChange={e => {
                            const bonus = e.target.value === '' ? 0 : Number(e.target.value)
                            updateRowAt(idx, { bonus, ...recalcRow(row, { bonus }) })
                          }}
                        />
                      </label>
                      <label className="mps-field">
                        <span className="mps-label">Rate</span>
                        <input
                          type="number" inputMode="decimal" min={0} step="0.01"
                          className="mps-input"
                          value={row.rate === 0 ? '' : row.rate}
                          placeholder="0.00"
                          onChange={e => {
                            if (exceedsMaxSaleRate(e.target.value)) return   // Rate: max 5 digits before the decimal point
                            const rate = e.target.value === '' ? 0 : Number(e.target.value)
                            updateRowAt(idx, { rate, ...recalcRow(row, { rate }) })
                          }}
                        />
                      </label>
                      <label className="mps-field">
                        <span className="mps-label">CC%</span>
                        <input
                          type="number" inputMode="decimal" min={0} step="0.01"
                          className="mps-input"
                          value={row.cc_pct === 0 ? '' : row.cc_pct}
                          placeholder="0"
                          onChange={e => {
                            const cc_pct = e.target.value === '' ? 0 : Number(e.target.value)
                            updateRowAt(idx, { cc_pct, ...recalcRow(row, { cc_pct }) })
                          }}
                        />
                      </label>
                    </div>
                    <div className="mps-amount">
                      <span className="mps-label">Amount</span>
                      <strong>{fmt(row.amount)}</strong>
                    </div>
                  </MobileProductSheet>
                )
              })()}
            </div>
          </div>


          {/* ════════════════════════════════════════════════════════════
              STEP 1 — Subtotal (mobile/tablet only)
              Just the running subtotal of items entered so far — the
              Discount/Round Off/Total Payable breakdown only makes sense
              once payment + discount are chosen on Step 2, so this stays
              a single read-only row here, using the same `subtotal`
              already computed above.
          ════════════════════════════════════════════════════════════ */}
          <div className="pos-card pos-step1-only pos-step1-subtotal">
            <SummaryRow label="Subtotal" value={fmt(subtotal)} highlight large />
          </div>

          {/* ════════════════════════════════════════════════════════════
              BILLING SUMMARY — IDENTICAL to original on desktop
              pos-mt-hide: hidden ≤1024px only. Its Discount/Tender/Payment
              content moved into the new Step 2 panel below for mobile and
              tablet — see that panel's comment for why this had to be a
              second render location rather than a CSS-only reorder.
          ════════════════════════════════════════════════════════════ */}
          <div className="pos-card pos-mt-hide">
            {/* Title — on mobile also acts as accordion toggle */}
            <div
              className="pos-card-title pos-accordion-header mb-4"
              onClick={() => setBillingOpen(v => !v)}
            >
              <CreditCard size={14} className="text-brand"/>
              Billing Summary
              {/* Mobile only: grand total preview when collapsed */}
              {!billingOpen && (
                <span className="pos-mobile-only ml-auto font-mono font-bold text-sm text-[var(--text)]">
                  {fmt(grandTotal)}
                </span>
              )}
              <ChevronDown
                size={16}
                className="pos-accordion-chevron pos-mobile-only-chevron"
                style={{ transform: billingOpen ? 'rotate(0deg)' : 'rotate(-90deg)', transition: 'transform .22s' }}
              />
            </div>

            <div className={`pos-accordion-body ${billingOpen ? 'pos-accordion-body--open' : 'pos-accordion-body--closed'}`}>
              {/* Totals breakdown — mobile only. On desktop this same
                  breakdown already lives in the sidebar Total Payable card
                  (.pos-total-card-desktop); showing it again here too would
                  duplicate it, since that card is hidden on mobile. */}
              <div className="pos-mobile-only w-full space-y-0.5 mb-4">
                <SummaryRow label="Sub Total"     value={fmt(subtotal)} />
                <SummaryRow label="Discount"      value={`-${fmt(discountAmt)}`} muted={discountAmt === 0} />
                <SummaryRow label="Round Off"     value={`${roundOff >= 0 ? '+' : '-'}${fmt(Math.abs(roundOff))}`} muted={roundOff === 0} />
                <SummaryRow label="Total Payable" value={fmt(grandTotal)} highlight large />
              </div>

              {/* Grid — IDENTICAL to original */}
              <div className="pos-billing-grid">

                {/* Discount Scope selector — replaces the old inline % input.
                    Actual discount values are entered in the Discount
                    Review popup (Next / F7 / F12) once the invoice is
                    complete. Only one scope can be active at a time. */}
                <div className="pos-summary-block">
                  <div className="pos-summary-block-icon" style={{ background: '#fef3c7' }}>
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                      <path d="M2 8h12M8 2v12" stroke="#d97706" strokeWidth="1.5" strokeLinecap="round"/>
                      <circle cx="5" cy="5" r="1.5" fill="#d97706" opacity=".5"/>
                      <circle cx="11" cy="11" r="1.5" fill="#d97706" opacity=".5"/>
                    </svg>
                  </div>
                  <div className="space-y-3 w-full">
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] mb-1" title="Shortcut: F7">Discount Scope <Kbd>F7</Kbd></div>
                      <div className="flex gap-1.5 flex-wrap">
                        {([
                          { id: 'invoice', label: 'Invoice' },
                          { id: 'company', label: 'Company / Manufacturer' },
                          { id: 'product', label: 'Product' },
                        ] as const).map(opt => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => handleDiscountScopeChange(opt.id)}
                            className={`pos-mode-pill ${discountScope === opt.id ? 'pos-mode-pill--active' : ''}`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] mb-0.5">Discount Amount</div>
                      <div className="text-lg font-bold text-amber-600">{fmt(discountAmt)}</div>
                    </div>
                  </div>
                </div>

                {/* Payment / Tender block — IDENTICAL to original */}
                <div className="pos-summary-block">
                  <div className="pos-summary-block-icon" style={{ background: '#f0fdf4' }}>
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                      <circle cx="8" cy="8" r="6" stroke="#16a34a" strokeWidth="1.5"/>
                      <path d="M8 5v1.5M8 9.5V11M6.5 8a1.5 1.5 0 0 0 1.5 1.5A1.5 1.5 0 0 0 9.5 8 1.5 1.5 0 0 0 8 6.5" stroke="#16a34a" strokeWidth="1.2" strokeLinecap="round"/>
                    </svg>
                  </div>
                  <div className="space-y-3">
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] mb-1" title="Shortcut: F8">Tender Amount <Kbd>F8</Kbd></div>
                      <input
                        id="pos-tender-input"
                        type="number" className="erp-input pmic-billing-input text-right"
                        step="0.01" min="0" placeholder="0.00"
                        value={tender}
                        onChange={e => setTender(e.target.value === '' ? '' : Number(e.target.value))}
                      />
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] mb-0.5">Change</div>
                      <div className={`text-lg font-bold ${change > 0 ? 'text-green-600' : 'text-[var(--text-4)]'}`}>
                        {fmt(change)}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {!tender && (
                <div className="flex items-center gap-2 mt-3 text-xs text-[var(--text-4)]">
                  <AlertCircle size={12}/>
                  Enter tender amount to calculate change.
                </div>
              )}
            </div>
          </div>

          {/* ════════════════════════════════════════════════════════════
              ACTION BUTTONS
              DESKTOP: shown — IDENTICAL to original
              MOBILE:  hidden via CSS (.pos-desktop-actions)
          ════════════════════════════════════════════════════════════ */}
          <div className="pos-desktop-actions flex items-center justify-between pt-1 pb-2">
            <button type="button" onClick={clearForm} className="pos-action-btn pos-action-btn--clear" title="Clear (Ctrl+N)">
              <RotateCcw size={14}/> Clear
            </button>
            <div className="flex items-center gap-2">
              <button type="button" onClick={saveDraft} className="pos-action-btn pos-action-btn--draft" title="Save Draft">
                <Save size={14}/> Save Draft
              </button>
              <button
                type="button" onClick={handleNextClick} disabled={saving || fyCheck.blocked}
                className="pos-action-btn pos-action-btn--post" title="Next — Review Discount (F12)"
              >
                {saving ? <span className="pos-spinner"/> : <FileText size={14}/>}
                {saving ? 'Posting…' : 'Next (F12)'}
              </button>
            </div>
          </div>

          {/* ── MOBILE/TABLET STEP 1 ONLY: sticky bottom action bar ──────
              Save Draft (unchanged handler) + Next. Next now advances to
              Step 2 (goToStep2) instead of opening the Discount Review
              modal — see goToStep2's comment above for why: Payment Mode
              lives on Step 2 now, so the modal (which still requires a
              payment mode) can't usefully open until that's picked there.
              On desktop this bar is never visible (unaffected either way). */}
          <div className="pos-mobile-actionbar pos-step1-only">
            {/* Phone only (CSS): running subtotal lives in the sticky footer. Same `subtotal`
                as the in-flow Subtotal row, which is hidden on phones so it isn't shown twice. */}
            <div className="pma-subtotal"><span>Subtotal</span><b>{fmt(subtotal)}</b></div>
            <div className="pma-row">
              <button type="button" className="pma-draft" onClick={saveDraft} title="Save Draft">
                <Save size={20}/>
              </button>
              <button type="button" className="pma-post" onClick={goToStep2} disabled={saving}>
                <span className="pma-stack">
                  <span className="pma-stack-label"><FileText size={14}/> Next →</span>
                  <span className="pma-stack-sub">{itemCount} item{itemCount === 1 ? '' : 's'} • {fmt(subtotal)}</span>
                </span>
              </button>
            </div>
            {/* Same `isOnline` the whole offline-first billing flow already
                uses (see enqueueOfflineSale in onSubmit) — purely a status
                readout, doesn't gate anything here itself. Sits below the
                button row inside this same fixed bar (rather than as its
                own separate fixed element) so it can never overlap Save/
                Next, and inherits the bar's existing safe-area padding. */}
            {!isOnline && (
              <div className="pma-offline-pill">
                <span className="pma-offline-dot" aria-hidden="true" />
                Offline – Transactions will sync automatically
              </div>
            )}
          </div>

          {/* ════════════════════════════════════════════════════════════
              STEP 2 (MOBILE/TABLET ONLY) — Tender → Payment Mode →
              Discount → Billing Summary → Back / Post Invoice.

              This is new markup, but every field in it is wired to the
              exact same state and handlers as the desktop-only blocks
              above (tender/setTender, currentPayMode/setValue,
              discountScope/handleDiscountScopeChange, discountAmt,
              subtotal/roundOff/grandTotal, handleNextClick, handlePostClick).
              Nothing here computes a new value, re-implements the discount
              scopes, or posts a second way — it's a second *render
              location* for controls that already exist, made necessary
              because CSS alone can't relocate Payment Mode out of the
              Customer card or reorder Tender/Discount/Billing Summary
              across the desktop DOM without touching the desktop layout
              itself (which must stay pixel-identical — see file header).
          ════════════════════════════════════════════════════════════ */}
          {/* Step 2 top bar — Back (same setMobileStep(1) as the bottom
              sticky Back button; both preserve all entered data) + a
              static title + a purely-informational hint icon (no new
              state, just a native title tooltip — nothing to wire up). */}
          <div className="pos-step2-only pos-step2-topbar">
            <button type="button" onClick={() => setMobileStep(1)} aria-label="Back" className="pos-step2-topbar-back">
              <ArrowLeft size={20}/>
            </button>
            <div className="pos-step2-topbar-title">Payment &amp; Billing</div>
            <span
              className="pos-step2-topbar-help"
              title="Enter the tender amount, pick a payment mode, review or adjust the discount, then confirm the totals before posting."
              aria-hidden="true"
            >
              <HelpCircle size={18}/>
            </span>
          </div>
          <div className="pos-step2-only space-y-3">

            {/* Tender */}
            <div className="pos-card">
              <div className="pos-card-title mb-3">
                <span aria-hidden="true" style={{ fontSize: 14 }}>💵</span> Tender Amount
                <Kbd>F8</Kbd>
              </div>
              <FieldLabel icon={<CreditCard size={11}/>}>Tender Amount</FieldLabel>
              <input
                id="pos-tender-input-mobile"
                type="number" className="erp-input pmic-billing-input text-right"
                step="0.01" min="0" placeholder="0.00"
                value={tender}
                onChange={e => setTender(e.target.value === '' ? '' : Number(e.target.value))}
              />
              <div className="flex items-center justify-between mt-3">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--text-4)]">Change</span>
                <span className={`text-lg font-bold ${change > 0 ? 'text-green-600' : 'text-[var(--text-4)]'}`}>
                  {fmt(change)}
                </span>
              </div>
              {!tender && (
                <div className="flex items-center gap-2 mt-3 text-xs text-[var(--text-4)]">
                  <AlertCircle size={12}/>
                  Enter tender amount to calculate change.
                </div>
              )}
            </div>

            {/* Payment Mode — same PAYMENT_MODES/setValue pair as the
                Customer card's (now pos-mt-hide) copy above. */}
            <div className="pos-card">
              <FieldLabel icon={<CreditCard size={11}/>}>Payment Mode</FieldLabel>
              <div className="flex gap-2 flex-wrap">
                {PAYMENT_MODES.map(m => (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() => setValue('payment_mode', m.value)}
                    className={`pos-mode-pill ${currentPayMode === m.value ? 'pos-mode-pill--active' : ''}`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Discount — same scope selector as the (now pos-mt-hide)
                Billing Summary card above. Entering the actual discount
                value per scope still happens in the existing Discount
                Review popup (Invoice/Company/Product panels) — tapping
                the amount row below opens it via the exact same
                handleNextClick used for desktop's Next/F7/F12, which
                already validates rows+customer+payment mode first. */}
            <div className="pos-card">
              <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] mb-1" title="Shortcut: F7">
                Discount Scope <Kbd>F7</Kbd>
              </div>
              <div className="flex gap-1.5 flex-wrap mb-3">
                {([
                  { id: 'invoice', label: 'Invoice' },
                  { id: 'company', label: 'Company / Manufacturer' },
                  { id: 'product', label: 'Product' },
                ] as const).map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleDiscountScopeChange(opt.id)}
                    className={`pos-mode-pill ${discountScope === opt.id ? 'pos-mode-pill--active' : ''}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <button type="button" className="pos-discount-tap-row" onClick={handleNextClick}>
                <span>Discount Amount</span>
                <span className="pos-discount-tap-value">{fmt(discountAmt)}</span>
              </button>
            </div>

            {/* Billing Summary — same subtotal/discountAmt/roundOff/
                grandTotal already computed above; identical SummaryRow
                component the desktop sidebar total card uses. CC Charge
                is split out of the existing `subtotal` (which already
                includes it — see calcRowAmount's `amount = base +
                cc_amount`) purely for display; Total Payable is still
                exactly `grandTotal`, unchanged. */}
            <div className="pos-card">
              <div className="pos-card-title mb-3">
                <span aria-hidden="true" style={{ fontSize: 14 }}>🧾</span> Billing Summary
              </div>
              <SummaryRow label="Subtotal"      value={fmt(subtotal - ccTotal)} />
              <SummaryRow label="Discount"      value={`-${fmt(discountAmt)}`} muted={discountAmt === 0} />
              <SummaryRow label="CC Charge"     value={fmt(ccTotal)} muted={ccTotal === 0} />
              <SummaryRow label="Round Off"     value={`${roundOff >= 0 ? '+' : '-'}${fmt(Math.abs(roundOff))}`} muted={roundOff === 0} />
              <SummaryRow label="Total Payable" value={fmt(grandTotal)} highlight large />
            </div>
          </div>

          {/* ── STEP 2 ONLY: sticky Back / Post Invoice bar ─────────────
              Back preserves every field (rows, tender, discount, customer)
              — it only flips mobileStep back to 1, nothing is reset. Post
              Invoice calls the EXISTING handlePostClick (same confirm
              dialog → onSubmit → same API call as desktop's Post Invoice
              button inside the Discount Review modal). */}
          <div className="pos-mobile-actionbar pos-step2-only">
            <div className="pma-row">
              <button type="button" className="pma-draft" onClick={() => setMobileStep(1)} title="Back" aria-label="Back">
                <ArrowLeft size={20}/>
              </button>
              <button type="button" className="pma-post" onClick={handlePostClick} disabled={saving}>
                {saving ? (
                  <><span className="pos-spinner"/> Posting…</>
                ) : (
                  <span className="pma-stack">
                    <span className="pma-stack-label"><FileText size={14}/> Post Invoice →</span>
                    <span className="pma-stack-sub">{itemCount} item{itemCount === 1 ? '' : 's'} • {fmt(grandTotal)}</span>
                  </span>
                )}
              </button>
            </div>
            {!isOnline && (
              <div className="pma-offline-pill">
                <span className="pma-offline-dot" aria-hidden="true" />
                Offline – Transactions will sync automatically
              </div>
            )}
          </div>

        </div>
      )}

      {/* ════════════════════════════════════════════════════════════════
          INVOICE LIST
      ════════════════════════════════════════════════════════════════ */}
      {tab === 'list' && (
        <div>
          {/* Search bar — full width on mobile */}
          <div className="sil-search-bar">
            <SearchInput value={search} onChange={v => { setSearch(v); setPage(1) }} className="sil-search-input"/>
            <div className="sil-range" ref={rangeRef} {...{ [DATE_RANGE_ATTR]: '' }} title={`Date range (${DATE_RANGE_KEY_LABEL} or F4)`}>
              <DateRangeFilter fromAD={dFrom} toAD={dTo} emptyLabel="All dates"
                onApply={r => { setDFrom(r.fromAD); setDTo(r.toAD); setPage(1) }}
                onClear={() => { setDFrom(''); setDTo(''); setPage(1) }} />
              <span className="hidden md:inline-flex items-center pl-2 text-[var(--text-4)]" aria-hidden="true"><Kbd>{DATE_RANGE_KEY_LABEL}</Kbd></span>
            </div>
          </div>

          {/* ── DESKTOP: full table ─────────────────────────────────── */}
          <div className="table-card sil-desktop-table">
            <div className="overflow-x-auto">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Invoice No</th><th>Date</th><th>Customer</th>
                    <th className="td-right">Total</th><th className="td-right">Paid</th>
                    <th className="td-right">Due</th><th>Mode</th><th>Status</th><th>Posted</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {loading
                    ? <SkeletonRows cols={10}/>
                    : sales.length
                      ? sales.map(s => (
                          <tr key={s.id} className="clickable" onClick={() => setDetailId(s.id)}>
                            <td className="td-mono text-brand">{s.invoice_no}</td>
                            <td className="td-mono">{formatDisplayDate(s.date_ad, dateMode)}</td>
                            <td>{s.party_name}</td>
                            <td className="td-right">{fmt(s.net_total)}</td>
                            <td className="td-right text-green-700">{fmt(s.paid_amount)}</td>
                            <td className={`td-right ${Number(s.due_amount) > 0 ? 'text-amber-600' : ''}`}>{fmt(s.due_amount)}</td>
                            <td><Badge status={s.payment_mode}/></td>
                            <td><Badge status={s.status}/></td>
                            <td onClick={e => e.stopPropagation()}>
                              <PostingStatusBadge sourceType="SALE" sourceId={s.id} compact/>
                            </td>
                            <td onClick={e => e.stopPropagation()} style={{ whiteSpace: 'nowrap' }}>
                              <Button variant="secondary" size="sm" icon={<Printer size={13}/>}
                                onClick={async () => {
                                  try {
                                    const res = await salesAPI.get(s.id)
                                    const d = res.data.data
                                    // d.subtotal is already net-of-discount (see routes/sales.js) and
                                    // the API has no discount total — recover both for display from
                                    // the actual saved item amounts, same as the post-sale print path.
                                    // (Run this against the real saved `amount` BEFORE the map below
                                    // overwrites it with the gross qty*rate display value.)
                                    const { grossSubtotal, discountAmt } = derivePrintDiscount(d.items || [])
                                    const printItems = (d.items||[]).map((it: any) => ({
                                      product_name: it.product_name, batch_no: it.batch_no, expiry: it.expiry,
                                      qty: Number(it.qty), bonus: Number(it.bonus)||0, rate: Number(it.rate),
                                      discount_pct: Number(it.discount_pct)||0, cc_pct: Number(it.cc_pct)||0,
                                      cc_amount: Number(it.cc_amount)||0, amount: grossItemAmount(it.qty, it.rate),
                      mrp: it.mrp != null ? Number(it.mrp) : mrpOf(it.product_id),
                      unit: it.unit || unitOf(it.product_id),
                                    }))
                                    setPrintData({
                                      voucherNo: d.invoice_no, saleId: d.id, type: 'SALE', date: d.date_ad,
                                      paymentMode: d.payment_mode, partyName: d.party_name,
                                      extra: { ...partyExtra(d.party_id, d), issuedAt: d.created_at },
                                      items: printItems,
                                      subtotal: grossSubtotal, discountAmt, ccAmount: Number(d.cc_amount||0),
                                      roundOff: Number(d.round_off) || 0,
                                      netTotal: Number(d.net_total), paidAmount: Number(d.paid_amount), dueAmount: Number(d.due_amount),
                                      ...balanceFieldsFromSale(d),
                                    })
                                  } catch (e: any) { error('Print failed', e.message) }
                                }}
                              >Print</Button>
                              {s.status === 'cancelled' && (s as any).cancel_return?.return_no && (
                      <Button variant="secondary" size="sm" onClick={() => navigate(`${PATHS.SALES_RETURNS}?search=${encodeURIComponent((s as any).cancel_return.return_no)}`)}>Return {(s as any).cancel_return.return_no}</Button>
                    )}
                    {s.status === 'active' && canUpdateParty && getSaleLock(s).canEditParty && (
                                <Button variant="secondary" size="sm" icon={<User size={13}/>} style={{ marginLeft: 4 }}
                                  onClick={() => setUpdatePartySale(s)}
                                >Update Party</Button>
                              )}
                              {s.status === 'active' && getSaleLock(s).canCancel && can('sales.cancel') && (
                                <Button variant="danger" size="sm" style={{ marginLeft: 4 }} onClick={() => openCancel(s.id)}>Cancel</Button>
                              )}
                              {s.status === 'active' && getSaleLock(s).locked && (
                                <span className="sil-chip" style={{ marginLeft: 6, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                  title={getSaleLock(s).reasons.join(' ')}><Lock size={12}/> {getSaleLock(s).label}</span>
                              )}
                            </td>
                          </tr>
                        ))
                      : <tr><td colSpan={9}><Empty message={(dFrom || dTo) ? "No sales found in this date range" : "No sales found"}/></td></tr>
                  }
                </tbody>
              </table>
            </div>
            <Pagination page={page} total={total} limit={LIMIT} onChange={setPage}/>
          </div>

          {/* ── MOBILE: card list ───────────────────────────────────── */}
          <div className="sil-mobile-list">
            {loading ? (
              <div className="sil-loading">
                {[1,2,3,4,5].map(i => <div key={i} className="sil-card sil-card-skeleton"/>)}
              </div>
            ) : sales.length === 0 ? (
              <Empty message={(dFrom || dTo) ? "No sales found in this date range" : "No sales found"}/>
            ) : (
              sales.map(s => (
                <div
                  key={s.id}
                  className="sil-card"
                  onClick={() => setDetailId(s.id)}
                >
                  {/* Top row: invoice no + total */}
                  <div className="sil-card-top">
                    <span className="sil-card-invno">{s.invoice_no}</span>
                    <span className="sil-card-total">{fmt(s.net_total)}</span>
                  </div>

                  {/* Customer + date row (read-only, same as desktop). */}
                  <div className="sil-card-sub">
                    <span className="sil-card-customer">{s.party_name || ''}</span>
                    <span className="sil-card-date">{formatDisplayDate(s.date_ad, dateMode)}</span>
                  </div>

                  {/* Chips row: mode, status, paid, due */}
                  <div className="sil-card-chips">
                    <Badge status={s.payment_mode}/>
                    <Badge status={s.status}/>
                    {Number(s.paid_amount) > 0 && (
                      <span className="sil-chip sil-chip-paid">Paid {fmt(s.paid_amount)}</span>
                    )}
                    {Number(s.due_amount) > 0 && (
                      <span className="sil-chip sil-chip-due">Due {fmt(s.due_amount)}</span>
                    )}
                    <PostingStatusBadge sourceType="SALE" sourceId={s.id} compact/>
                  </div>

                  {/* Action buttons — stop propagation so tap doesn't open detail */}
                  <div className="sil-card-actions" onClick={e => e.stopPropagation()}>
                    <Button
                      variant="secondary" size="sm" icon={<Printer size={13}/>}
                      onClick={async () => {
                        try {
                          const res = await salesAPI.get(s.id)
                          const d = res.data.data
                          // d.subtotal is already net-of-discount (see routes/sales.js) and
                          // the API has no discount total — recover both for display from
                          // the actual saved item amounts, same as the post-sale print path.
                          // (Run this against the real saved `amount` BEFORE the map below
                          // overwrites it with the gross qty*rate display value.)
                          const { grossSubtotal, discountAmt } = derivePrintDiscount(d.items || [])
                          const printItems = (d.items||[]).map((it: any) => ({
                            product_name: it.product_name, batch_no: it.batch_no, expiry: it.expiry,
                            qty: Number(it.qty), bonus: Number(it.bonus)||0, rate: Number(it.rate),
                            discount_pct: Number(it.discount_pct)||0, cc_pct: Number(it.cc_pct)||0,
                            cc_amount: Number(it.cc_amount)||0, amount: grossItemAmount(it.qty, it.rate),
                      mrp: it.mrp != null ? Number(it.mrp) : mrpOf(it.product_id),
                      unit: it.unit || unitOf(it.product_id),
                          }))
                          setPrintData({
                            voucherNo: d.invoice_no, saleId: d.id, type: 'SALE', date: d.date_ad,
                            paymentMode: d.payment_mode, partyName: d.party_name,
                                      extra: { ...partyExtra(d.party_id, d), issuedAt: d.created_at },
                            items: printItems,
                            subtotal: grossSubtotal, discountAmt, ccAmount: Number(d.cc_amount||0),
                            roundOff: Number(d.round_off) || 0,
                            netTotal: Number(d.net_total), paidAmount: Number(d.paid_amount), dueAmount: Number(d.due_amount),
                            ...balanceFieldsFromSale(d),
                          })
                        } catch (e: any) { error('Print failed', e.message) }
                      }}
                    >Print</Button>
                    {s.status === 'active' && canUpdateParty && getSaleLock(s).canEditParty && (
                      <Button variant="secondary" size="sm" icon={<User size={13}/>} onClick={() => setUpdatePartySale(s)}>Update Party</Button>
                    )}
                    {s.status === 'active' && getSaleLock(s).canCancel && can('sales.cancel') && (
                      <Button variant="danger" size="sm" icon={<XCircle size={13}/>} onClick={() => openCancel(s.id)}>Cancel</Button>
                    )}
                    {s.status === 'active' && getSaleLock(s).locked && (
                      <span className="sil-chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        title={getSaleLock(s).reasons.join(' ')}><Lock size={12}/> {getSaleLock(s).label}</span>
                    )}
                  </div>
                </div>
              ))
            )}
            <Pagination page={page} total={total} limit={LIMIT} onChange={setPage}/>
          </div>
        </div>
      )}

      {/* ── Detail modal — IDENTICAL to original ──────────────────────── */}
      <Modal
        open={!!detailId} onClose={() => setDetailId(null)}
        title={detail ? `Invoice: ${detail.invoice_no}` : 'Loading…'} size="lg"
        footer={detail && (
          <Button variant="primary" size="sm" icon={<Printer size={13}/>}
            onClick={() => {
              const d = detail; setDetailId(null)
              // Same recovery as the list/mobile print paths above, so the
              // detail-modal print shows the same Subtotal/Discount/CC Charge
              // breakdown instead of silently omitting them. Run against the
              // real saved `amount` BEFORE the map below overwrites it with
              // the gross qty*rate display value.
              const { grossSubtotal, discountAmt } = derivePrintDiscount(d.items || [])
              const printItems = (d.items||[]).map((it: any) => ({
                product_name: it.product_name, batch_no: it.batch_no, expiry: it.expiry,
                qty: Number(it.qty), bonus: Number(it.bonus)||0, rate: Number(it.rate),
                discount_pct: Number(it.discount_pct)||0, cc_pct: Number(it.cc_pct)||0,
                cc_amount: Number(it.cc_amount)||0, amount: grossItemAmount(it.qty, it.rate),
                      mrp: it.mrp != null ? Number(it.mrp) : mrpOf(it.product_id),
                      unit: it.unit || unitOf(it.product_id),
              }))
              setTimeout(() => setPrintData({
                voucherNo: d.invoice_no, saleId: d.id, type: 'SALE', date: d.date_ad,
                paymentMode: d.payment_mode, partyName: d.party_name,
                                      extra: { ...partyExtra(d.party_id, d), issuedAt: d.created_at },
                items: printItems,
                subtotal: grossSubtotal, discountAmt, ccAmount: Number(d.cc_amount||0),
                netTotal: Number(d.net_total), paidAmount: Number(d.paid_amount), dueAmount: Number(d.due_amount),
                ...balanceFieldsFromSale(d),
                roundOff: Number(d.round_off) || 0,
              }), 50)
            }}
          >Print Invoice</Button>
        )}
      >
        {detail && (
          <div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-4">
              {[
                ['Party', detail.party_name], ['Date', formatDisplayDate(detail.date_ad, dateMode)],
                ['Payment', detail.payment_mode], ['Status', ''],
                ['Round Off', fmt(detail.round_off ?? 0)],
                ['Net Total', fmt(detail.net_total)], ['Due', fmt(detail.due_amount)],
              ].map(([label, val], i) => (
                <div key={i} className="bg-[var(--surface-2)] rounded-lg p-3">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] mb-1">{label}</div>
                  {label === 'Status' ? <Badge status={detail.status}/> : <div className="font-semibold text-sm text-[var(--text)]">{val}</div>}
                </div>
              ))}
            </div>
            <div className="table-card">
              <table className="erp-table items-table">
                <thead><tr>
                  <th>Product</th><th>Batch</th><th>Expiry</th>
                  <th className="td-right">Qty</th><th className="td-right">Rate</th><th className="td-right">Amount</th>
                </tr></thead>
                <tbody>
                  {(detail.items||[]).map((it, i) => (
                    <tr key={i}>
                      <td>{it.product_name}</td>
                      <td className="td-mono">{it.batch_no||'—'}</td>
                      <td className="td-mono">{it.expiry||'—'}</td>
                      <td className="td-right">{it.qty}</td>
                      <td className="td-right">{fmt(it.rate)}</td>
                      <td className="td-right font-semibold">{fmt(it.amount)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  {Number(detail.round_off) !== 0 && (
                    <tr>
                      <td colSpan={5} className="text-right font-semibold text-xs pr-3 text-[var(--text-3)]">ROUND OFF</td>
                      <td className="td-right font-semibold text-xs text-[var(--text-3)]">
                        {Number(detail.round_off) > 0 ? '+' : '−'}{fmt(Math.abs(Number(detail.round_off)))}
                      </td>
                    </tr>
                  )}
                  <tr>
                    <td colSpan={5} className="text-right font-bold text-sm pr-3">NET TOTAL</td>
                    <td className="td-right font-bold text-brand">{fmt(detail.net_total)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )}
      </Modal>

      {/* ── Dialogs — IDENTICAL to original ──────────────────────────── */}
      <ProductNotFoundDialog code={notFoundCode} onClose={closeNotFoundDialog} />
      <ProductNotFoundDialog
        code={accountMismatchMsg}
        onClose={closeAccountMismatchDialog}
        title="QR Code Not Valid Here"
        message={accountMismatchMsg ?? undefined}
      />
      <DiscountReviewModal
        open={discountModalOpen}
        onClose={() => setDiscountModalOpen(false)}
        scope={discountScope}
        rows={rows}
        products={products}
        subtotal={subtotal}
        invoiceDiscount={invoiceDiscount}
        onInvoiceDiscountChange={setInvoiceDiscount}
        companyDiscounts={companyDiscounts}
        onCompanyDiscountChange={(key, entry) => setCompanyDiscounts(prev => ({ ...prev, [key]: entry }))}
        productDiscounts={productDiscounts}
        onProductDiscountChange={(rowId, entry) => setProductDiscounts(prev => ({ ...prev, [rowId]: entry }))}
        onClearAll={handleClearDiscount}
        onPost={handlePostClick}
        posting={saving}
      />
      <ConfirmDialog
        open={confirmPost}
        onClose={() => setConfirmPost(false)}
        onConfirm={onSubmit}
        title="Create Sale"
        message="Are you sure you want to create this sale? This will update your inventory and accounts."
      />
      <Modal
        open={!!confirmCancel} onClose={closeCancel} size="sm"
        title={cancelResult ? 'Invoice cancelled' : 'Cancel Invoice'}
        footer={cancelResult ? (
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirmCancel(null)}>Close</Button>
            <Button variant="primary" size="sm" data-testid="cancel-view-return"
              onClick={() => { const no = cancelResult.sales_return_no; setConfirmCancel(null); navigate(`${PATHS.SALES_RETURNS}?search=${encodeURIComponent(no)}`) }}>
              View Sales Return
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" size="sm" onClick={closeCancel} disabled={cancelBusy}>Keep invoice</Button>
            <Button variant="danger" size="sm" data-testid="cancel-confirm" onClick={cancelSale} disabled={cancelBusy || cancelReason.trim().length < 3}>
              {cancelBusy ? 'Cancelling…' : 'Cancel invoice'}
            </Button>
          </>
        )}
      >
        {cancelResult ? (
          <div className="space-y-2 text-sm" data-testid="cancel-result">
            <div className="flex justify-between"><span className="text-[var(--text-3)]">Original invoice</span><b>{cancelResult.invoice_no}</b></div>
            <div className="flex justify-between"><span className="text-[var(--text-3)]">Status</span><b style={{ color: '#ef4444' }}>CANCELLED</b></div>
            <div className="flex justify-between"><span className="text-[var(--text-3)]">Sales Return No.</span><b data-testid="cancel-return-no">{cancelResult.sales_return_no}</b></div>
            <div className="flex justify-between"><span className="text-[var(--text-3)]">Credit value</span><b>{fmt(cancelResult.net_credit)}</b></div>
            <p className="text-xs text-[var(--text-3)]">Stock was returned to the original batches and the accounts were reversed. The invoice is kept for audit.</p>
          </div>
        ) : (() => {
          const t = sales.find(x => x.id === confirmCancel)
          const lock = t ? getSaleLock(t) : null
          return (
            <div className="space-y-3">
              <p className="text-sm text-[var(--text-2)]">
                {`Cancel ${t ? `invoice ${t.invoice_no} (${fmt(t.net_total)})` : 'this invoice'}? A Sales Return is created automatically: stock goes back to the original batches and the sale, VAT and customer account are reversed. The invoice itself is kept and marked cancelled. This cannot be undone.`}
                {lock?.hoursLeft != null ? ` After about ${lock.hoursLeft} more hour${lock.hoursLeft === 1 ? '' : 's'} the invoice locks.` : ''}
              </p>
              <label className="block text-xs font-semibold text-[var(--text-2)]">Cancellation reason *
                <textarea data-testid="cancel-reason" className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--surface)] p-2 text-sm" rows={3} maxLength={500}
                  value={cancelReason} onChange={e => setCancelReason(e.target.value)} disabled={cancelBusy} placeholder="e.g. wrong customer / customer cancelled the order" />
              </label>
              {cancelErr && <div role="alert" data-testid="cancel-error" className="rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-700">{cancelErr}</div>}
            </div>
          )
        })()}
      </Modal>
      <PrintPreviewModal
        data={printData} open={!!printData}
        onClose={() => setPrintData(null)}
        onNextBill={() => {
          setPrintData(null); setRows([newRow()]); setTender('')
          reset({ customer_id: '', date: new Date().toISOString().split('T')[0], payment_mode: '', notes: '' })
          setDiscountScope('invoice'); setInvoiceDiscount(emptyDiscount())
          setCompanyDiscounts({}); setProductDiscounts({})
          setMobileStep(1) // no-op on desktop
          requestAnimationFrame(() => unifiedInputRef.current?.focus())
        }}
      />
      {/* Fires automatically the moment a sale posts (printData is set in
          onSubmit above), independent of whether the print preview modal
          above is ever opened — see AutoCloudBackup.tsx. */}
      <AutoCloudBackup data={printData} />

      {showNewCustomer && (
        <QuickAddPartyModal
          type="customer"
          existingNames={customers.map(c => c.name)}
          onClose={() => setShowNewCustomer(false)}
          onSave={party => {
            setCustomers(prev => prev.some(x => x.id === party.id) ? prev : [...prev, party])
            setValue('customer_id', party.id)
            setShowNewCustomer(false)
            // No extra focus call needed — the existing customerId watcher
            // above already collapses the accordion and focuses the
            // product search the moment customer_id goes from '' to a
            // real value, regardless of whether that came from the
            // <select> or from here.
          }}
        />
      )}

      {/* Update Party — Sale List row action (see canUpdateParty above).
          customers is the same list already loaded for the New Sale
          party selector; the modal filters it client-side, and the
          "add a new customer" flow (QuickAddPartyModal) is intentionally
          NOT offered here — reassigning a sale is not the moment to be
          creating a brand-new party. */}
      {updatePartySale && (
        <UpdatePartyModal
          sale={updatePartySale}
          customers={customers}
          onClose={() => setUpdatePartySale(null)}
          onSubmit={newPartyId => updateSaleParty(updatePartySale.id, newPartyId)}
        />
      )}
      {/* Step-up (PIN/password) dialog for Update Party, when the company
          has opted into requiring it — see useSensitiveConfirm above. */}
      {sensitiveConfirmDialog}

    </div>
  )
}

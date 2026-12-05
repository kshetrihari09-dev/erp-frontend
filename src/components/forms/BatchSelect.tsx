/**
 * BatchSelect.tsx
 *
 * Batch field for invoice rows (Sale + Purchase, desktop and mobile).
 *
 * Sale (`mode="sale"`, the default) — pick-only, unchanged from before:
 *   - The moment a row gets a product_id, its batches are fetched
 *     (cached — see useProductBatches.ts) and this field decides what
 *     happens next WITHOUT waiting for the user to click anything:
 *       0 batches  -> shows "No batches available", stays disabled.
 *                     (The Quantity field for this row disables itself
 *                     too — see QtyGate.tsx — so the row can't be
 *                     posted, using the existing qty>0 validation rather
 *                     than a new rule.)
 *       1 batch    -> BatchSelectionPopup opens automatically with that
 *                     batch pre-highlighted, so the user just needs to
 *                     press Enter or double-click it to confirm — the
 *                     batch, expiry, stock and rate are always shown for
 *                     a quick sanity check before it's locked in, even
 *                     when there's only one option.
 *       2+ batches -> BatchSelectionPopup opens automatically. The FEFO
 *                     batch is pre-highlighted (Enter selects it
 *                     immediately) but the user is always free to
 *                     arrow/click to a different one.
 *   - Picking a batch (Enter, double-click, or Tab in the popup) fills
 *     Batch + Expiry, closes the popup, and moves focus to this row's
 *     Quantity field.
 *   - Expired or out-of-stock batches are shown (so the reason a batch
 *     is unavailable is visible) but can't be picked — Enter/double-click
 *     on one is a no-op. This is a UI safeguard only; all real stock/
 *     expiry validation still happens exactly where it always has.
 *   - You can't sell a batch that doesn't exist yet, so typing a batch
 *     number freely isn't offered in this mode.
 *
 * Sales page only (`showHistory`): right after a product is picked, the Product History
 * window (ProductHistoryPopup) opens FIRST; closing it (Enter / Esc / Exit) opens the batch
 * popup described above. Scanned rows skip it so continuous scanning is never interrupted, and
 * so does the phone layout. Opening the batch popup by hand (trigger click / F4) goes straight
 * to batches, as before.
 *
 * Purchase (`mode="purchase"`) — freely enterable, since a purchase very
 * often introduces a brand-new batch number that has no existing stock
 * record at all (the normal case, not an edge case):
 *   - The field is always a plain, always-editable text input bound
 *     directly to batch_no — nothing here auto-disables or blocks typing
 *     just because the product has no batches yet.
 *   - A small "browse" button next to it opens the exact same
 *     BatchSelectionPopup used on Sale, for the (also common) case of
 *     adding more stock to an existing batch — picking one there still
 *     fills Batch + Expiry and moves on to Quantity, same as Sale.
 *   - Nothing is auto-opened or auto-selected on product pick, since
 *     typing a new batch is the primary path here, not picking one.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import useProductBatches from '@/hooks/useProductBatches'
import type { StockBatch } from '@/types'
import BatchSelectionPopup from './BatchSelectionPopup'
import ProductHistoryPopup from './ProductHistoryPopup'

interface Props {
  productId?:   string
  productName?: string   // optional — shown as the popup's subtitle
  value:        string                      // current batch_no
  onSelect:     (batch: StockBatch) => void
  /** Purchase mode only — fired on every keystroke as the user types a
   *  new batch number directly. Ignored/unused in "sale" mode. */
  onTextChange?: (text: string) => void
  className?:   string
  tabIndex?:    number
  /** "sale" (default) is pick-only; "purchase" is freely enterable —
   *  see file header. */
  mode?:        'sale' | 'purchase'
  /** Barcode-scan rows only (see InvoiceRowsTable's `_scanned` flag).
   *  When true AND exactly one batch exists, that batch is selected
   *  immediately without opening the popup — the whole point of
   *  continuous scanning is not stopping to confirm a single option.
   *  Default false/undefined: EVERY existing manual-entry behavior is
   *  completely unchanged, including showing the popup for a single
   *  batch so the user can see what they're confirming. */
  autoSelectSingle?: boolean
  /** Barcode-scan rows only. Called instead of the default "focus this
   *  row's Quantity field" behaviour once a batch is resolved (auto or
   *  via the popup) — SalesPage uses this to return focus to the
   *  barcode input instead, so scanning can continue uninterrupted. */
  onAutoResolved?: () => void
  /** When true, the trigger button itself is not shown (kept mounted but
   *  visually hidden) — used by SalesPage's compact mobile product card,
   *  which has no visible Batch/Expiry field at all and relies entirely
   *  on this component's existing auto-open-the-popup-on-product-select
   *  behavior above instead of the user tapping a trigger. The popup
   *  itself is a sibling of the trigger, not a child of it, so it's
   *  completely unaffected — still opens/positions exactly as it always
   *  has. Default false: every existing caller (desktop/tablet Sales,
   *  Purchase in both modes) is completely unchanged. */
  hideTrigger?: boolean
  /** Sales mobile only — one-tap batch picking in the popup (see BatchSelectionPopup). */
  tapToSelect?: boolean
  /** Sales mobile only. Fired once per fresh product pick when the visible instance finds
   *  the product has NO batches, so the page can still continue its flow (nothing else
   *  signals this case — there is no popup and no selection). Default: not called. */
  onNoBatches?: () => void
  /** Sales page (desktop / tablet layouts) only. When true, a fresh product pick first opens the
   *  Product History window and the batch popup follows once it is closed. Ignored for scanned
   *  rows (`autoSelectSingle`), phone tap-to-select, and Purchase mode. Default false: every
   *  other caller behaves exactly as before. */
  showHistory?: boolean
  /** Sale mode: this row's stable id. Lets BatchSelect tell "a product was just picked" from "this row came back after
   *  the form was unmounted and re-mounted" — see `handledPick`. */
  pickKey?: string | number
  /** Customer selected on the invoice; the history window shows only this party's sales.
   *  No party → the window is skipped. */
  historyPartyId?: string
}

/** Find the Quantity input in this same invoice row — desktop rows are
 *  <tr>, mobile rows are the .pmic card — and focus it. Both markups
 *  share the .pos-qty-input class (see QtyGate.tsx), so one selector
 *  covers both without the caller needing to wire anything up. */
function focusRowQty(el: HTMLElement | null) {
  requestAnimationFrame(() => {
    const row = el?.closest('tr, .pmic')
    const qty = row?.querySelector<HTMLInputElement>('.pos-qty-input')
    if (qty && !qty.disabled) {
      qty.focus()
      qty.select?.()
    }
  })
}

/** Sales pages render the desktop InvoiceRowsTable row AND the mobile
 *  .pmic card for the SAME row at the same time — only one is ever
 *  actually visible, the other is just `display: none` behind a CSS
 *  breakpoint (see globals.css's `.pos-desktop-only` / `.pos-mobile-items`
 *  rules, including the extra tablet/"two-step" breakpoints layered on
 *  top). That means, without this check, BOTH rows' BatchSelect instances
 *  independently auto-open their own BatchSelectionPopup the moment a
 *  product resolves batches — two stacked popups. Confirming a batch with
 *  Enter/Tab only reaches whichever popup's search input currently has
 *  focus, so the OTHER (hidden-trigger) instance's popup silently stays
 *  open, invisible-looking-but-not until it's dismissed with a mouse
 *  click, which doesn't require focus.
 *
 *  Rather than re-deriving every current/future CSS breakpoint in JS,
 *  this asks the DOM directly: `offsetParent` is null when the element
 *  (or any ancestor) is `display: none`, which is exactly how both the
 *  desktop-only and mobile-only wrappers are hidden here. Only the
 *  instance that's actually on screen is allowed to auto-act. */
function isRootVisible(el: HTMLElement | null): boolean {
  if (!el) return false
  return el.offsetParent !== null
}

/** Which product's batch pick has ALREADY been started for each invoice row (row id → product id).
 *
 *  Why this exists: the Sales page unmounts the whole invoice form when you switch to the Sales List tab, but keeps the
 *  invoice rows (that is what keeps unsaved billing data intact). Coming back re-mounts every row's BatchSelect with a
 *  brand-new `processedRef`, so — without this memory — every product already on the invoice looked like a product
 *  that had JUST been picked, and the Product History and Batch popups opened by themselves, even for rows whose
 *  batch was long since chosen. A row that is re-mounted with the same product it was last handled for is restored
 *  state, not a new pick.
 *
 *  Module-level on purpose: component state is exactly what is lost on unmount. Row ids are unique for the session
 *  (one shared counter in InvoiceRowsTable), the entry is dropped when the row's product is cleared, and it holds
 *  one short string per row. Callers that pass no `pickKey` (none in the Sales/Purchase flows) behave as before. */
const handledPick = new Map<string | number, string>()

export default function BatchSelect({
  productId, productName, value, onSelect, onTextChange, className, tabIndex, mode = 'sale',
  autoSelectSingle, onAutoResolved, hideTrigger, tapToSelect, onNoBatches, showHistory, historyPartyId, pickKey,
}: Props) {
  const { batches, loading } = useProductBatches(productId)

  // Sale-only safeguard: even though useProductBatches now clears stale
  // data the instant productId changes (see that file), this is a second,
  // belt-and-suspenders guarantee specifically for Sale — filter out any
  // batch whose product_id doesn't match the row's own selected product
  // before it can ever reach the popup or the auto-select/auto-open
  // logic below. Purchase's branch further down deliberately keeps using
  // the raw `batches` array untouched.
  const saleBatches = useMemo(
    () => (productId ? batches.filter(b => b.product_id === productId) : []),
    [batches, productId],
  )

  const [popupOpen, setPopupOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)

  const rootRef      = useRef<HTMLDivElement>(null)
  // Tracks which product_id this row has already auto-processed, so the
  // 0/1/many logic below runs exactly once per fresh product pick rather
  // than re-firing on every unrelated re-render. Sale mode only.
  const processedRef = useRef<string | undefined>(undefined)

  const selected = saleBatches.find(b => b.batch_no === value)

  function resolve(batch: StockBatch) {
    onSelect(batch)
    setPopupOpen(false)
    // Scanned rows: hand focus back to the barcode input instead of Qty,
    // so continuous scanning never has to detour through the row grid.
    // Every other row (onAutoResolved undefined) keeps the exact
    // pre-existing behaviour.
    if (onAutoResolved) onAutoResolved()
    else focusRowQty(rootRef.current)
  }

  /* ── Sale: auto-open the popup the moment a product resolves batches ───── */
  useEffect(() => {
    if (mode !== 'sale') return
    if (!productId) {                                  // product cleared → drop the history window, forget the row's pick
      processedRef.current = undefined
      if (pickKey != null) handledPick.delete(pickKey)
      setHistoryOpen(false)
      return
    }
    if (processedRef.current === productId) return
    // This row was already handled for this very product before it was re-mounted (e.g. back from the Sales List tab):
    // restored state — never a reason to open a popup.
    if (pickKey != null && handledPick.get(pickKey) === productId) { processedRef.current = productId; return }
    if (loading) return

    // This row exists twice in the DOM at once — this instance (desktop
    // table row or mobile card, whichever CSS is currently hiding) isn't
    // the one on screen right now, so it must not auto-open its own
    // popup or auto-select on top of the visible instance's. See
    // isRootVisible's doc comment above for why. Deliberately doesn't
    // touch processedRef: if this row later becomes the visible one for
    // the same productId (e.g. the visible instance still hasn't
    // resolved it), it should still get a chance to run this logic then.
    if (!isRootVisible(rootRef.current)) return

    processedRef.current = productId
    if (pickKey != null) handledPick.set(pickKey, productId)
    // A batch is already chosen for this row: nothing to pick, so nothing to open.
    if (value) return

    // Scanned rows with exactly one batch: select it immediately, no
    // popup — see the `autoSelectSingle` doc comment above. Every other
    // case (0, or 2+, or a manually-added row) behaves exactly as before.
    if (autoSelectSingle && saleBatches.length === 1) {
      resolve(saleBatches[0])
      return
    }

    // Every product with at least one batch opens the popup — one batch
    // just means the list has exactly one (pre-highlighted) row to
    // confirm with Enter/double-click, rather than skipping the popup.
    // 0 batches: nothing to auto-do — the trigger below shows the
    // "No batches available" state and stays disabled.
    if (saleBatches.length >= 1) {
      // Product History first (Sales desktop/tablet, manual picks only); its onClose opens the
      // batch popup. Everything else opens the batch popup immediately, as before.
      if (showHistory && historyPartyId && !autoSelectSingle && !tapToSelect) setHistoryOpen(true)
      else setPopupOpen(true)
    } else {
      onNoBatches?.()
    }
  }, [mode, productId, loading, saleBatches, autoSelectSingle, pickKey]) // eslint-disable-line react-hooks/exhaustive-deps

  /* ── Purchase: freely-typeable batch number + optional "browse existing" ── */
  if (mode === 'purchase') {
    return (
      <div ref={rootRef} className="bsp-trigger-wrap">
        <div className="flex gap-1.5 items-stretch">
          <input
            className={`flex-1 min-w-0 ${className || ''}`}
            value={value}
            tabIndex={tabIndex}
            placeholder={productId ? 'Type new or existing batch…' : '—'}
            disabled={!productId}
            onChange={e => onTextChange?.(e.target.value)}
          />
          <button
            type="button"
            className="pos-party-add-btn"
            style={{ width: 30 }}
            disabled={!productId || loading}
            onClick={() => setPopupOpen(true)}
            title="Browse existing batches for this product (F4)"
            aria-label="Browse existing batches"
          >
            <Search size={13} />
          </button>
        </div>

        {productId && (
          <BatchSelectionPopup
            open={popupOpen}
            productName={productName}
            batches={batches}
            selectedBatchNo={value}
            onSelect={resolve}
            onClose={() => setPopupOpen(false)}
          />
        )}
      </div>
    )
  }

  /* ── Sale: no product picked yet for this row ─────────────────────── */
  if (!productId) {
    return (
      <div ref={rootRef} className="bsp-trigger-wrap">
        <button
          type="button" className={`bsp-trigger bsp-trigger--empty ${className || ''}`} disabled tabIndex={tabIndex}
          style={hideTrigger ? { display: 'none' } : undefined}
        >—</button>
      </div>
    )
  }

  const noStock = !loading && saleBatches.length === 0

  return (
    <div ref={rootRef} className="bsp-trigger-wrap">
      <button
        type="button"
        className={[
          'bsp-trigger',
          className || '',
          noStock ? 'bsp-trigger--empty' : selected ? 'bsp-trigger--selected' : 'bsp-trigger--empty',
        ].filter(Boolean).join(' ')}
        tabIndex={tabIndex}
        disabled={noStock || loading}
        onClick={() => setPopupOpen(true)}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === ' ') {
            e.preventDefault()
            setPopupOpen(true)
          }
        }}
        style={hideTrigger ? { display: 'none' } : undefined}
      >
        {loading
          ? 'Loading…'
          : noStock
            ? 'No batches available'
            : selected
              // Just the batch number — the invoice row already has its own
              // dedicated Expiry column right next to this one showing the
              // same date, so embedding it here too was pure duplication
              // and made this (narrow) column cramped/truncated.
              ? selected.batch_no || '—'
              : 'Select batch…'}
      </button>

      {showHistory && (
        <ProductHistoryPopup
          open={historyOpen}
          productId={productId}
          productName={productName}
          partyId={historyPartyId}
          onClose={() => { setHistoryOpen(false); setPopupOpen(true) }}
        />
      )}

      <BatchSelectionPopup
        open={popupOpen}
        productName={productName}
        batches={saleBatches}
        selectedBatchNo={value}
        onSelect={resolve}
        onClose={() => setPopupOpen(false)}
        // See BatchSelectionPopup's `avoidAutoFocus` doc comment: only
        // scanned rows (autoSelectSingle truthy) skip the search box's
        // auto-focus, and only on touch devices — this is the popup that
        // can auto-open mid-scan with zero user tap, so it's the only
        // one that needs it.
        avoidAutoFocus={!!autoSelectSingle}
        tapToSelect={tapToSelect}
      />
    </div>
  )
}

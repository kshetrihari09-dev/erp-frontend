/**
 * documentProfile.ts — what differs between the four transaction documents, in ONE place.
 *
 * Sales, Purchase, Sales Return and Purchase Return all print through the same pipeline
 * (templateStore → PrintPreviewModal / Settings preview → InvoicePaper → InvoiceTemplate → layout). Every layout asks this
 * module — never `data.type === 'SALE'` — for:
 *   - the document title (per-document override from Settings → Printing, else the document's own default)
 *   - wording: party label, number label ("Invoice No" / "Bill No" / "Return No"), reference label (Original Invoice …)
 *   - which sales-only fields may print (customer balances, Division / transport / C-N / due-date boxes …)
 *   - which item columns apply (MRP, bonus, CC) and the extra totals rows (VAT incl., paid / due, settlement)
 *   - whether a chosen layout can be used for a document + paper size (layoutSupport / resolveLayout)
 *
 * Pure functions, no React, no store reads — safe to call from layouts, Settings and tests.
 */
import type { DocKind, TemplateConfig, TemplateLayout } from '@/store/templateStore'
import type { PrintData, PrintItem } from './InvoiceTemplate'
import type { PrintSize } from './usePrint'

export type { DocKind, TemplateLayout }

export const DOC_KINDS: DocKind[] = ['SALE', 'PURCHASE', 'SALE_RETURN', 'PURCHASE_RETURN']

/** 'always' = column printed whenever its Settings toggle is on (as before); 'ifData' = only when a line carries a value. */
type ColumnRule = 'always' | 'ifData' | 'never'

export interface DocProfile {
  kind:            DocKind
  /** Short name used in Settings (selector, title field). */
  label:           string
  defaultTitle:    string
  isReturn:        boolean
  /** Customer for sales documents, supplier for purchase documents. */
  partyNoun:       'Customer' | 'Supplier'
  /** Standard layout party heading (kept from the original layout). */
  partyHeading:    string
  /** Sold-To layout box heading. */
  soldToHeading:   string
  /** "Invoice No" / "Bill No" / "Return No". */
  numberLabel:     string
  /** "Invoice" / "Bill" / "Return" — prefix of the date labels in the Pharma and Boxed layouts ("Invoice Date" …). */
  docWord:         'Invoice' | 'Bill' | 'Return'
  /** Label for `PrintData.referenceNo`; null → the document has no reference line. */
  referenceLabel:  string | null
  /** Pharma / Boxed layout phone label ("Cus Pho No" is the original sales wording). */
  partyPhoneLabel: string
  /** Customer Previous / Current balance, Division / transport / C-N / payment-due boxes, Outstanding lines. */
  salesOnly:       boolean
  /** Label of the final amount in advanced layouts when it differs from the layout's own ("Net Credit" on returns). */
  netLabel?:       string
  mrp: ColumnRule; bonus: ColumnRule; cc: ColumnRule
  /** Third signature slot of the Sold-To layout. */
  thirdSignature:  string
}

export const DOC_PROFILES: Record<DocKind, DocProfile> = {
  SALE: {
    kind: 'SALE', label: 'Sales', defaultTitle: 'TAX INVOICE', isReturn: false, partyNoun: 'Customer',
    partyHeading: 'Bill To', soldToHeading: 'SOLD TO', numberLabel: 'Invoice No', docWord: 'Invoice', referenceLabel: 'Ref',
    partyPhoneLabel: 'Cus Pho No', salesOnly: true, mrp: 'always', bonus: 'always', cc: 'always',
    thirdSignature: 'Dispatched By'
  },
  PURCHASE: {
    kind: 'PURCHASE', label: 'Purchase', defaultTitle: 'PURCHASE BILL', isReturn: false, partyNoun: 'Supplier',
    partyHeading: 'Vendor', soldToHeading: 'SOLD BY', numberLabel: 'Bill No', docWord: 'Bill', referenceLabel: 'Ref',
    partyPhoneLabel: 'Sup Pho No', salesOnly: false, mrp: 'ifData', bonus: 'always', cc: 'always',
    thirdSignature: 'Received By'
  },
  SALE_RETURN: {
    kind: 'SALE_RETURN', label: 'Sales Return', defaultTitle: 'SALES RETURN NOTE', isReturn: true, partyNoun: 'Customer',
    partyHeading: 'Bill To', soldToHeading: 'RETURNED BY', numberLabel: 'Return No', docWord: 'Return', referenceLabel: 'Original Invoice',
    partyPhoneLabel: 'Cus Pho No', salesOnly: false, netLabel: 'Net Credit', mrp: 'ifData', bonus: 'ifData', cc: 'ifData',
    thirdSignature: 'Received By'
  },
  PURCHASE_RETURN: {
    kind: 'PURCHASE_RETURN', label: 'Purchase Return', defaultTitle: 'PURCHASE RETURN NOTE', isReturn: true, partyNoun: 'Supplier',
    partyHeading: 'Vendor', soldToHeading: 'RETURNED TO', numberLabel: 'Return No', docWord: 'Return', referenceLabel: 'Original Bill',
    partyPhoneLabel: 'Sup Pho No', salesOnly: false, netLabel: 'Net Credit', mrp: 'ifData', bonus: 'ifData', cc: 'ifData',
    thirdSignature: 'Dispatched By'
  },
}

/** Vouchers and the generic RETURN note are not one of the four transaction documents: standard layout only. */
const OTHER_TITLES: Record<string, string> = {
  RECEIPT: 'RECEIPT VOUCHER', PAYMENT: 'PAYMENT VOUCHER', JOURNAL: 'JOURNAL VOUCHER', RETURN: 'RETURN NOTE',
}

export function docKindOf(type: PrintData['type'] | string | undefined): DocKind | null {
  return type === 'SALE' || type === 'PURCHASE' || type === 'SALE_RETURN' || type === 'PURCHASE_RETURN' ? type : null
}

/** Profile of a document; vouchers (no profile) get the sale-style defaults so they keep printing exactly as before. */
export function profileOf(type: PrintData['type'] | string | undefined): DocProfile {
  const k = docKindOf(type)
  if (k) return DOC_PROFILES[k]
  return { ...DOC_PROFILES.SALE, kind: 'SALE', defaultTitle: OTHER_TITLES[String(type)] || String(type || ''), salesOnly: false,
    mrp: 'ifData', bonus: 'ifData', cc: 'ifData', partyHeading: 'Vendor', numberLabel: 'Invoice No', referenceLabel: 'Ref' }
}

/** The title printed on a document: its own override from Settings, else its default. Never another document's title. */
export function resolveDocTitle(tpl: Pick<TemplateConfig, 'docTitles'> | undefined, type: PrintData['type'] | string | undefined): string {
  const k = docKindOf(type)
  const custom = k ? tpl?.docTitles?.[k] : undefined
  return (custom || '').trim() || profileOf(type).defaultTitle
}

// ── layouts ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const LAYOUT_LABELS: Record<TemplateLayout, string> = {
  standard: 'Standard', pharma: 'Pharma (detailed)', boxed: 'Distributor (boxed)',
  soldto: 'Manufacturer (Sold To)', commercial: 'Commercial (Formulation)',
}

/** Document kinds each advanced layout can print. Every advanced layout adapts its headings / labels / fields to the
 *  document via the profile above, so each currently supports all four; narrow a list here to disable a layout for a
 *  document type — Settings greys it out and the print falls back to Standard with a visible notice. */
const LAYOUT_DOCS: Record<Exclude<TemplateLayout, 'standard'>, DocKind[]> = {
  pharma:     DOC_KINDS,
  boxed:      DOC_KINDS,
  soldto:     DOC_KINDS,
  commercial: DOC_KINDS,
}

export interface LayoutSupport { ok: boolean; reason?: string }

/** Whether `layout` can print `type` on `size`. The advanced layouts are A4 sheets (A5 prints as A4); thermal rolls always
 *  use the Standard layout. */
export function layoutSupport(layout: TemplateLayout | undefined, type: PrintData['type'] | string | undefined, size: PrintSize): LayoutSupport {
  // 'standard', blank or any value this version does not know (old saved settings) = the Standard layout, usable anywhere
  if (!layout || layout === 'standard' || !(layout in LAYOUT_DOCS)) return { ok: true }
  if (size !== 'a4') return { ok: false, reason: `${LAYOUT_LABELS[layout]} is an A4 layout — thermal paper prints the Standard layout.` }
  const k = docKindOf(type)
  if (!k) return { ok: false, reason: `${LAYOUT_LABELS[layout]} is not available for this document type — Standard layout is used.` }
  if (!LAYOUT_DOCS[layout].includes(k)) {
    return { ok: false, reason: `${LAYOUT_LABELS[layout]} is not available for ${DOC_PROFILES[k].label} documents — Standard layout is used.` }
  }
  return { ok: true }
}

/** The layout that will really print, and — when it differs from the one chosen in Settings — why. Never silent. */
export function resolveLayout(layout: TemplateLayout | undefined, type: PrintData['type'] | string | undefined, size: PrintSize, hasItems: boolean)
  : { layout: TemplateLayout; fallbackReason?: string } {
  const chosen = layout && layout in LAYOUT_DOCS ? layout : 'standard'
  if (chosen === 'standard') return { layout: 'standard' }
  const sup = layoutSupport(chosen, type, size)
  if (!sup.ok) return { layout: 'standard', fallbackReason: sup.reason }
  // advanced layouts are item grids: a document with no lines (vouchers) keeps the standard layout
  if (!hasItems) return { layout: 'standard' }
  return { layout: chosen }
}

// ── field helpers shared by the layouts ───────────────────────────────────────────────────────────────────────────

/** Party details. Sales pass them in `extra`; purchases / returns pass them on the document itself — accept both. */
export function partyOf(data: PrintData) {
  const x = data.extra || {}
  return {
    code:    x.partyCode || '',
    address: x.partyAddress || data.partyAddress || '',
    phone:   x.partyPhone   || data.partyPhone   || '',
    pan:     x.partyPan     || data.partyPan     || '',
  }
}

/** Whether an item column prints for this document: its rule from the profile, and — for 'ifData' — a line must carry it. */
export function columnApplies(profile: DocProfile, col: 'mrp' | 'bonus' | 'cc', items: PrintItem[] | undefined): boolean {
  const rule = profile[col]
  if (rule === 'never') return false
  if (rule === 'always') return true
  return (items || []).some(it =>
    col === 'mrp'   ? it.mrp != null
    : col === 'bonus' ? (Number(it.bonus) || 0) > 0
    : (Number(it.cc_amount) || 0) > 0 || (Number(it.cc_pct) || 0) > 0)
}

/** Totals rows every advanced layout appends in its own style: reversed VAT (returns), paid / due (purchases). */
export function extraTotalRows(data: PrintData): { label: string; value: number; tone?: 'green' | 'red' }[] {
  const rows: { label: string; value: number; tone?: 'green' | 'red' }[] = []
  if ((data.taxAmt ?? 0) > 0) rows.push({ label: 'VAT (incl.)', value: Number(data.taxAmt) })
  if (data.type === 'PURCHASE') {
    if ((data.paidAmount ?? 0) > 0) rows.push({ label: 'Paid', value: Number(data.paidAmount), tone: 'green' })
    if ((data.dueAmount ?? 0) > 0)  rows.push({ label: 'Balance Due', value: Number(data.dueAmount), tone: 'red' })
  }
  return rows
}

/** Settings → Font Size applied to the advanced layouts' own pixel sizes ('medium' = the reference sizes, unchanged). */
const FONT_SCALE = { small: 0.92, medium: 1, large: 1.1 } as const
export function fontScaler(size: TemplateConfig['fontSize'] | undefined) {
  const k = FONT_SCALE[size || 'medium'] ?? 1
  return (px: string | number): string => {
    const n = typeof px === 'number' ? px : parseFloat(px)
    return `${Math.round(n * k * 100) / 100}px`
  }
}

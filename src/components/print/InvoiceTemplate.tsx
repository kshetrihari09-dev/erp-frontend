/**
 * InvoiceTemplate.tsx — Print-safe invoice layout
 *
 * NOW DRIVEN BY TemplateConfig from templateStore.
 * Every TemplateConfig flag controls what renders.
 *
 * Rules:
 *   - ONLY inline styles with literal colour values
 *   - NO CSS variables — they resolve to nothing in print context
 *   - NO Tailwind classes
 */
import { forwardRef } from 'react'
import { printLabelStyle } from './PrintLabelLine'
import { fmt } from '@/utils'
import { formatDisplayDate } from '@/utils/dateSystem'
import useUIStore from '@/store/uiStore'
import type { Company } from '@/types'
import { DEFAULT_TPL, type TemplateConfig } from '@/store/templateStore'
import { profileOf, resolveDocTitle, resolveLayout, columnApplies } from './documentProfile'
import { saleBalancesOf, formatBalanceRs } from './saleBalances'
import PharmaInvoiceTemplate from './PharmaInvoiceTemplate'
import BoxedInvoiceTemplate from './BoxedInvoiceTemplate'
import SoldToInvoiceTemplate from './SoldToInvoiceTemplate'
import CommercialInvoiceTemplate from './CommercialInvoiceTemplate'

export interface PrintData {
  voucherNo:    string
  type:         'SALE' | 'PURCHASE' | 'RECEIPT' | 'PAYMENT' | 'JOURNAL' | 'RETURN' | 'SALE_RETURN' | 'PURCHASE_RETURN'
  date:         string
  dateBS?:      string
  narration?:   string
  referenceNo?: string
  status?:      string
  partyName?:   string
  partyAddress?:string
  partyPhone?:  string
  partyPan?:    string
  items?:       PrintItem[]
  subtotal?:    number
  discountAmt?: number
  ccAmount?:    number
  /** VAT already included in the total (e.g. reversed VAT on a sales return). >0 → an informational row is rendered. */
  taxAmt?:      number
  /** Human-readable settlement line (sales return: "Adjusted against receivable", "Cash refund", …). */
  settlement?:  string
  /** Amount added/subtracted to reach a whole-number Grand Total. Positive
   *  rounds up, negative rounds down. Omitted or 0 → no row is rendered. */
  roundOff?:    number
  netTotal:     number
  paidAmount?:  number
  dueAmount?:   number
  paymentMode?: string
  /** Sales invoices with a customer: the customer's balance immediately before this invoice, and after it
   *  (Previous + this invoice − paid). Supplied by the server and printed as given — see saleBalances.ts. */
  previousBalance?: number
  currentBalance?:  number
  company?:     Company | null
  /** Set only for a sale created by the offline sync queue that hasn't
   *  reached the server yet (see src/offline/) — voucherNo in that case
   *  is the temporary "OFFLINE-xxxxxx" reference (offline/idGen.ts), NOT
   *  a real invoice number. Drives the banner + relabeled "Invoice No"
   *  row below so a printed copy can never be mistaken for the final
   *  tax invoice (requirement #9). Once synced, re-printing from the
   *  Sales list uses the server's real record and this is simply absent. */
  offlinePending?: boolean
  /** Id of the saved sales invoice. Present → prints of this document are counted on the server (see PrintPreviewModal)
   *  and labelled ORIGINAL / COPY OF ORIGINAL - n. Absent (purchases, vouchers, offline-pending sales) → no label. */
  saleId?: string
  /** The label to print on this document ("ORIGINAL" / "COPY OF ORIGINAL - 1" …). Set by PrintPreviewModal from the
   *  server's print number — never by callers. Drawn inside each layout (see PrintLabelLine) so every layout and paper size shows it. */
  printLabel?: string
  /** Extra document details used ONLY by the Pharma invoice layout (PharmaInvoiceTemplate). The standard
   *  layout ignores all of it, so filling these in never changes how the standard invoice prints. */
  extra?: PrintExtra
}

export interface PrintExtra {
  partyCode?:    string
  partyAddress?: string
  partyPhone?:   string
  partyPan?:     string
  /** Who issued the invoice (printed under "For: <company>"); defaults to the signed-in user. */
  preparedBy?:   string
  /** ISO timestamp the invoice was created — drives the "Invoice Issue Date" time; defaults to now. */
  issuedAt?:     string
  /** n in "*RE-PRINT[n]"; omitted/0 on the first print. */
  reprintCount?: number
  /** Boxed / Sold-To layouts only — printed blank when absent. */
  division?:     string
  dueDate?:      string
  msoName?:      string
  transport?:    string
  challanNo?:    string
  challanDate?:  string
  cases?:        string
  cnNo?:         string
  cnDate?:       string
  /** @deprecated unused — invoices print `previousBalance` / `currentBalance` on PrintData instead. */
  outstanding?:  number
}

export interface PrintItem {
  product_name: string
  batch_no?:    string
  expiry?:      string
  qty:          number
  bonus?:       number
  rate:         number
  discount_pct?:number
  cc_pct?:      number
  cc_amount?:   number
  amount:       number
  /** Pharma layout only: product's printed M.R.P., pack size (default 1) and HS code (blank if unset). */
  mrp?:         number
  pack?:        number | string
  hs_code?:     string
  /** Boxed layout only: unit shown in the "Unit" column (e.g. Str., Pcs). */
  unit?:        string
}

const FONT_SIZES = { small: '11px', medium: '13px', large: '15px' }
const FONT_SIZES_TH = { small: '9px',  medium: '10px', large: '11px' }

interface InvoiceTemplateProps {
  data:        PrintData
  size?:       'a4' | 'thermal-80' | 'thermal-58'
  copyLabel?:  string
  tpl?:        TemplateConfig
}

/** The original (standard) layout — unchanged. */
// eslint-disable-next-line react/display-name
const StandardInvoiceTemplate = forwardRef<HTMLDivElement, InvoiceTemplateProps>(({ data, size = 'a4', copyLabel = 'ORIGINAL', tpl = DEFAULT_TPL }, ref) => {
  // Print/preview dates follow the same app-wide AD/BS toggle as the
  // Sales/Purchase/Voucher lists and forms — this is the one place that
  // formatting is applied for every printed document, regardless of module.
  const { dateMode } = useUIStore()
  const isA4      = size === 'a4'
  const isThermal = size.startsWith('thermal')
  const co        = data.company
  const hasItems  = (data.items?.length ?? 0) > 0
  const balances  = saleBalancesOf(data)        // Previous / Current Balance — customer sales invoices only
  const accent    = tpl.primaryColor || '#1d4ed8'
  const baseFontSize = isA4
    ? FONT_SIZES[tpl.fontSize]
    : FONT_SIZES_TH[tpl.fontSize]

  // Document title: this document type's own override from Settings, else its own default (see documentProfile.ts)
  const docTitle = resolveDocTitle(tpl, data.type)
  const profile  = profileOf(data.type)
  const showBonusCol = tpl.showBonus && columnApplies(profile, 'bonus', data.items)
  const showCCCol    = tpl.showCC    && columnApplies(profile, 'cc', data.items)

  const s = {
    wrap: {
      fontFamily: "'Segoe UI', Arial, sans-serif",
      fontSize:   baseFontSize,
      color:      '#000',
      background: '#fff',
      width:      isA4 ? '100%' : size === 'thermal-80' ? '74mm' : '54mm',
      padding:    isA4 ? '0' : '3mm',
      lineHeight: '1.5',
    } as React.CSSProperties,
    copyLabel: {
      textAlign: 'right' as const,
      fontSize: '9px',
      color: '#555',
      marginBottom: '4px',
    },
    header: {
      textAlign: 'center' as const,
      borderBottom: `2px solid ${accent}`,
      paddingBottom: isA4 ? '10px' : '5px',
      marginBottom:  isA4 ? '10px' : '5px',
    },
    companyName: {
      fontSize: isA4 ? '20px' : '14px',
      fontWeight: 'bold' as const,
      letterSpacing: '0.5px',
      color: accent,
    },
    companyDetail: {
      fontSize: '11px',
      color: '#333',
      marginTop: '2px',
    },
    typeTitle: {
      textAlign: 'center' as const,
      fontWeight: 'bold' as const,
      fontSize: isA4 ? '14px' : '11px',
      marginBottom: isA4 ? '10px' : '5px',
      textDecoration: 'underline',
      letterSpacing: '0.5px',
      color: '#000',
    },
    metaRow: {
      display: 'flex' as const,
      justifyContent: 'space-between' as const,
      marginBottom: isA4 ? '12px' : '6px',
    },
    metaLabel: {
      color: '#555',
      fontWeight: '500' as const,
      paddingRight: '8px',
      fontSize: '11px',
    },
    metaVal: {
      fontWeight: 'bold' as const,
      fontSize: '11px',
      color: '#000',
    },
    table: {
      width: '100%',
      borderCollapse: 'collapse' as const,
      fontSize: isA4 ? '12px' : '9px',
      marginBottom: isA4 ? '12px' : '6px',
      border: '1px solid #000',
    },
    th: {
      padding: '5px 5px',
      background: accent + '18',
      borderBottom: `1.5px solid ${accent}`,
      borderRight: '1px solid #ccc',
      fontWeight: 'bold' as const,
      color: '#000',
      fontSize: isA4 ? '11px' : '9px',
    },
    td: {
      padding: '4px 5px',
      borderBottom: '1px solid #eee',
      borderRight: '1px solid #eee',
      color: '#000',
      verticalAlign: 'top' as const,
    },
    tdRight: {
      padding: '4px 5px',
      borderBottom: '1px solid #eee',
      borderRight: '1px solid #eee',
      textAlign: 'right' as const,
      color: '#000',
      fontWeight: '500' as const,
    },
    totalLabel: {
      paddingRight: '16px',
      color: '#444',
      fontWeight: '500' as const,
      fontSize: isA4 ? '12px' : '10px',
    },
    totalVal: {
      textAlign: 'right' as const,
      color: '#000',
      fontSize: isA4 ? '12px' : '10px',
    },
    grandTotal: {
      borderTop: `2px solid ${accent}`,
      fontWeight: 'bold' as const,
      fontSize: isA4 ? '14px' : '11px',
    },
    sigLine: {
      borderTop: '1.5px solid #000',
      width: '130px',
      marginBottom: '4px',
    },
    footer: {
      textAlign: 'center' as const,
      fontSize: '10px',
      color: '#555',
      marginTop: isA4 ? '16px' : '8px',
      borderTop: `1px solid ${accent}`,
      paddingTop: '6px',
    },
  }

  return (
    <div ref={ref} style={s.wrap}>
      {/* Copy label — a sale's server-issued ORIGINAL / COPY OF ORIGINAL - n takes this top-right line */}
      {data.printLabel
        ? <div data-print-label style={printLabelStyle(isA4)}>{data.printLabel}</div>
        : <div style={s.copyLabel}>{copyLabel}</div>}

      {/* ── Company header ──────────────────────────────────────────────── */}
      <div style={s.header}>
        {tpl.showLogo && (co as any)?.logo_url && (
          <img src={(co as any).logo_url} alt="" style={{ display: 'block', margin: '0 auto 4px', maxWidth: isA4 ? 80 : 48, maxHeight: isA4 ? 70 : 40, objectFit: 'contain' }} />
        )}
        {tpl.showCompanyName && co?.name && (
          <div style={s.companyName}>{co.name}</div>
        )}
        {tpl.showAddress && (co as any)?.address && (
          <div style={s.companyDetail}>{(co as any).address}</div>
        )}
        {tpl.showPhone && (co as any)?.phone && (
          <div style={s.companyDetail}>Tel: {(co as any).phone}</div>
        )}
        {tpl.showPAN && co?.pan_no && (
          <div style={s.companyDetail}>PAN: {co.pan_no}</div>
        )}
      </div>

      {/* ── Document title ──────────────────────────────────────────────── */}
      <div style={s.typeTitle}>{docTitle}</div>

      {/* ── Offline-pending banner (see PrintData.offlinePending) ────────── */}
      {data.offlinePending && (
        <div style={{
          textAlign: 'center', fontWeight: 'bold', color: '#92400e',
          background: '#fef3c7', border: '1px solid #d97706',
          borderRadius: 4, padding: isA4 ? '6px 10px' : '3px 5px',
          fontSize: isA4 ? '11px' : '9px', marginBottom: isA4 ? '10px' : '5px',
        }}>
          ⚠ OFFLINE COPY — PENDING SYNC. NOT A FINAL INVOICE.
        </div>
      )}

      {/* ── Header meta ─────────────────────────────────────────────────── */}
      {isA4 ? (
        <div style={s.metaRow}>
          <div style={{ flex: 1 }}>
            {data.partyName && (
              <>
                <div style={{ fontSize: '10px', color: '#666', marginBottom: '2px' }}>
                  {profile.partyHeading}
                </div>
                <div style={{ fontWeight: 'bold', fontSize: '13px', color: '#000' }}>{data.partyName}</div>
                {data.partyAddress && <div style={{ fontSize: '11px', color: '#333' }}>{data.partyAddress}</div>}
                {data.partyPhone   && <div style={{ fontSize: '11px', color: '#333' }}>Tel: {data.partyPhone}</div>}
                {data.partyPan     && <div style={{ fontSize: '11px', color: '#333' }}>PAN: {data.partyPan}</div>}
              </>
            )}
          </div>
          <div>
            <table style={{ fontSize: '11px' }}>
              <tbody>
                <tr>
                  <td style={s.metaLabel}>{data.offlinePending ? 'Offline Ref:' : `${profile.numberLabel}:`}</td>
                  <td style={s.metaVal}>{data.voucherNo}</td>
                </tr>
                <tr>
                  <td style={s.metaLabel}>Date ({dateMode}):</td>
                  <td style={s.metaVal}>{formatDisplayDate(data.date, dateMode)}</td>
                </tr>
                {tpl.showDateBS && data.dateBS && (
                  <tr>
                    <td style={s.metaLabel}>Date (BS):</td>
                    <td style={s.metaVal}>{data.dateBS}</td>
                  </tr>
                )}
                {data.paymentMode && (
                  <tr>
                    <td style={s.metaLabel}>Payment:</td>
                    <td style={{ ...s.metaVal, textTransform: 'capitalize' }}>{data.paymentMode}</td>
                  </tr>
                )}
                {data.referenceNo && (
                  <tr>
                    <td style={s.metaLabel}>{profile.referenceLabel || 'Ref'}:</td>
                    <td style={s.metaVal}>{data.referenceNo}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div style={{ fontSize: '9px', marginBottom: '4px', color: '#000' }}>
          <div><b>{data.offlinePending ? 'Offline Ref:' : 'No:'}</b> {data.voucherNo} &nbsp; <b>Date:</b> {formatDisplayDate(data.date, dateMode)}</div>
          {tpl.showDateBS && data.dateBS && <div><b>BS:</b> {data.dateBS}</div>}
          {data.partyName   && <div><b>Party:</b> {data.partyName}</div>}
          {data.referenceNo && <div><b>{profile.referenceLabel || 'Ref'}:</b> {data.referenceNo}</div>}
          {data.paymentMode && <div style={{ textTransform: 'capitalize' }}><b>Mode:</b> {data.paymentMode}</div>}
        </div>
      )}

      {/* ── Items table ─────────────────────────────────────────────────── */}
      {hasItems && (
        <table style={s.table}>
          <thead>
            <tr>
              <th style={{ ...s.th, width: '24px', textAlign: 'center' }}>#</th>
              <th style={{ ...s.th, textAlign: 'left' }}>Item</th>
              {!isThermal && tpl.showBatch  && <th style={{ ...s.th, width: '65px' }}>Batch</th>}
              {!isThermal && tpl.showExpiry && <th style={{ ...s.th, width: '65px' }}>Expiry</th>}
              <th style={{ ...s.th, width: '40px', textAlign: 'right' }}>Qty</th>
              {!isThermal && showBonusCol && <th style={{ ...s.th, width: '40px', textAlign: 'right' }}>Bonus</th>}
              <th style={{ ...s.th, width: '70px', textAlign: 'right' }}>Rate</th>
              {!isThermal && showCCCol    && <th style={{ ...s.th, width: '55px', textAlign: 'right' }}>CC Amt</th>}
              <th style={{ ...s.th, width: '80px', textAlign: 'right', borderRight: 'none' }}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {data.items!.map((item, i) => (
              <tr key={i}>
                <td style={{ ...s.td, textAlign: 'center' }}>{i + 1}</td>
                <td style={s.td}>
                  <div style={{ fontWeight: '500', color: '#000' }}>{item.product_name}</div>
                  {isThermal && tpl.showBatch && item.batch_no && (
                    <div style={{ fontSize: '8px', color: '#555' }}>Batch: {item.batch_no}</div>
                  )}
                  {isThermal && tpl.showExpiry && item.expiry && (
                    <div style={{ fontSize: '8px', color: '#555' }}>Exp: {item.expiry}</div>
                  )}
                </td>
                {!isThermal && tpl.showBatch && (
                  <td style={s.td}>{item.batch_no || '—'}</td>
                )}
                {!isThermal && tpl.showExpiry && (
                  <td style={s.td}>{item.expiry || '—'}</td>
                )}
                <td style={{ ...s.td, textAlign: 'right' }}>{item.qty}</td>
                {!isThermal && showBonusCol && (
                  <td style={{ ...s.td, textAlign: 'right' }}>{item.bonus || '—'}</td>
                )}
                <td style={{ ...s.td, textAlign: 'right' }}>{fmt(item.rate)}</td>
                {!isThermal && showCCCol && (
                  <td style={{ ...s.td, textAlign: 'right' }}>
                    {item.cc_amount ? fmt(item.cc_amount) : '—'}
                  </td>
                )}
                <td style={{ ...s.tdRight, borderRight: 'none' }}>{fmt(item.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {/* ── Totals ──────────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: isA4 ? '16px' : '8px' }}>
        <table style={{ fontSize: isA4 ? '12px' : '10px', minWidth: isA4 ? '200px' : '130px' }}>
          <tbody>
            {(data.subtotal !== undefined && data.subtotal !== data.netTotal) && (
              <tr><td style={s.totalLabel}>Subtotal</td><td style={s.totalVal}>{fmt(data.subtotal)}</td></tr>
            )}
            {(data.discountAmt ?? 0) > 0 && (
              <tr>
                <td style={{ ...s.totalLabel, color: '#c00' }}>Discount</td>
                <td style={{ ...s.totalVal, color: '#c00' }}>−{fmt(data.discountAmt)}</td>
              </tr>
            )}
            {(data.ccAmount ?? 0) > 0 && (
              <tr><td style={s.totalLabel}>CC Charge</td><td style={s.totalVal}>{fmt(data.ccAmount)}</td></tr>
            )}
            {(data.taxAmt ?? 0) > 0 && (
              <tr><td style={s.totalLabel}>VAT (incl.)</td><td style={s.totalVal}>{fmt(data.taxAmt)}</td></tr>
            )}
            {(data.roundOff ?? 0) !== 0 && (
              <tr>
                <td style={s.totalLabel}>Round Off</td>
                <td style={s.totalVal}>
                  {(data.roundOff ?? 0) > 0 ? '+' : '−'}{fmt(Math.abs(data.roundOff ?? 0))}
                </td>
              </tr>
            )}
            <tr style={s.grandTotal}>
              <td style={{ ...s.totalLabel, paddingTop: '6px', color: accent, fontWeight: 'bold' }}>TOTAL</td>
              <td style={{ ...s.totalVal, paddingTop: '6px', color: accent, fontWeight: 'bold' }}>{fmt(data.netTotal)}</td>
            </tr>
            {data.settlement && (
              <tr><td colSpan={2} style={{ ...s.totalLabel, textAlign: 'right', fontStyle: 'italic' }}>{data.settlement}</td></tr>
            )}
            {(data.paidAmount ?? 0) > 0 && (
              <tr>
                <td style={{ ...s.totalLabel, color: '#16a34a' }}>Paid</td>
                <td style={{ ...s.totalVal, color: '#16a34a' }}>{fmt(data.paidAmount)}</td>
              </tr>
            )}
            {(data.dueAmount ?? 0) > 0 && (
              <tr>
                <td style={{ ...s.totalLabel, color: '#c00', fontWeight: 'bold' }}>Balance Due</td>
                <td style={{ ...s.totalVal, color: '#c00', fontWeight: 'bold' }}>{fmt(data.dueAmount)}</td>
              </tr>
            )}
            {balances && (
              <>
                <tr>
                  <td style={{ ...s.totalLabel, paddingTop: '6px', borderTop: '1px solid #bbbbbb', whiteSpace: 'nowrap' }}>Previous Balance</td>
                  <td style={{ ...s.totalVal, paddingTop: '6px', borderTop: '1px solid #bbbbbb', whiteSpace: 'nowrap' }}>{formatBalanceRs(balances.previousBalance)}</td>
                </tr>
                <tr>
                  <td style={{ ...s.totalLabel, fontWeight: 'bold', whiteSpace: 'nowrap' }}>Current Balance</td>
                  <td style={{ ...s.totalVal, fontWeight: 'bold', whiteSpace: 'nowrap' }}>{formatBalanceRs(balances.currentBalance)}</td>
                </tr>
              </>
            )}
          </tbody>
        </table>
      </div>

      {/* ── Narration ───────────────────────────────────────────────────── */}
      {tpl.showNotes && data.narration && (
        <div style={{ fontSize: '10px', color: '#333', marginBottom: '8px', borderTop: '1px solid #ccc', paddingTop: '6px' }}>
          <b>Narration:</b> {data.narration}
        </div>
      )}

      {/* ── Signature lines — A4 only ────────────────────────────────────── */}
      {isA4 && tpl.showSignature && (
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '32px', borderTop: '1px solid #ccc', paddingTop: '16px' }}>
          {['Prepared By', 'Checked By', 'Authorised By'].map(label => (
            <div key={label} style={{ textAlign: 'center', fontSize: '10px', color: '#333' }}>
              <div style={s.sigLine}/>
              {label}
            </div>
          ))}
        </div>
      )}

      {/* ── Footer ──────────────────────────────────────────────────────── */}
      <div style={s.footer}>
        {tpl.showThankYou && (
          <div>{tpl.thankYouMessage}</div>
        )}
        <div style={{ opacity: 0.7, fontSize: '9px', marginTop: 2 }}>
          {isThermal
            ? `${data.voucherNo} • ${formatDisplayDate(data.date, dateMode)}`
            : `Printed: ${new Date().toLocaleString()}`
          }
        </div>
        {tpl.footerText && (
          <div style={{ opacity: 0.7, fontSize: '9px', marginTop: 2 }}>{tpl.footerText}</div>
        )}
      </div>
    </div>
  )
})

/**
 * Public entry point (used by the print preview, Settings preview and cloud backup).
 * Picks the layout chosen in Settings → Printing for ANY transaction document (Sales, Purchase, Sales Return, Purchase
 * Return) — the layouts adapt their headings, party / reference labels, columns and totals to the document through
 * documentProfile.ts. A layout that cannot print this document / paper size (e.g. an A4 layout on a thermal roll) falls
 * back to Standard explicitly: resolveLayout() reports why, and the print preview + Settings show it (never silent).
 */
// eslint-disable-next-line react/display-name
const InvoiceTemplate = forwardRef<HTMLDivElement, InvoiceTemplateProps>((props, ref) => {
  const size = props.size ?? 'a4'
  const { layout } = resolveLayout(props.tpl?.layout, props.data.type, size === 'a4' ? 'a4' : size, (props.data.items?.length ?? 0) > 0)
  const copyLabel = props.copyLabel
  // The label (if any) is drawn INSIDE each layout, as its first top-right line (see PrintLabelLine), so there is no wrapper:
  // the ref is still the layout's own root, which print / PDF clone.
  if (layout === 'pharma')      return <PharmaInvoiceTemplate ref={ref} data={props.data} copyLabel={copyLabel} tpl={props.tpl} />
  if (layout === 'commercial')  return <CommercialInvoiceTemplate ref={ref} data={props.data} copyLabel={copyLabel} tpl={props.tpl} />
  if (layout === 'soldto')      return <SoldToInvoiceTemplate ref={ref} data={props.data} copyLabel={copyLabel} tpl={props.tpl} />
  if (layout === 'boxed')       return <BoxedInvoiceTemplate ref={ref} data={props.data} copyLabel={copyLabel} tpl={props.tpl} />
  return <StandardInvoiceTemplate ref={ref} {...props} copyLabel={copyLabel} />
})

export default InvoiceTemplate

/**
 * InvoiceDetailView — the body of the "All Invoices" detail popup.
 *
 * Shows EVERYTHING GET /sales/:id returns: customer, invoice/voucher/payment info, every item column (batch, expiry, MRP,
 * qty, bonus, rate, disc %, C.C %, C.C amount, amount), the totals, previous/current balance, and every sales return /
 * cancellation made against the invoice.
 *
 * Display only. Nothing here changes how an invoice is calculated or posted: money figures are printed exactly as the server
 * saved them. The one derived pair — gross subtotal and discount — comes from derivePrintDiscount(), the SAME helper the
 * printed invoice uses (the header discount column is never filled; discount lives inside each line's saved amount).
 */
import type { ReactNode } from 'react'
import { User, FileText, Package, CreditCard, RotateCcw, Ban, Cpu } from 'lucide-react'
import { Badge } from '@/components/ui'
import { fmt } from '@/utils'
import { formatDisplayDate } from '@/utils/dateSystem'
import { derivePrintDiscount } from '@/components/forms/discount/discountUtils'
import { formatBalanceRs } from '@/components/print/saleBalances'
import type { Sale, SaleReturnSummary } from '@/types'

const blank = (v: unknown) => v == null || v === ''
const txt = (v: unknown) => (blank(v) ? '—' : String(v))
const n = (v: unknown) => Number(v) || 0
/** Display only: DECIMAL columns arrive as "10.0000" / "5.00" — show 10 / 5. The stored value is never altered. */
const q = (v: unknown) => (blank(v) ? '—' : String(Number(v)))
const money = (v: unknown) => (blank(v) ? '—' : fmt(n(v)))
const day = (v?: string | null) => (v ? String(v).slice(0, 10) : '—')
const stamp = (v?: string | null) => (v ? new Date(v).toLocaleString() : '—')
const cap = (s?: string | null) => (s ? s.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()) : '—')

function Section({ icon, title, children, className = '' }: { icon: ReactNode; title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 sm:p-4 ${className}`}>
      <h3 className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-[var(--text-3)] mb-3">
        <span className="text-brand">{icon}</span>{title}
      </h3>
      {children}
    </section>
  )
}

function Field({ label, children, wide = false, mono = false }: { label: string; children: ReactNode; wide?: boolean; mono?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? 'sm:col-span-2' : ''}`}>
      <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] mb-0.5">{label}</div>
      <div className={`text-sm font-medium text-[var(--text)] break-words ${mono ? 'font-mono text-xs' : ''}`}>{children}</div>
    </div>
  )
}

function Row({ label, value, strong = false, muted = false, tone }: { label: string; value: ReactNode; strong?: boolean; muted?: boolean; tone?: 'brand' | 'danger' }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 py-1.5 ${strong ? 'border-t-2 border-[var(--border)] mt-1 pt-2.5' : 'border-b border-[var(--border)]/60'}`}>
      <span className={`text-xs ${strong ? 'font-bold uppercase tracking-wide' : 'font-semibold'} ${muted ? 'text-[var(--text-4)]' : 'text-[var(--text-3)]'}`}>{label}</span>
      <span className={`tabular-nums text-right ${strong ? 'text-base font-bold' : 'text-sm font-semibold'} ${tone === 'brand' ? 'text-brand' : tone === 'danger' ? 'text-red-600' : 'text-[var(--text)]'}`}>{value}</span>
    </div>
  )
}

/** Fixed responsive width for the pinned Product column: a long name wraps inside it instead of widening the column until the other columns can no longer be reached by swiping. */
const PRODUCT_COL = { width: 'clamp(130px, 38vw, 280px)', whiteSpace: 'normal', overflowWrap: 'anywhere' } as const

const returnKind = (r: SaleReturnSummary) => r.is_cancellation ? 'Invoice cancellation' : r.return_type === 'direct' ? 'Direct return' : 'Against invoice'

export default function InvoiceDetailView({ detail, dateMode }: { detail: Sale; dateMode: 'AD' | 'BS' | 'BOTH' }) {
  const items = detail.items || []
  const returns = detail.returns || []
  const { grossSubtotal, discountAmt } = derivePrintDiscount(items as never[])
  const cancelled = detail.status === 'cancelled'
  const hasBalances = detail.previous_balance != null && detail.current_balance != null
  const sum = (k: 'qty' | 'bonus' | 'cc_amount' | 'amount') => items.reduce((s, it) => s + n((it as never)[k]), 0)
  const credited = returns.filter(r => r.status === 'posted').reduce((s, r) => s + n(r.net_credit), 0)

  return (
    <div className="space-y-3 sm:space-y-4" data-testid="invoice-detail">
      {/* headline figures */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
        <div className="rounded-xl bg-[var(--surface-2)] p-3"><div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] mb-1">Status</div><Badge status={detail.status} /></div>
        <div className="rounded-xl bg-[var(--surface-2)] p-3"><div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] mb-1">Net Total</div><div className="font-bold text-base text-brand tabular-nums">{fmt(n(detail.net_total))}</div></div>
        <div className="rounded-xl bg-[var(--surface-2)] p-3"><div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] mb-1">Paid</div><div className="font-bold text-base tabular-nums">{fmt(n(detail.paid_amount))}</div></div>
        <div className="rounded-xl bg-[var(--surface-2)] p-3"><div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] mb-1">Due</div><div className={`font-bold text-base tabular-nums ${n(detail.due_amount) > 0 ? 'text-red-600' : ''}`}>{fmt(n(detail.due_amount))}</div></div>
      </div>

      {cancelled && (
        <div role="alert" className="rounded-xl border border-red-300 bg-red-50 dark:bg-red-950/30 p-3 sm:p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-red-700 mb-2"><Ban size={15} /> This invoice was cancelled</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <Field label="Cancelled on">{stamp(detail.cancelled_at)}</Field>
            <Field label="Cancelled by">{txt(detail.cancelled_by_name)}</Field>
            <Field label="Reason" wide>{txt(detail.cancel_reason)}</Field>
            {detail.cancel_return && <Field label="Cancellation return">{detail.cancel_return.return_no} · {day(detail.cancel_return.return_date)} · credit {money(detail.cancel_return.net_credit)}</Field>}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4">
        <Section icon={<User size={13} />} title="Customer">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3">
            <Field label="Name" wide>{detail.party_id ? txt(detail.party_name) : 'Walk-in / cash customer'}</Field>
            <Field label="Code">{txt(detail.party_code)}</Field>
            <Field label="Telephone">{txt(detail.party_phone)}</Field>
            <Field label="Email">{txt(detail.party_email)}</Field>
            <Field label="PAN">{txt(detail.party_pan)}</Field>
            <Field label="Address" wide>{txt(detail.party_address)}</Field>
            <Field label="Credit limit">{money(detail.party_credit_limit)}</Field>
            <Field label="Credit days">{blank(detail.party_credit_days) ? '—' : q(detail.party_credit_days)}</Field>
          </div>
        </Section>

        <Section icon={<FileText size={13} />} title="Invoice">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3">
            <Field label="Invoice No">{txt(detail.invoice_no)}</Field>
            <Field label="Date">{formatDisplayDate(detail.date_ad, dateMode)}</Field>
            <Field label="Date (AD)">{day(detail.date_ad)}</Field>
            <Field label="Date (BS)">{txt(detail.date_bs)}</Field>
            <Field label="Voucher No">{txt(detail.voucher_no)}</Field>
            <Field label="Reference No">{txt(detail.reference_no)}</Field>
            <Field label="Created by">{txt(detail.created_by_name)}</Field>
            <Field label="Created at">{stamp(detail.created_at)}</Field>
            <Field label="Last updated">{stamp(detail.updated_at)}</Field>
            <Field label="Notes" wide>{txt(detail.notes)}</Field>
          </div>
        </Section>
      </div>

      <Section icon={<Package size={13} />} title={`Items (${items.length})`}>
        <p className="md:hidden text-[11px] text-[var(--text-4)] mb-2">Swipe sideways to see every column.</p>
        <div className="overflow-x-auto -mx-1 px-1 rounded-lg border border-[var(--border)]" style={{ WebkitOverflowScrolling: 'touch' }} tabIndex={0} role="region" aria-label="Invoice items">
          <table className="erp-table items-table" style={{ minWidth: 1020 }}>
            <thead><tr>
              <th style={{ width: 34 }}>#</th>
              <th style={{ position: 'sticky', left: 0, background: 'var(--surface-2)', zIndex: 1 }}><div style={PRODUCT_COL}>Product</div></th>
              <th>Batch</th><th>Expiry</th>
              <th className="td-right">MRP</th><th className="td-right">Qty</th><th className="td-right">Bonus</th><th className="td-right">Rate</th>
              <th className="td-right">Disc %</th><th className="td-right">C.C %</th><th className="td-right">C.C Amount</th><th className="td-right">Amount</th>
            </tr></thead>
            <tbody>
              {items.length === 0 && <tr><td colSpan={12} className="text-center text-[var(--text-4)] py-4">No items.</td></tr>}
              {items.map((it, i) => (
                <tr key={it.id || i} data-testid="detail-item">
                  <td className="text-[var(--text-4)]">{i + 1}</td>
                  <td style={{ position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1 }}>
                    <div style={PRODUCT_COL}>
                      <div className="font-medium">{it.product_name}</div>
                      {(it.product_code || it.manufacturer || it.unit) && (
                        <div className="text-[11px] text-[var(--text-4)]">{[it.product_code, it.manufacturer, it.unit].filter(Boolean).join(' · ')}</div>
                      )}
                    </div>
                  </td>
                  <td className="td-mono">{txt(it.batch_no)}</td>
                  <td className="td-mono">{blank(it.expiry) ? day(it.expiry_date) : it.expiry}</td>
                  <td className="td-right">{money(it.mrp)}</td>
                  <td className="td-right">{q(it.qty)}</td>
                  <td className="td-right">{n(it.bonus) ? q(it.bonus) : '—'}</td>
                  <td className="td-right">{fmt(n(it.rate))}</td>
                  <td className="td-right">{n(it.discount_pct) ? q(it.discount_pct) : '—'}</td>
                  <td className="td-right">{n(it.cc_pct) ? q(it.cc_pct) : '—'}</td>
                  <td className="td-right">{n(it.cc_amount) ? fmt(n(it.cc_amount)) : '—'}</td>
                  <td className="td-right font-semibold">{fmt(n(it.amount))}</td>
                </tr>
              ))}
            </tbody>
            {items.length > 0 && (
              <tfoot><tr>
                <td colSpan={5} className="text-right font-bold text-xs pr-3 text-[var(--text-3)]">TOTAL</td>
                <td className="td-right font-bold">{sum('qty')}</td><td className="td-right font-bold">{sum('bonus') || '—'}</td>
                <td colSpan={3} /><td className="td-right font-bold">{sum('cc_amount') ? fmt(sum('cc_amount')) : '—'}</td><td className="td-right font-bold">{fmt(sum('amount'))}</td>
              </tr></tfoot>
            )}
          </table>
        </div>
      </Section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4">
        <Section icon={<CreditCard size={13} />} title="Payment & balance">
          <Row label="Payment mode" value={cap(detail.payment_mode)} />
          <Row label="Reference no" value={txt(detail.reference_no)} />
          <Row label="Paid" value={fmt(n(detail.paid_amount))} />
          <Row label="Due" value={fmt(n(detail.due_amount))} tone={n(detail.due_amount) > 0 ? 'danger' : undefined} />
          {hasBalances
            ? <>
                <Row label="Previous balance" value={formatBalanceRs(n(detail.previous_balance))} />
                <Row label="Current balance" value={formatBalanceRs(n(detail.current_balance))} strong />
                {detail.balance_source && <div className="text-[10px] text-[var(--text-4)] mt-1">Balance source: {detail.balance_source}</div>}
              </>
            : <div className="text-xs text-[var(--text-4)] mt-2">No customer balance — this is a walk-in / cash invoice.</div>}
        </Section>

        <Section icon={<FileText size={13} />} title="Totals">
          <Row label="Subtotal (qty × rate)" value={fmt(grossSubtotal)} />
          <Row label="Discount" value={`−${fmt(discountAmt)}`} muted={!discountAmt} />
          <Row label="C.C Charge" value={fmt(n(detail.cc_amount))} muted={!n(detail.cc_amount)} />
          <Row label="VAT" value={fmt(n(detail.vat_amount))} muted={!n(detail.vat_amount)} />
          {n(detail.discount_amount) > 0 && <Row label="Invoice-level discount (saved)" value={`−${fmt(n(detail.discount_amount))}`} />}
          <Row label="Invoice subtotal (saved)" value={fmt(n(detail.subtotal))} muted />
          <Row label="Round off" value={`${n(detail.round_off) >= 0 ? '+' : '−'}${fmt(Math.abs(n(detail.round_off)))}`} muted={!n(detail.round_off)} />
          <Row label="Net total" value={fmt(n(detail.net_total))} strong tone="brand" />
        </Section>
      </div>

      <Section icon={<RotateCcw size={13} />} title={`Sales returns & cancellation (${returns.length})`}>
        {returns.length === 0
          ? <div className="text-sm text-[var(--text-4)]">{cancelled ? 'No return record is linked to this cancellation.' : 'No sales returns have been made against this invoice.'}</div>
          : (
            <>
              <p className="md:hidden text-[11px] text-[var(--text-4)] mb-2">Swipe sideways to see every column.</p>
              <div className="overflow-x-auto rounded-lg border border-[var(--border)]" tabIndex={0} role="region" aria-label="Sales returns">
                <table className="erp-table items-table" style={{ minWidth: 1180 }}>
                  <thead><tr>
                    <th>Return No</th><th>Date</th><th>Type</th><th>Status</th><th>Reason</th><th>Settlement</th>
                    <th className="td-right">Goods</th><th className="td-right">Discount</th><th className="td-right">C.C</th><th className="td-right">VAT</th><th className="td-right">Round off</th>
                    <th className="td-right">Net credit</th><th className="td-right">Applied to invoice</th><th className="td-right">Customer credit</th><th className="td-right">Refund</th>
                  </tr></thead>
                  <tbody>
                    {returns.map(r => (
                      <tr key={r.id} data-testid="detail-return">
                        <td className="td-mono font-semibold">{r.return_no}</td>
                        <td>{day(r.return_date)}</td>
                        <td>{returnKind(r)}</td>
                        <td><Badge status={r.status}>{cap(r.status)}</Badge></td>
                        <td className="min-w-[140px]">{txt(r.cancel_reason || r.return_reason || r.void_reason)}</td>
                        <td>{cap(r.settlement)}</td>
                        <td className="td-right">{money(r.goods_amount)}</td><td className="td-right">{money(r.discount_amount)}</td><td className="td-right">{money(r.cc_amount)}</td>
                        <td className="td-right">{money(r.tax_amount)}</td><td className="td-right">{money(r.round_off)}</td>
                        <td className="td-right font-semibold">{money(r.net_credit)}</td><td className="td-right">{money(r.applied_to_invoice)}</td>
                        <td className="td-right">{money(r.customer_credit)}</td><td className="td-right">{money(r.refund_amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr>
                    <td colSpan={11} className="text-right font-bold text-xs pr-3 text-[var(--text-3)]">TOTAL CREDITED (POSTED RETURNS)</td>
                    <td className="td-right font-bold">{fmt(credited)}</td><td colSpan={3} />
                  </tr></tfoot>
                </table>
              </div>
              {returns.filter(r => (r.items || []).length > 0).map(r => (
                <div key={r.id} className="mt-3">
                  <div className="text-xs font-semibold text-[var(--text-3)] mb-1">{r.return_no} — returned items{r.narration ? ` · ${r.narration}` : ''}</div>
                  <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                    <table className="erp-table items-table" style={{ minWidth: 720 }}>
                      <thead><tr><th>Product</th><th>Batch</th><th>Expiry</th><th className="td-right">Qty</th><th className="td-right">Bonus</th><th className="td-right">Rate</th><th className="td-right">Disc %</th><th className="td-right">C.C %</th><th className="td-right">C.C Amount</th><th className="td-right">Credit</th></tr></thead>
                      <tbody>
                        {(r.items || []).map((li, i) => (
                          <tr key={i}>
                            <td>{li.product_name}</td><td className="td-mono">{txt(li.batch_no)}</td><td className="td-mono">{txt(li.expiry)}</td>
                            <td className="td-right">{q(li.qty)}</td><td className="td-right">{n(li.bonus) ? q(li.bonus) : '—'}</td><td className="td-right">{money(li.rate)}</td>
                            <td className="td-right">{n(li.discount_pct) ? q(li.discount_pct) : '—'}</td><td className="td-right">{n(li.cc_pct) ? q(li.cc_pct) : '—'}</td>
                            <td className="td-right">{n(li.cc_amount) ? money(li.cc_amount) : '—'}</td><td className="td-right font-semibold">{money(li.net_amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </>
          )}
      </Section>

      <Section icon={<Cpu size={13} />} title="System details" className="bg-[var(--surface-2)]">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3">
          <Field label="Invoice ID" mono>{txt(detail.id)}</Field>
          <Field label="Voucher ID" mono>{txt(detail.voucher_id)}</Field>
          <Field label="Device ID" mono>{txt(detail.device_id)}</Field>
          <Field label="Offline sync ID" mono>{txt(detail.client_txn_id)}</Field>
        </div>
      </Section>
    </div>
  )
}

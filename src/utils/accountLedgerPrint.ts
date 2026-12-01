/**
 * accountLedgerPrint.ts — complete, print-ready A4 "ACCOUNT LEDGER" report for ONE account (Trial Balance ledger popup).
 *
 * Nothing is calculated here. Every figure (opening / running / closing balance, total debit / credit) is exactly what the
 * existing General Ledger API (GET /accounting/ledger/:id → ReportingEngine.ledger) returns. This module only
 *   1. collects EVERY page of that API (fetchAllLedgerPages) and refuses to hand back an incomplete / inconsistent set, and
 *   2. lays the result out as a standalone HTML document (buildAccountLedgerPrintHtml) that is printed through the same
 *      hidden-iframe utility the Trial Balance print uses (printHtmlDocument) — so the background page is never printed.
 */
import { fmt } from '@/utils'
import { escapeHtml } from '@/utils/trialBalancePrint'
import { formatAccountBalance, num } from '@/utils/accountBalance'
import type { AccountLedgerResponse, AccountLedgerRow } from '@/types'

/** Rows requested per API call while collecting the full ledger. */
export const PRINT_FETCH_PAGE_SIZE = 500
/** Hard stop so a runaway / looping server can never hang the browser. */
const MAX_PAGES = 400

export type LedgerPageFetcher = (page: number, limit: number) => Promise<AccountLedgerResponse>

const cents = (v: unknown) => Math.round(num(v) * 100)

/**
 * Walk every page of the ledger and return page 1's envelope (opening / closing / totals — which the server reports for the
 * WHOLE window on every page) with ALL rows concatenated in server order.
 *
 * Safety checks (any failure throws — an incomplete ledger is never printed):
 *  • pages are requested one after another, never in parallel;
 *  • the window totals / closing balance must be identical on every page (data changed mid-fetch otherwise);
 *  • collected row count must equal the API's `total`;
 *  • Σ debit and Σ credit of the collected rows must equal the API's total_debit / total_credit;
 *  • the last running balance must equal the API's closing balance.
 */
export async function fetchAllLedgerPages(
  fetchPage: LedgerPageFetcher,
  opts: { pageSize?: number; isCancelled?: () => boolean; onProgress?: (loaded: number, total: number) => void } = {},
): Promise<AccountLedgerResponse> {
  const limit = opts.pageSize ?? PRINT_FETCH_PAGE_SIZE
  const first = await fetchPage(1, limit)
  const total = num(first.total)
  const rows: AccountLedgerRow[] = [...(first.rows ?? [])]
  opts.onProgress?.(rows.length, total)

  const pages = Math.max(1, Math.ceil(total / limit))
  if (pages > MAX_PAGES) throw new Error('This ledger is too large to print in one go. Narrow the date range and try again.')

  for (let p = 2; p <= pages; p++) {
    if (opts.isCancelled?.()) throw new Error('Cancelled')
    const next = await fetchPage(p, limit)
    if (num(next.total) !== total
      || cents(next.total_debit) !== cents(first.total_debit) || cents(next.total_credit) !== cents(first.total_credit)
      || cents(next.closing_balance) !== cents(first.closing_balance) || cents(next.opening_balance) !== cents(first.opening_balance)) {
      throw new Error('The ledger changed while it was being prepared. Please try printing again.')
    }
    rows.push(...(next.rows ?? []))
    opts.onProgress?.(rows.length, total)
  }

  const sumDr = rows.reduce((s, r) => s + cents(r.debit), 0)
  const sumCr = rows.reduce((s, r) => s + cents(r.credit), 0)
  const lastRunning = rows.length ? cents(rows[rows.length - 1].running_balance) : cents(first.opening_balance)
  if (rows.length !== total || sumDr !== cents(first.total_debit) || sumCr !== cents(first.total_credit) || lastRunning !== cents(first.closing_balance)) {
    throw new Error('The ledger could not be loaded completely, so it was not printed. Please try again.')
  }
  return { ...first, rows, total, page: 1, limit: rows.length }
}

export interface AccountLedgerPrintInput {
  ledger: AccountLedgerResponse
  account: { account_code: string; name: string }
  company?: { name?: string; address?: string; phone?: string; email?: string; pan_no?: string; registration_no?: string } | null
  fiscalYear?: string
  from: string | undefined
  to: string
  /** Formats a YYYY-MM-DD string with the app's current date system (AD / BS). */
  formatDate: (d: string | null | undefined) => string
  printedBy?: string
  generatedAt?: Date
}

/** Signed (Dr − Cr) balance → "40,000 Dr" / "5,000 Cr" / "0" — the same helper the popup uses. */
const bal = (n: unknown) => formatAccountBalance({ net_balance: (n as number | string | null | undefined) ?? 0 }).text
/** Display-only split of the one signed figure the API returns into its Dr / Cr side. */
const drSide = (n: unknown) => (num(n) > 0 ? fmt(num(n)) : '')
const crSide = (n: unknown) => (num(n) < 0 ? fmt(-num(n)) : '')

export function buildAccountLedgerPrintHtml(i: AccountLedgerPrintInput): string {
  const l = i.ledger
  const when = (i.generatedAt ?? new Date()).toLocaleString()
  const c = i.company ?? {}
  const details = [c.address, c.phone && `Tel: ${c.phone}`, c.email, c.pan_no && `PAN: ${c.pan_no}`, c.registration_no && `Reg. No: ${c.registration_no}`].filter(Boolean).map(escapeHtml).join(' &nbsp;|&nbsp; ')
  const period = `${i.from ? i.formatDate(i.from) : 'Beginning'} — ${i.formatDate(i.to)}`

  const body = l.rows.map(r => `<tr>
    <td class="nw">${escapeHtml(i.formatDate(r.entry_date ? String(r.entry_date).slice(0, 10) : null))}</td>
    <td class="mono">${escapeHtml(r.voucher_no || r.reference_no || '—')}${r.voucher_type || r.event_type ? `<div class="vt">${escapeHtml(r.voucher_type || r.event_type)}</div>` : ''}</td>
    <td class="part">${escapeHtml(r.description || r.party_name || '—')}${r.party_name && r.description ? `<div class="vt">${escapeHtml(r.party_name)}</div>` : ''}${r.is_edited ? ' <span class="vt">(Edited)</span>' : ''}</td>
    <td class="num">${num(r.debit) > 0 ? fmt(r.debit) : ''}</td>
    <td class="num">${num(r.credit) > 0 ? fmt(r.credit) : ''}</td>
    <td class="num b">${escapeHtml(bal(r.running_balance))}</td></tr>`).join('')

  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>Account Ledger — ${escapeHtml(i.account.account_code)} ${escapeHtml(i.account.name)}</title><style>
  *{box-sizing:border-box}
  body{font-family:Arial,Helvetica,sans-serif;font-size:10.5px;color:#111;background:#fff;margin:0}
  .co{text-align:center;margin-bottom:6px} .co h1{font-size:17px;margin:0} .co .d{color:#444;font-size:9.5px;margin-top:2px}
  .title{text-align:center;font-size:14px;font-weight:700;letter-spacing:.12em;margin:8px 0 8px;padding:4px 0;border-top:1.5px solid #111;border-bottom:1.5px solid #111}
  .meta{width:100%;border-collapse:collapse;margin-bottom:8px} .meta td{border:0;padding:1.5px 4px;vertical-align:top}
  .meta .k{color:#555;white-space:nowrap;width:1%} .meta .v{font-weight:600;overflow-wrap:anywhere}
  .ob{width:100%;border-collapse:collapse;margin:0 0 8px;page-break-inside:avoid} .ob th,.ob td{border:1px solid #999;padding:3px 6px;text-align:right}
  .ob th{background:#f1f3f5;font-size:9px;text-transform:uppercase;letter-spacing:.04em}
  .ob caption{caption-side:top;text-align:left;font-weight:700;padding-bottom:2px}
  table.t{width:100%;border-collapse:collapse;table-layout:fixed}
  table.t th,table.t td{border-bottom:1px solid #ddd;padding:3px 5px;text-align:left;vertical-align:top}
  table.t th{background:#f1f3f5;border-top:1px solid #999;border-bottom:1px solid #999;font-size:9px;text-transform:uppercase;letter-spacing:.04em}
  table.t thead{display:table-header-group} table.t tfoot{display:table-footer-group}
  tr{page-break-inside:avoid;break-inside:avoid}
  .num{text-align:right!important;font-variant-numeric:tabular-nums;white-space:nowrap} .b{font-weight:700}
  .nw{white-space:nowrap} .mono{font-family:Consolas,monospace;overflow-wrap:anywhere}
  .part{overflow-wrap:anywhere;word-break:break-word} .vt{color:#666;font-size:9px}
  .open td{background:#f8f9fa;font-style:italic}
  .empty{text-align:center;color:#666;padding:14px!important}
  table.t tfoot td{font-weight:700;border-top:2px solid #111;border-bottom:2px solid #111;background:#f8f9fa}
  .sum{width:100%;border-collapse:collapse;margin-top:12px;page-break-inside:avoid;break-inside:avoid} .sum caption{caption-side:top;text-align:left;font-weight:700;padding-bottom:2px}
  .sum th,.sum td{border:1px solid #999;padding:3px 6px;text-align:right} .sum th{background:#f1f3f5;font-size:9px;text-transform:uppercase;letter-spacing:.04em}
  .foot{margin-top:14px;color:#777;font-size:9px;display:flex;justify-content:space-between}
  @page{size:A4 portrait;margin:12mm 12mm 16mm;@bottom-right{content:"Page " counter(page) " of " counter(pages);font-size:9px;color:#555}@bottom-left{content:"${escapeHtml(i.account.account_code)} · Account Ledger";font-size:9px;color:#555}}
  </style></head><body>
  <div class="co"><h1>${escapeHtml(c.name || '')}</h1>${details ? `<div class="d">${details}</div>` : ''}</div>
  <div class="title">ACCOUNT LEDGER</div>
  <table class="meta"><tr>
    <td class="k">Account</td><td class="v">${escapeHtml(i.account.name)}</td><td class="k">Account Code</td><td class="v">${escapeHtml(i.account.account_code)}</td></tr><tr>
    <td class="k">Fiscal Year</td><td class="v">${escapeHtml(i.fiscalYear || '—')}</td><td class="k">Period</td><td class="v">${escapeHtml(period)}</td></tr><tr>
    <td class="k">Printed On</td><td class="v">${escapeHtml(when)}</td><td class="k">Printed By</td><td class="v">${escapeHtml(i.printedBy || '—')}</td></tr></table>
  <table class="ob"><caption>Opening Balance</caption><thead><tr><th>Opening Debit</th><th>Opening Credit</th><th>Opening Balance</th></tr></thead>
    <tbody><tr><td>${drSide(l.opening_balance) || '0'}</td><td>${crSide(l.opening_balance) || '0'}</td><td><b>${escapeHtml(bal(l.opening_balance))}</b></td></tr></tbody></table>
  <table class="t"><colgroup><col style="width:13%"><col style="width:17%"><col style="width:30%"><col style="width:13.5%"><col style="width:13.5%"><col style="width:13%"></colgroup>
    <thead><tr><th>Date</th><th>Voucher No.</th><th>Particulars</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
    <tbody><tr class="open"><td colspan="5">Opening balance</td><td class="num b">${escapeHtml(bal(l.opening_balance))}</td></tr>
    ${l.rows.length ? body : '<tr><td colspan="6" class="empty">No transactions in this period</td></tr>'}</tbody>
    <tfoot><tr><td colspan="3">Total · Closing balance</td><td class="num">${fmt(l.total_debit)}</td><td class="num">${fmt(l.total_credit)}</td><td class="num">${escapeHtml(bal(l.closing_balance))}</td></tr></tfoot></table>
  <table class="sum"><caption>Summary</caption><thead><tr><th>Total Debit</th><th>Total Credit</th><th>Closing Debit Balance</th><th>Closing Credit Balance</th><th>Closing Balance</th></tr></thead>
    <tbody><tr><td>${fmt(l.total_debit)}</td><td>${fmt(l.total_credit)}</td><td>${drSide(l.closing_balance) || '0'}</td><td>${crSide(l.closing_balance) || '0'}</td><td><b>${escapeHtml(bal(l.closing_balance))}</b></td></tr></tbody></table>
  <div class="foot"><span>${l.rows.length} transaction${l.rows.length === 1 ? '' : 's'}</span><span>Generated ${escapeHtml(when)}</span></div>
  </body></html>`
}

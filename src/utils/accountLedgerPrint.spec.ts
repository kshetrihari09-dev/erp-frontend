import { describe, it, expect, vi } from 'vitest'
import { fetchAllLedgerPages, buildAccountLedgerPrintHtml } from './accountLedgerPrint'
import type { AccountLedgerResponse } from '@/types'

/** Fake server: n rows, alternating Dr 100 / Cr 40, opening balance `open`; paged exactly like ReportingEngine.ledger. */
function server(n: number, open = 0, tamper?: (p: number, r: AccountLedgerResponse) => AccountLedgerResponse) {
  const all = Array.from({ length: n }, (_, i) => ({ entry_date: '2026-08-01', voucher_no: `V-${i + 1}`, voucher_type: 'JOURNAL', account_id: 'a', debit: i % 2 === 0 ? 100 : 0, credit: i % 2 === 0 ? 0 : 40, description: `Row ${i + 1}`, running_balance: 0 }))
  let run = open
  all.forEach(r => { run += r.debit - r.credit; r.running_balance = run })
  const td = all.reduce((s, r) => s + r.debit, 0), tc = all.reduce((s, r) => s + r.credit, 0)
  const fn = vi.fn(async (page: number, limit: number) => {
    const res = { account: { id: 'a' } as any, opening_balance: open, closing_balance: open + td - tc, total_debit: td, total_credit: tc, rows: all.slice((page - 1) * limit, page * limit), total: n, page, limit } as AccountLedgerResponse
    return tamper ? tamper(page, res) : res
  })
  return { fn, all, td, tc }
}

describe('fetchAllLedgerPages', () => {
  it('returns every row once, in order, across many pages (250 rows / page size 100)', async () => {
    const s = server(250, 500)
    const r = await fetchAllLedgerPages(s.fn, { pageSize: 100 })
    expect(s.fn).toHaveBeenCalledTimes(3)
    expect(r.rows.map(x => x.voucher_no)).toEqual(s.all.map(x => x.voucher_no))
    expect(new Set(r.rows.map(x => x.voucher_no)).size).toBe(250)
    expect(r.total_debit).toBe(s.td); expect(r.closing_balance).toBe(500 + s.td - s.tc)
  })
  it('handles an empty ledger and a single transaction with one request', async () => {
    const a = server(0); expect((await fetchAllLedgerPages(a.fn)).rows).toEqual([]); expect(a.fn).toHaveBeenCalledTimes(1)
    const b = server(1); expect((await fetchAllLedgerPages(b.fn)).rows).toHaveLength(1)
  })
  it('handles >100 rows with the default page size', async () => {
    const s = server(1203); const r = await fetchAllLedgerPages(s.fn)
    expect(r.rows).toHaveLength(1203); expect(s.fn).toHaveBeenCalledTimes(3)
  })
  it('refuses a set with a missing row (never prints incomplete data)', async () => {
    const s = server(250, 0, (p, r) => (p === 2 ? { ...r, rows: r.rows.slice(1) } : r))
    await expect(fetchAllLedgerPages(s.fn, { pageSize: 100 })).rejects.toThrow(/completely/)
  })
  it('refuses a set where the ledger changed between pages', async () => {
    const s = server(250, 0, (p, r) => (p === 3 ? { ...r, total_debit: r.total_debit + 1 } : r))
    await expect(fetchAllLedgerPages(s.fn, { pageSize: 100 })).rejects.toThrow(/changed/)
  })
  it('propagates API errors and stops on cancel', async () => {
    await expect(fetchAllLedgerPages(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    const s = server(300); await expect(fetchAllLedgerPages(s.fn, { pageSize: 100, isCancelled: () => true })).rejects.toThrow('Cancelled')
  })
})

describe('buildAccountLedgerPrintHtml', () => {
  const base = (over: any = {}) => buildAccountLedgerPrintHtml({
    ledger: { account: {} as any, opening_balance: 5000, closing_balance: -2500, total_debit: 1000, total_credit: 8500, total: 2, page: 1, limit: 2,
      rows: [{ entry_date: '2026-08-01', voucher_no: 'SI-1', voucher_type: 'SALES', description: 'Sold <b>x</b> & more '.repeat(20), party_name: 'ABC', account_id: 'a', debit: 0, credit: 8500, running_balance: -3500 },
        { entry_date: '2026-08-02', voucher_no: 'RC-1', account_id: 'a', debit: 1000, credit: 0, description: 'Receipt', running_balance: -2500 }] },
    account: { account_code: '4000', name: 'Sales & <Revenue>' }, company: { name: 'Acme Pharma', address: 'Butwal', phone: '123' },
    fiscalYear: 'FY 2026/27', from: '2026-07-16', to: '2027-07-15', formatDate: (d: any) => d ?? '', printedBy: 'Ram', ...over,
  })
  it('has company header, title, account, FY, period, opening, summary and A4 portrait', () => {
    const h = base()
    for (const t of ['Acme Pharma', 'Butwal', 'ACCOUNT LEDGER', '4000', 'FY 2026/27', '2026-07-16', '2027-07-15', 'Opening Debit', 'Opening Credit', 'Closing Debit Balance', 'Closing Credit Balance', 'size:A4 portrait', 'Voucher No.', 'Particulars']) expect(h).toContain(t)
    expect(h).toContain('5,000 Dr'); expect(h).toContain('2,500 Cr'); expect(h).toContain('8,500'); expect(h).toContain('3,500 Cr')
  })
  it('repeats headers, keeps rows whole, shows page numbers, escapes content', () => {
    const h = base()
    expect(h).toContain('thead{display:table-header-group}'); expect(h).toContain('page-break-inside:avoid'); expect(h).toContain('counter(page)')
    expect(h).toContain('Sales &amp; &lt;Revenue&gt;'); expect(h).not.toContain('<b>x</b>')
  })
  it('prints an empty ledger with the opening balance and a no-transactions line', () => {
    const h = base({ ledger: { account: {} as any, opening_balance: 0, closing_balance: 0, total_debit: 0, total_credit: 0, rows: [], total: 0, page: 1, limit: 0 } })
    expect(h).toContain('No transactions in this period'); expect(h).toContain('0 transactions')
  })
})

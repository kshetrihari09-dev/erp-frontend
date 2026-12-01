/**
 * TrialBalanceLedgerModal — the full ledger of ONE account, opened from a Trial Balance row.
 *
 * Nothing is calculated here: every figure (opening / running / closing balance, total debit / credit) is what the existing
 * General Ledger API (GET /accounting/ledger/:id → ReportingEngine.ledger) returns for the Trial Balance's own date window
 * (and, through the server's fiscal-year clamp, the selected fiscal year). The server also carries the running balance across
 * pages and reports whole-window totals, so paging never changes a figure — the closing balance shown here is the account's
 * Trial Balance balance.
 */
import { useEffect, useRef, useState } from 'react'
import { Printer } from 'lucide-react'
import { Modal, Button } from '@/components/ui'
import { accountingAPI } from '@/services/api'
import { fmt } from '@/utils'
import { formatDisplayDate } from '@/utils/dateSystem'
import { formatAccountBalance } from '@/utils/accountBalance'
import { printHtmlDocument } from '@/utils/trialBalancePrint'
import { buildAccountLedgerPrintHtml, fetchAllLedgerPages } from '@/utils/accountLedgerPrint'
import useUIStore from '@/store/uiStore'
import useAuthStore from '@/store/authStore'
import type { AccountLedgerResponse, TrialBalanceRow } from '@/types'

const PAGE_SIZE = 100

const th: React.CSSProperties = {
  position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface-2)', padding: '8px 12px', textAlign: 'left',
  fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-3)',
  borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)',
}
const td: React.CSSProperties = { padding: '8px 12px', fontSize: 12.5, borderBottom: '1px solid var(--border)', verticalAlign: 'top' }
const num: React.CSSProperties = { ...td, textAlign: 'right', fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap' }

/** Signed (Dr − Cr) balance → "40,000 Dr" / "5,000 Cr" / "0". */
const bal = (n: number | string | null | undefined) => formatAccountBalance({ net_balance: n ?? 0 }).text

export default function TrialBalanceLedgerModal({ account, from, to, fiscalYearLabel, onClose }: {
  account: Pick<TrialBalanceRow, 'account_id' | 'account_code' | 'name'> | null
  from: string | undefined
  to: string
  /** e.g. "FY 2026/27" — printed in the report header. */
  fiscalYearLabel?: string
  onClose: () => void
}) {
  const { dateMode } = useUIStore()
  const { user, company } = useAuthStore()
  const [printing, setPrinting] = useState(false)
  const [printMsg, setPrintMsg] = useState('')
  const printToken = useRef(0)   // bumped on account / window change and unmount → abandons an in-flight print preparation
  const [page, setPage] = useState(1)
  const [data, setData] = useState<AccountLedgerResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  const accountId = account?.account_id
  useEffect(() => { setPage(1); setData(null); setError(''); setPrintMsg(''); setPrinting(false); printToken.current++ }, [accountId, from, to])
  useEffect(() => () => { printToken.current++ }, [])

  /**
   * Print the account's COMPLETE ledger (every page of the existing ledger API, not just the visible one) as its own A4
   * document — the Trial Balance page behind the popup is never part of it. The popup's own paging state is untouched.
   */
  async function handlePrint() {
    if (!account || printing) return
    const token = ++printToken.current
    const stale = () => printToken.current !== token
    setPrinting(true); setPrintMsg('')
    try {
      const ledger = await fetchAllLedgerPages(
        async (p, limit) => {
          const r = await accountingAPI.ledger(account.account_id, { ...(from ? { date_from: from } : {}), date_to: to, page: p, limit })
          return ((r.data as any)?.data ?? r.data) as AccountLedgerResponse
        },
        { isCancelled: stale, onProgress: (n, t) => { if (!stale()) setPrintMsg(`Preparing ledger… ${n} of ${t} entries`) } },
      )
      if (stale()) return
      const html = buildAccountLedgerPrintHtml({
        ledger, account, company, fiscalYear: fiscalYearLabel, from, to,
        formatDate: d => formatDisplayDate(d ? String(d).slice(0, 10) : null, dateMode), printedBy: user?.name,
      })
      await printHtmlDocument(html)
      if (!stale()) setPrintMsg('')
    } catch (e: any) {
      if (!stale() && e?.message !== 'Cancelled') setPrintMsg(`Could not print the ledger: ${e?.response?.data?.message || e?.message || 'unknown error'}`)
    } finally {
      if (!stale()) setPrinting(false)
    }
  }

  useEffect(() => {
    if (!accountId) return
    let cancelled = false
    setLoading(true); setError('')
    accountingAPI.ledger(accountId, { ...(from ? { date_from: from } : {}), date_to: to, page, limit: PAGE_SIZE })
      .then(r => { if (!cancelled) setData(((r.data as any)?.data ?? r.data) as AccountLedgerResponse) })
      .catch((e: any) => { if (!cancelled) setError(e?.response?.data?.message || e?.message || 'Could not load the ledger') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, from, to, page, attempt])

  const total = data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const shownFrom = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1
  const shownTo = Math.min(page * PAGE_SIZE, total)
  const date = (d?: string | null) => formatDisplayDate(d ? String(d).slice(0, 10) : null, dateMode)

  return (
    <Modal open={!!account} onClose={onClose} size="2xl"
      title={account ? `Ledger — ${account.account_code} · ${account.name}` : ''}
      headerActions={account && (
        <Button variant="secondary" size="sm" data-testid="tb-ledger-print" onClick={handlePrint} disabled={printing || !data || !!error}
          title="Print this account's complete ledger">
          <Printer size={13} /> {printing ? 'Preparing…' : 'Print'}
        </Button>
      )}
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      {account && (
        <div data-testid="tb-ledger">
          {printMsg && (
            <div role="status" data-testid="tb-ledger-print-status" style={{ marginBottom: 10, padding: '8px 12px', borderRadius: 8, fontSize: 12, border: '1px solid var(--border)', background: 'var(--surface-2)', color: printing ? 'var(--text-2)' : '#f87171' }}>
              {printMsg}
            </div>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
            {[
              ['Period', `${from ? date(from) : 'Beginning'} → ${date(to)}`],
              ['Opening balance', data ? bal(data.opening_balance) : '—'],
              ['Total debit', data ? fmt(data.total_debit) : '—'],
              ['Total credit', data ? fmt(data.total_credit) : '—'],
              ['Closing balance', data ? bal(data.closing_balance) : '—'],
            ].map(([k, v]) => (
              <div key={k} style={{ flex: '1 1 140px', border: '1px solid var(--border)', borderRadius: 10, padding: '8px 12px', background: 'var(--surface-2)' }}>
                <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-3)', fontFamily: 'var(--font-mono)' }}>{k}</div>
                <div data-testid={`tb-ledger-${k.toLowerCase().replace(/\s+/g, '-')}`} style={{ fontSize: 14, fontWeight: 700, fontFamily: 'var(--font-mono)', marginTop: 2 }}>{v}</div>
              </div>
            ))}
          </div>

          {error ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-3)' }}>
              <div style={{ marginBottom: 10 }}>{error}</div>
              <Button variant="secondary" size="sm" onClick={() => setAttempt(a => a + 1)}>Retry</Button>
            </div>
          ) : (
            <div style={{ maxHeight: 'min(55vh, 480px)', overflow: 'auto', border: '1px solid var(--border)', borderRadius: 10, opacity: loading && data ? 0.6 : 1 }}>
              <table style={{ width: '100%', minWidth: 720, borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={th}>Date</th><th style={th}>Voucher No</th><th style={th}>Type</th><th style={th}>Particulars</th>
                    <th style={{ ...th, textAlign: 'right' }}>Debit</th><th style={{ ...th, textAlign: 'right' }}>Credit</th><th style={{ ...th, textAlign: 'right' }}>Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {!data ? (
                    <tr><td colSpan={7} style={{ ...td, textAlign: 'center', color: 'var(--text-3)', padding: 28 }}>Loading ledger…</td></tr>
                  ) : (
                    <>
                      {page === 1 && (
                        <tr style={{ background: 'var(--surface-2)' }}>
                          <td style={td} colSpan={4}><i>Opening balance</i></td>
                          <td style={num} /><td style={num} />
                          <td style={{ ...num, fontWeight: 700 }}>{bal(data.opening_balance)}</td>
                        </tr>
                      )}
                      {data.rows.length === 0 && (
                        <tr><td colSpan={7} style={{ ...td, textAlign: 'center', color: 'var(--text-3)', padding: 20 }}>No transactions in this period</td></tr>
                      )}
                      {data.rows.map((r, i) => (
                        <tr key={`${r.voucher_id ?? ''}-${page}-${i}`}>
                          <td style={{ ...td, whiteSpace: 'nowrap' }}>{date(r.entry_date)}</td>
                          <td style={{ ...td, fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap' }}>{r.voucher_no || r.reference_no || '—'}</td>
                          <td style={{ ...td, whiteSpace: 'nowrap' }}>{r.voucher_type || r.event_type || '—'}</td>
                          <td style={td}>{r.description || r.party_name || '—'}{r.party_name && r.description ? <span style={{ color: 'var(--text-3)' }}> · {r.party_name}</span> : null}{r.is_edited ? <span style={{ color: '#f59e0b', fontSize: 10, marginLeft: 6 }}>Edited</span> : null}</td>
                          <td style={num}>{Number(r.debit) > 0 ? fmt(r.debit) : ''}</td>
                          <td style={num}>{Number(r.credit) > 0 ? fmt(r.credit) : ''}</td>
                          <td style={{ ...num, fontWeight: 600 }}>{bal(r.running_balance)}</td>
                        </tr>
                      ))}
                    </>
                  )}
                </tbody>
                {data && (
                  <tfoot>
                    <tr style={{ background: 'var(--surface-2)' }}>
                      <td style={{ ...td, fontWeight: 700 }} colSpan={4}>Total · Closing balance</td>
                      <td style={{ ...num, fontWeight: 700 }}>{fmt(data.total_debit)}</td>
                      <td style={{ ...num, fontWeight: 700 }}>{fmt(data.total_credit)}</td>
                      <td style={{ ...num, fontWeight: 800 }}>{bal(data.closing_balance)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}

          {data && total > PAGE_SIZE && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10, fontSize: 12, color: 'var(--text-3)' }}>
              <span>Showing {shownFrom}–{shownTo} of {total} entries</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <Button variant="secondary" size="sm" disabled={page <= 1 || loading} onClick={() => setPage(p => p - 1)}>Previous</Button>
                <span>Page {page} of {pages}</span>
                <Button variant="secondary" size="sm" disabled={page >= pages || loading} onClick={() => setPage(p => p + 1)}>Next</Button>
              </span>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}

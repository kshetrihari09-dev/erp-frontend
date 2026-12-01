/**
 * Trial Balance → click an account row → that account's full ledger in a popup.
 * The ledger figures come from the (mocked) General Ledger API response — nothing is computed in the popup — and the popup
 * asks for the Trial Balance's own date window.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

const m = vi.hoisted(() => ({ ledger: vi.fn(), tbRows: [] as any[], print: vi.fn() }))
vi.mock('@/utils/trialBalancePrint', async (orig) => ({ ...(await orig<any>()), printHtmlDocument: m.print }))
vi.mock('@/services/api', async (orig) => ({ ...(await orig<any>()), accountingAPI: { ledger: m.ledger } }))
vi.mock('@/hooks/useSelectedFiscalYear', () => ({
  useSelectedFiscalYear: () => ({ selected: { name: 'FY 2026/27', start_date_ad: '2026-07-16', end_date_ad: '2027-07-15' }, selectedId: 'fy2', isLoading: false }),
}))
vi.mock('@/hooks/useQuery', () => ({
  useTrialBalance: () => ({ data: m.tbRows, isLoading: false, isFetching: false }),
  usePeriods: () => ({ data: [] }),
}))
import TrialBalTab from './TrialBalTab'

const tbRow = (id: string, code: string, name: string, type: string, dr: number, cr: number) => ({
  account_id: id, account_code: code, name, account_type: type, opening_debit: 0, opening_credit: 0, period_debit: dr, period_credit: cr,
  closing_debit: dr > cr ? dr - cr : 0, closing_credit: cr > dr ? cr - dr : 0, opening_balance: 0, period_balance: dr - cr, closing_balance: dr - cr,
})
const led = (over: any = {}) => ({ data: { data: {
  account: { id: 'sales', code: '4000', name: 'Sales Revenue' }, opening_balance: 0, closing_balance: -8000, total_debit: 2000, total_credit: 10000,
  rows: [
    { entry_date: '2026-08-01', voucher_no: 'SI-2026-00001', voucher_type: 'SALES', description: 'Sales Invoice INV-1', party_name: 'ABC Traders', debit: 0, credit: 10000, running_balance: -10000 },
    { entry_date: '2026-08-02', voucher_no: 'CN-2026-00001', voucher_type: 'SALES_RETURN', description: 'Sales return', debit: 2000, credit: 0, running_balance: -8000 },
  ], total: 2, page: 1, limit: 100, ...over } } })

beforeEach(() => {
  m.ledger.mockReset(); m.ledger.mockResolvedValue(led())
  m.tbRows = [tbRow('sales', '4000', 'Sales Revenue', 'income', 2000, 10000), tbRow('cash', '1010', 'Cash', 'asset', 500, 0)]
})
const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement

describe('Trial Balance row → ledger popup', () => {
  test('rows are clickable; the popup asks the General Ledger API for that account and the report\'s own window', async () => {
    render(<TrialBalTab />)
    fireEvent.click(rowOf('Sales Revenue'))
    await screen.findByTestId('tb-ledger')
    expect(m.ledger).toHaveBeenCalledTimes(1)
    expect(m.ledger).toHaveBeenCalledWith('sales', { date_from: '2026-07-16', date_to: '2027-07-15', page: 1, limit: 100 })
    expect(screen.getByText(/Ledger — 4000 · Sales Revenue/)).toBeTruthy()
  })

  test('shows opening, every transaction (date, voucher no/type, particulars, Dr, Cr, running balance), totals and closing — all from the API', async () => {
    render(<TrialBalTab />)
    fireEvent.click(rowOf('Sales Revenue'))
    const box = await screen.findByTestId('tb-ledger')
    await within(box).findByText('SI-2026-00001')
    for (const t of ['CN-2026-00001', 'SALES', 'SALES_RETURN', 'Sales Invoice INV-1', 'Sales return']) expect(within(box).getAllByText(new RegExp(t)).length).toBeGreaterThan(0)
    expect(within(box).getByText('Opening balance', { selector: 'i' })).toBeTruthy()
    expect(screen.getByTestId('tb-ledger-opening-balance').textContent).toBe('0')
    expect(screen.getByTestId('tb-ledger-total-debit').textContent).toBe('2,000')
    expect(screen.getByTestId('tb-ledger-total-credit').textContent).toBe('10,000')
    expect(screen.getByTestId('tb-ledger-closing-balance').textContent).toBe('8,000 Cr')
    expect(within(box).getByText('10,000 Cr')).toBeTruthy()        // running balance after the sale
  })

  test('the closing balance in the popup is the account\'s Trial Balance balance (credit 8,000 on both)', async () => {
    render(<TrialBalTab />)
    const tbRowText = rowOf('Sales Revenue').textContent!
    expect(tbRowText).toContain('8,000')
    fireEvent.click(rowOf('Sales Revenue'))
    await screen.findByText('SI-2026-00001')
    expect(screen.getByTestId('tb-ledger-closing-balance').textContent).toBe('8,000 Cr')
  })

  test('a debit-balance account shows Dr', async () => {
    m.ledger.mockResolvedValue(led({ account: { id: 'cash', code: '1010', name: 'Cash' }, closing_balance: 500, total_debit: 500, total_credit: 0, rows: [] , total: 0 }))
    render(<TrialBalTab />)
    fireEvent.click(rowOf('Cash'))
    await screen.findByText('No transactions in this period')
    expect(screen.getByTestId('tb-ledger-closing-balance').textContent).toBe('500 Dr')
  })

  test('many transactions: pages of 100 with Previous / Next; the next page asks for page 2', async () => {
    m.ledger.mockResolvedValue(led({ total: 250 }))
    render(<TrialBalTab />)
    fireEvent.click(rowOf('Sales Revenue'))
    await screen.findByText('Showing 1–100 of 250 entries')
    expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(m.ledger).toHaveBeenLastCalledWith('sales', expect.objectContaining({ page: 2, limit: 100 })))
    await screen.findByText('Page 2 of 3')
  })

  test('Close button closes the popup and leaves the Trial Balance screen as it was (no re-query)', async () => {
    render(<TrialBalTab />)
    fireEvent.click(rowOf('Sales Revenue')); await screen.findByTestId('tb-ledger')
    fireEvent.click(screen.getAllByRole('button', { name: /close/i }).at(-1)!)
    await waitFor(() => expect(screen.queryByTestId('tb-ledger')).toBeNull())
    expect(screen.getByText('Sales Revenue')).toBeTruthy(); expect(screen.getByText('Cash')).toBeTruthy()
    expect(m.ledger).toHaveBeenCalledTimes(1)
  })

  test('keyboard: Enter on a focused row opens the ledger', async () => {
    render(<TrialBalTab />)
    fireEvent.keyDown(rowOf('Cash'), { key: 'Enter' })
    await screen.findByTestId('tb-ledger')
    expect(m.ledger).toHaveBeenCalledWith('cash', expect.any(Object))
  })

  test('a failed load shows the error with Retry; Retry asks again', async () => {
    m.ledger.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { data: { message: 'Ledger unavailable' } } }))
    render(<TrialBalTab />)
    fireEvent.click(rowOf('Sales Revenue'))
    await screen.findByText('Ledger unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByText('SI-2026-00001')
    expect(m.ledger).toHaveBeenCalledTimes(2)
  })
})

describe('Trial Balance ledger popup → Print', () => {
  test('Print fetches EVERY page (not just the visible one), prints one document, and leaves the popup usable', async () => {
    const mk = (page: number, limit: number) => {
      const all = Array.from({ length: 230 }, (_, i) => ({ entry_date: '2026-08-01', voucher_no: `J-${i + 1}`, debit: 10, credit: 0, description: `d${i}`, running_balance: (i + 1) * 10 }))
      return { data: { data: { account: {}, opening_balance: 0, closing_balance: 2300, total_debit: 2300, total_credit: 0, rows: all.slice((page - 1) * limit, page * limit), total: 230, page, limit } } }
    }
    m.ledger.mockReset(); m.ledger.mockImplementation(async (_id: string, p: any) => mk(p.page, p.limit))
    m.print.mockReset(); m.print.mockResolvedValue(undefined); const ps = m.print
    render(<TrialBalTab />)
    fireEvent.click(rowOf('Sales Revenue'))
    await screen.findByText('J-1')
    const btn = screen.getByTestId('tb-ledger-print') as HTMLButtonElement
    expect(btn.disabled).toBe(false)
    fireEvent.click(btn)
    await waitFor(() => expect(ps).toHaveBeenCalledTimes(1))
    const html = m.print.mock.calls[0][0] as string
    expect(html).toContain('J-1<'); expect(html).toContain('J-230<'); expect((html.match(/<td class="mono">J-/g) || []).length).toBe(230)
    expect(html).toContain('ACCOUNT LEDGER')
    await waitFor(() => expect((screen.getByTestId('tb-ledger-print') as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getByTestId('tb-ledger')).toBeTruthy()
  })
  test('a failing page shows an error, prints nothing and re-enables the button', async () => {
    m.print.mockReset(); m.print.mockResolvedValue(undefined); const ps = m.print
    render(<TrialBalTab />)
    fireEvent.click(rowOf('Sales Revenue'))
    await screen.findByText('SI-2026-00001')
    m.ledger.mockRejectedValue(new Error('network down'))
    fireEvent.click(screen.getByTestId('tb-ledger-print'))
    await screen.findByText(/Could not print the ledger: network down/)
    expect(ps).not.toHaveBeenCalled()
    expect((screen.getByTestId('tb-ledger-print') as HTMLButtonElement).disabled).toBe(false)
  })
})

/**
 * Voucher list → detail popup. The mocked response has the shape GET /accounting/vouchers/:id really returns:
 * { voucher, lines, journal_entry, journal_lines, accounting }, capital statuses and NUMERIC amounts as strings.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

const api = vi.hoisted(() => ({ vouchers: vi.fn(), voucher: vi.fn() }))
vi.mock('@/services/api', async (orig) => ({
  ...(await orig<any>()),
  accountingAPI: { ...api, accounts: vi.fn().mockResolvedValue({ data: { data: [] } }) },
  partiesAPI: { customers: vi.fn().mockResolvedValue({ data: { data: [] } }) },
}))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ can: () => true, canAny: () => true }) }))
import useUIStore from '@/store/uiStore'
import VouchersTab from './VouchersTab'

const TYPES = ['JOURNAL', 'CONTRA', 'PAYMENT', 'RECEIPT', 'SALES', 'PURCHASE', 'DEBIT_NOTE', 'CREDIT_NOTE', 'OPENING']
const header = (id: string, type: string, status: string) => ({
  id, voucher_no: `NO-${id}`, voucher_type: type, voucher_date: '2026-09-25', status,
  party_id: 'p1', party_name: 'ABC Traders', narration: `narration ${id}`, total_amount: '1250.75', is_edited: false,
})
const line = (n: number, account: string, debit: string, credit: string, description: string | null = null) =>
  ({ id: `l${n}`, line_no: n, account_id: `a${n}`, account_name: account, account_code: `10${n}0`, description, debit, credit })
const response = (voucher: ReturnType<typeof header>) => ({ data: { success: true, data: {
  voucher,
  lines: [line(1, 'Cash', '1000.50', '0.00', 'first debit'), line(2, 'Bank', '250.25', '0.00'), line(3, 'Receivable', '0.00', '1250.75', 'the credit')],
  journal_entry: null, journal_lines: [],
  accounting: { active_entry_voucher_id: voucher.id, is_corrected: false, correction_count: 0, journal_entry_id: null },
} } })

let toast: ReturnType<typeof vi.fn>
const list = async (...rows: ReturnType<typeof header>[]) => {
  api.vouchers.mockResolvedValue({ data: { data: rows, pagination: { total: rows.length } } })
  render(<VouchersTab />)
  await screen.findByText(rows[0].voucher_no)
}
const click = (no: string) => fireEvent.click(screen.getAllByText(no)[0].closest('tr')!)
const popup = () => screen.getByRole('dialog')
const card = (label: string) => within(popup()).getByText(label, { selector: 'div' }).nextElementSibling!.textContent
const cells = (tr: Element) => [...tr.querySelectorAll('td')].map(td => td.textContent)

beforeEach(() => {
  api.vouchers.mockReset(); api.voucher.mockReset()
  toast = vi.fn()
  useUIStore.setState({ error: toast, dateMode: 'AD' } as any)
})

describe('Voucher detail popup', () => {
  test.each(TYPES.flatMap(t => [[t, 'DRAFT'], [t, 'POSTED']]))('%s %s: header, lines and totals', async (type, status) => {
    const v = header('v1', type, status)
    api.voucher.mockResolvedValue(response(v))
    await list(v); click('NO-v1')
    await within(popup()).findByText('Cash', { exact: false, selector: 'td' })

    expect(card('Voucher No')).toBe('NO-v1')
    expect(card('Type')).toBe(type)
    expect(card('Date')).toContain('2026')
    expect(card('Status')).toBe(status.toLowerCase())
    expect(within(popup()).getByText(status.toLowerCase()).className).toContain(status === 'POSTED' ? 'badge-green' : 'badge-amber')
    expect(card('Party')).toBe('ABC Traders')
    expect(card('Narration')).toBe('narration v1')
    expect([...popup().querySelectorAll('tbody tr')].map(cells)).toEqual([
      ['Cashfirst debit', 'first debit', '1,000.50', '—'],
      ['Bank', '—', '250.25', '—'],
      ['Receivablethe credit', 'the credit', '—', '1,250.75'],
    ])
    expect(cells(popup().querySelector('tfoot tr')!)).toEqual(['TOTAL', '', '1,250.75', '1,250.75'])
  })

  test('shows loading and sends only one request however often rows are clicked', async () => {
    let answer!: (r: unknown) => void
    api.voucher.mockReturnValue(new Promise(r => { answer = r }))
    const a = header('v1', 'JOURNAL', 'DRAFT')
    await list(a, header('v2', 'CONTRA', 'POSTED'))
    click('NO-v1'); click('NO-v1'); click('NO-v2')
    expect(within(popup()).getByRole('status').textContent).toMatch(/loading/i)
    expect(api.voucher.mock.calls).toEqual([['v1']])
    answer(response(a))
    await within(popup()).findByText('Cash', { exact: false, selector: 'td' })
    expect(within(popup()).queryByRole('status')).toBeNull()
  })

  test('a failed request reports the server message, closes the popup and can be retried', async () => {
    const v = header('v1', 'PAYMENT', 'POSTED')
    api.voucher.mockRejectedValueOnce({ message: 'Voucher not found', status: 404 }).mockResolvedValue(response(v))
    await list(v); click('NO-v1')
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Could not load voucher', 'Voucher not found'))
    expect(screen.queryByRole('dialog')).toBeNull()
    click('NO-v1')
    await within(popup()).findByText('Cash', { exact: false, selector: 'td' })
  })

  test('a response without voucher / lines is an error, not an empty popup', async () => {
    api.voucher.mockResolvedValue({ data: { data: header('v1', 'RECEIPT', 'DRAFT') } })
    await list(header('v1', 'RECEIPT', 'DRAFT')); click('NO-v1')
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Could not load voucher', expect.stringMatching(/unexpected/i)))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('closing while loading: the late answer does not reopen the popup or replace the next one', async () => {
    const a = header('v1', 'JOURNAL', 'DRAFT'), b = header('v2', 'CONTRA', 'POSTED')
    let late!: (r: unknown) => void
    api.voucher.mockReturnValueOnce(new Promise(r => { late = r })).mockResolvedValue(response(b))
    await list(a, b); click('NO-v1')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    click('NO-v2')
    await within(popup()).findByText('Cash', { exact: false, selector: 'td' })
    late(response(a)); await Promise.resolve()
    expect(card('Voucher No')).toBe('NO-v2')
    expect(toast).not.toHaveBeenCalled()
  })
})

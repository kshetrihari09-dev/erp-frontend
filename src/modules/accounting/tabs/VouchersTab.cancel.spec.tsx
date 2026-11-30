/**
 * Voucher list → Cancel. Only DRAFT vouchers can be cancelled (posted ones keep their Reverse button); the server needs a
 * reason, so the button opens a small reason dialog; nothing is sent until a reason is typed and confirmed.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

const api = vi.hoisted(() => ({ vouchers: vi.fn(), voucher: vi.fn(), cancelVoucher: vi.fn(), postVoucher: vi.fn(), reverseVoucher: vi.fn() }))
vi.mock('@/services/api', async (orig) => ({
  ...(await orig<any>()),
  accountingAPI: { ...api, accounts: vi.fn().mockResolvedValue({ data: { data: [] } }) },
  partiesAPI: { customers: vi.fn().mockResolvedValue({ data: { data: [] } }), suppliers: vi.fn().mockResolvedValue({ data: { data: [] } }) },
}))
const perm = vi.hoisted(() => ({ allowed: true }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ can: () => perm.allowed, canAny: () => perm.allowed }) }))
import VouchersTab from './VouchersTab'

const row = (id: string, no: string, status: string) => ({ id, voucher_no: no, voucher_type: 'JOURNAL', voucher_date: '2026-06-01', party_name: null, narration: `n-${no}`, total_amount: 500, status })
const LIST = [row('v1', 'JV-0001', 'draft'), row('v2', 'JV-0002', 'posted'), row('v3', 'JV-0003', 'cancelled')]
const rowOf = (no: string) => screen.getByText(no).closest('tr') as HTMLElement
const cancelBtn = (tr: HTMLElement) => within(tr).queryByRole('button', { name: /^cancel$/i })

beforeEach(() => {
  perm.allowed = true
  Object.values(api).forEach(m => m.mockReset())
  api.vouchers.mockResolvedValue({ data: { data: LIST, pagination: { total: 3 } } })
  api.voucher.mockResolvedValue({ data: { data: { ...LIST[0], lines: [] } } })
  api.cancelVoucher.mockResolvedValue({ data: { success: true } })
})
const open = async () => { render(<VouchersTab />); await screen.findByText('JV-0001') }

describe('Cancel button on the voucher list', () => {
  test('shown for a draft voucher only (posted → Reverse, cancelled → nothing)', async () => {
    await open()
    expect(cancelBtn(rowOf('JV-0001'))).toBeTruthy()
    expect(cancelBtn(rowOf('JV-0002'))).toBeNull()
    expect(within(rowOf('JV-0002')).getByRole('button', { name: /reverse/i })).toBeTruthy()
    expect(cancelBtn(rowOf('JV-0003'))).toBeNull()
  })

  test('hidden for users without accounting.edit (the server would refuse them anyway); Post / Reverse are unaffected', async () => {
    perm.allowed = false
    await open()
    expect(cancelBtn(rowOf('JV-0001'))).toBeNull()
    expect(within(rowOf('JV-0001')).getByRole('button', { name: /^post$/i })).toBeTruthy()
    expect(within(rowOf('JV-0002')).getByRole('button', { name: /reverse/i })).toBeTruthy()
  })

  test('opens a reason dialog without opening the voucher detail; nothing is sent yet', async () => {
    await open()
    fireEvent.click(cancelBtn(rowOf('JV-0001'))!)
    expect(await screen.findByText(/Cancel Voucher — JV-0001/)).toBeTruthy()
    expect(api.voucher).not.toHaveBeenCalled()
    expect(api.cancelVoucher).not.toHaveBeenCalled()
  })

  test('the confirm button stays disabled until a reason is typed (blank / spaces do not count)', async () => {
    await open(); fireEvent.click(cancelBtn(rowOf('JV-0001'))!)
    const confirm = await screen.findByRole('button', { name: /cancel voucher$/i })
    expect((confirm as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: '   ' } })
    expect((confirm as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: 'Entered twice' } })
    expect((confirm as HTMLButtonElement).disabled).toBe(false)
  })

  test('confirming cancels THAT voucher with the trimmed reason, closes the dialog and reloads the list', async () => {
    await open(); fireEvent.click(cancelBtn(rowOf('JV-0001'))!)
    fireEvent.change(await screen.findByLabelText(/reason/i), { target: { value: '  Entered twice  ' } })
    fireEvent.click(screen.getByRole('button', { name: /cancel voucher$/i }))
    await waitFor(() => expect(api.cancelVoucher).toHaveBeenCalledWith('v1', 'Entered twice'))
    await waitFor(() => expect(screen.queryByText(/Cancel Voucher — JV-0001/)).toBeNull())
    await waitFor(() => expect(api.vouchers).toHaveBeenCalledTimes(2))
    expect(api.postVoucher).not.toHaveBeenCalled(); expect(api.reverseVoucher).not.toHaveBeenCalled()
  })

  test('"Keep voucher" closes the dialog and sends nothing', async () => {
    await open(); fireEvent.click(cancelBtn(rowOf('JV-0001'))!)
    fireEvent.click(await screen.findByRole('button', { name: /keep voucher/i }))
    await waitFor(() => expect(screen.queryByText(/Cancel Voucher — JV-0001/)).toBeNull())
    expect(api.cancelVoucher).not.toHaveBeenCalled()
  })

  test('if the server refuses (e.g. no permission) the dialog stays open and the list is not reloaded', async () => {
    api.cancelVoucher.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { response: { data: { message: 'Permission denied' } } }))
    await open(); fireEvent.click(cancelBtn(rowOf('JV-0001'))!)
    fireEvent.change(await screen.findByLabelText(/reason/i), { target: { value: 'Duplicate' } })
    fireEvent.click(screen.getByRole('button', { name: /cancel voucher$/i }))
    await waitFor(() => expect(api.cancelVoucher).toHaveBeenCalledTimes(1))
    expect(screen.getByText(/Cancel Voucher — JV-0001/)).toBeTruthy()
    expect(api.vouchers).toHaveBeenCalledTimes(1)
  })

  test('a reason from an earlier attempt is not carried over to the next voucher', async () => {
    await open(); fireEvent.click(cancelBtn(rowOf('JV-0001'))!)
    fireEvent.change(await screen.findByLabelText(/reason/i), { target: { value: 'old text' } })
    fireEvent.click(screen.getByRole('button', { name: /keep voucher/i }))
    await waitFor(() => expect(screen.queryByLabelText(/reason/i)).toBeNull())
    fireEvent.click(cancelBtn(rowOf('JV-0001'))!)
    expect(((await screen.findByLabelText(/reason/i)) as HTMLTextAreaElement).value).toBe('')
  })
})

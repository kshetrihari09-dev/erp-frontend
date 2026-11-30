/**
 * Voucher list → Cancel. Draft vouchers are cancelled; posted vouchers are cancelled by reversing them (the accounting way).
 * Cancelled / reversed vouchers have nothing left to cancel. The server needs a reason, so the button opens a small reason
 * dialog; nothing is sent until a reason is typed and confirmed.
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
import useAuthStore from '@/store/authStore'
import VouchersTab from './VouchersTab'

const row = (id: string, no: string, status: string) => ({ id, voucher_no: no, voucher_type: 'JOURNAL', voucher_date: '2026-06-01', party_name: null, narration: `n-${no}`, total_amount: 500, status })
const LIST = [row('v1', 'JV-0001', 'DRAFT'), row('v2', 'JV-0002', 'POSTED'), row('v3', 'JV-0003', 'CANCELLED'), row('v4', 'JV-0004', 'REVERSED')]   // the server sends capitals
const rowOf = (no: string) => screen.getByText(no).closest('tr') as HTMLElement
const cancelBtn = (tr: HTMLElement) => within(tr).queryByRole('button', { name: /^cancel$/i })
const reverseBtn = (tr: HTMLElement) => within(tr).queryByRole('button', { name: /^reverse$/i })

beforeEach(() => {
  perm.allowed = true
  useAuthStore.setState({ user: { id: 'u', role: 'owner', can_reverse_entries: true } as any })
  Object.values(api).forEach(m => m.mockReset())
  api.vouchers.mockResolvedValue({ data: { data: LIST, pagination: { total: 4 } } })
  api.voucher.mockResolvedValue({ data: { data: { ...LIST[0], lines: [] } } })
  api.cancelVoucher.mockResolvedValue({ data: { success: true } })
})
const open = async () => { render(<VouchersTab />); await screen.findByText('JV-0001') }

describe('Cancel button on the voucher list', () => {
  test('shown for draft and posted vouchers; cancelled and reversed ones have nothing left to cancel', async () => {
    await open()
    expect(cancelBtn(rowOf('JV-0001'))).toBeTruthy()
    expect(cancelBtn(rowOf('JV-0002'))).toBeTruthy()
    expect(cancelBtn(rowOf('JV-0003'))).toBeNull()
    expect(cancelBtn(rowOf('JV-0004'))).toBeNull()
  })

  test('Reverse is shown on a posted voucher (and only there), next to Cancel', async () => {
    await open()
    expect(reverseBtn(rowOf('JV-0002'))).toBeTruthy()
    for (const no of ['JV-0001', 'JV-0003', 'JV-0004']) expect(reverseBtn(rowOf(no))).toBeNull()
  })

  test('Reverse asks for the reason the server requires, then reverses that voucher', async () => {
    api.reverseVoucher.mockResolvedValue({ data: { success: true } })
    await open(); fireEvent.click(reverseBtn(rowOf('JV-0002'))!)
    expect(await screen.findByText(/Reverse Voucher — JV-0002/)).toBeTruthy()
    expect(api.reverseVoucher).not.toHaveBeenCalled()
    const confirm = screen.getByRole('button', { name: /reverse voucher$/i }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: 'Posted to wrong account' } })
    fireEvent.click(confirm)
    await waitFor(() => expect(api.reverseVoucher).toHaveBeenCalledWith('v2', 'Posted to wrong account'))
    expect(api.cancelVoucher).not.toHaveBeenCalled()
  })

  test('the status filter asks the server for the capitalised status it stores', async () => {
    await open()
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'posted' } })
    await waitFor(() => expect(api.vouchers.mock.calls.at(-1)![0]).toMatchObject({ status: 'POSTED' }))
  })

  test('a posted voucher is cancelled by REVERSING it, with the reason — never by the draft-cancel call', async () => {
    api.reverseVoucher.mockResolvedValue({ data: { success: true } })
    await open(); fireEvent.click(cancelBtn(rowOf('JV-0002'))!)
    expect(await screen.findByText(/Cancel Voucher — JV-0002/)).toBeTruthy()
    expect(screen.getByText(/cancelled by/i).textContent).toMatch(/reversing/i)
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: 'Wrong party' } })
    fireEvent.click(screen.getByRole('button', { name: /cancel voucher$/i }))
    await waitFor(() => expect(api.reverseVoucher).toHaveBeenCalledWith('v2', 'Wrong party'))
    expect(api.cancelVoucher).not.toHaveBeenCalled()
    await waitFor(() => expect(api.vouchers).toHaveBeenCalledTimes(2))
  })

  test('posted-voucher Cancel is hidden from users who may not reverse entries', async () => {
    useAuthStore.setState({ user: { id: 'u', role: 'cashier', can_reverse_entries: false } as any })
    await open()
    expect(cancelBtn(rowOf('JV-0002'))).toBeNull()
    expect(cancelBtn(rowOf('JV-0001'))).toBeTruthy()      // draft Cancel follows accounting.edit, unchanged
  })

  test('hidden for users without accounting.edit (the server would refuse them anyway); Post / Reverse are unaffected', async () => {
    perm.allowed = false
    await open()
    expect(cancelBtn(rowOf('JV-0001'))).toBeNull()          // (a draft's Cancel needs accounting.edit)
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

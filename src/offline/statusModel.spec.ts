import { describe, it, expect } from 'vitest'
import { amountOf, describe as describeTxn, serverNumber, sortForDashboard, formatAgo } from './statusModel'
const t = (o: any = {}): any => ({ client_txn_id: Math.random().toString(), type: 'sale', created_at: '2026-06-01T10:00:00.000Z', payload: { items: [{ amount: 100, cc_amount: 5 }, { amount: 50 }] }, temp_ref: 'OFFLINE-AB12CD', status: 'pending', retry_count: 0, ...o })

describe('status model', () => {
  it('shows the server voucher number only after sync; before that only the temp ref is real', () => {
    expect(serverNumber(t())).toBeNull()
    expect(serverNumber(t({ status: 'synced', server_response: { invoice_no: 'INV-2083-00042' } }))).toBe('INV-2083-00042')
    expect(serverNumber(t({ status: 'synced', server_response: { bill_no: 'PB-7' } }))).toBe('PB-7')
    expect(serverNumber(t({ status: 'attention', server_response: { invoice_no: 'X' } }))).toBeNull()
  })
  it('amount: captured summary first, else summed from lines', () => {
    expect(amountOf(t({ summary: { amount: 999 } }))).toBe(999); expect(amountOf(t())).toBe(155)
  })
  it('labels and attention flags', () => {
    expect(describeTxn(t({ status: 'attention', last_error: 'Insufficient stock' }))).toMatchObject({ label: 'Needs attention', needsAction: true, reason: 'Insufficient stock' })
    expect(describeTxn(t({ status: 'failed' }))).toMatchObject({ label: 'Waiting to retry', needsAction: false })
    expect(describeTxn(t({ status: 'pending' }))).toMatchObject({ label: 'Pending synchronization' })
    expect(describeTxn(t({ status: 'pending', error_kind: 'session' }))).toMatchObject({ label: 'Sign in to sync', needsAction: true })
  })
  it('sorts attention first, then in upload order, synced last (newest first)', () => {
    const a = t({ status: 'synced', created_at: '2026-06-01T01:00:00Z' }), b = t({ status: 'synced', created_at: '2026-06-01T02:00:00Z' })
    const c = t({ status: 'pending', created_at: '2026-06-01T03:00:00Z' }), d = t({ status: 'pending', created_at: '2026-06-01T04:00:00Z' }), e = t({ status: 'attention', created_at: '2026-06-01T05:00:00Z' })
    expect(sortForDashboard([a, d, b, e, c])).toEqual([e, c, d, b, a])
  })
  it('formatAgo', () => {
    const now = Date.parse('2026-06-01T12:00:00Z')
    expect(formatAgo(null)).toBe('Never'); expect(formatAgo('2026-06-01T11:59:40Z', now)).toBe('Just now'); expect(formatAgo('2026-06-01T11:30:00Z', now)).toBe('30 min ago')
  })
})

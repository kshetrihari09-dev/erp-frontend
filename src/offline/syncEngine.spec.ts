import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, vi } from 'vitest'

const api = vi.hoisted(() => ({ sale: vi.fn(), purchase: vi.fn() }))
vi.mock('@/services/api', () => ({ salesAPI: { create: api.sale }, purchasesAPI: { create: api.purchase } }))

import { runSync, classifyError, isDue, backoffMs, MAX_RETRIES, isSyncRunning } from './syncEngine'
import { enqueueSale, enqueueTransaction, listQueue, updateQueueItem, reservedByBatch } from './syncQueue'

let n = 0
const co = () => `eng-${++n}-${Math.random().toString(36).slice(2, 8)}`
const sale = (extra: Record<string, unknown> = {}) => ({ date_ad: '2026-06-01', payment_mode: 'cash', items: [{ product_id: 'p', batch_id: 'b', qty: 2, amount: 200 }], ...extra })
const ok = (data: object) => Promise.resolve({ data: { data } })
const httpErr = (status: number | undefined, extra: Record<string, unknown> = {}) => Object.assign(new Error(String(extra.message ?? 'x')), { status, ...extra })

beforeEach(() => { api.sale.mockReset(); api.purchase.mockReset() })

describe('classifyError', () => {
  it.each([
    [httpErr(undefined), 'network', true],
    [httpErr(401), 'session', true],
    [httpErr(403), 'permission', false],
    [httpErr(409, { code: 'INSUFFICIENT_STOCK' }), 'stock_conflict', false],
    [httpErr(409, { message: 'Insufficient stock for X' }), 'stock_conflict', false],
    [httpErr(400, { code: 'FISCAL_YEAR_CLOSED', retryable: false }), 'fiscal_locked', false],
    [httpErr(500), 'server', true], [httpErr(503), 'server', true], [httpErr(429), 'server', true], [httpErr(408), 'server', true],
    [httpErr(422, { message: 'bad' }), 'validation', false],
    [httpErr(400, { retryable: false, message: 'Accounting period is locked' }), 'fiscal_locked', false],
  ])('%#', (err, kind, retryable) => { expect(classifyError(err)).toMatchObject({ kind, retryable }) })
})

describe('scheduling helpers', () => {
  it('backoff doubles from 30 s and caps at 30 min', () => {
    expect(backoffMs(0)).toBe(30_000); expect(backoffMs(1)).toBe(60_000); expect(backoffMs(3)).toBe(240_000); expect(backoffMs(20)).toBe(30 * 60_000)
  })
  it('isDue: pending now; failed only once next_retry_at passes; attention / synced / syncing never', () => {
    const base: any = { client_txn_id: 'x', retry_count: 1 }
    const now = Date.now()
    expect(isDue({ ...base, status: 'pending' }, now)).toBe(true)
    expect(isDue({ ...base, status: 'failed', next_retry_at: new Date(now + 5000).toISOString() }, now)).toBe(false)
    expect(isDue({ ...base, status: 'failed', next_retry_at: new Date(now - 1).toISOString() }, now)).toBe(true)
    expect(isDue({ ...base, status: 'failed', retry_count: MAX_RETRIES }, now)).toBe(false)
    for (const s of ['attention', 'synced', 'syncing']) expect(isDue({ ...base, status: s }, now)).toBe(false)
  })
})

describe('runSync', () => {
  let c: string
  beforeEach(() => { c = co() })

  it('uploads in created_at order, one at a time, and stores the server voucher number', async () => {
    const calls: string[] = []
    api.sale.mockImplementation((p: any) => { calls.push(p.tag); return ok({ id: 's-' + p.tag, invoice_no: 'INV-' + p.tag }) })
    api.purchase.mockImplementation((p: any) => { calls.push('purchase-' + p.tag); return ok({ id: 'p1', bill_no: 'PB-1' }) })
    await enqueueTransaction(c, 'u', 'purchase', { tag: 'A', items: [{ product_id: 'p', qty: 10 }] })
    await new Promise(r => setTimeout(r, 5))
    await enqueueSale(c, 'u', sale({ tag: 'B' }))
    await new Promise(r => setTimeout(r, 5))
    await enqueueSale(c, 'u', sale({ tag: 'C' }))
    const r = await runSync(c)
    expect(calls).toEqual(['purchase-A', 'B', 'C'])                    // purchase (earlier) before the sales that rely on its stock
    expect(r).toMatchObject({ attempted: 3, synced: 3, failed: 0, attention: 0 })
    const q = await listQueue(c)
    expect(q.every(t => t.status === 'synced' && t.synced_at)).toBe(true)
    expect((q.find(t => t.type === 'purchase')!.server_response as any).bill_no).toBe('PB-1')
    expect((await reservedByBatch(c)).batch.size).toBe(0)               // provisional stock released once the server owns it
  })

  it('sends the SAME client_txn_id the queue stored, and never uploads a synced transaction twice', async () => {
    api.sale.mockImplementation(() => ok({ invoice_no: 'INV-1' }))
    const t = await enqueueSale(c, 'u', sale())
    await runSync(c); await runSync(c); await runSync(c)
    expect(api.sale).toHaveBeenCalledTimes(1)
    expect(api.sale.mock.calls[0][0].client_txn_id).toBe(t.client_txn_id)
  })

  it('concurrent runs share one run: each transaction is uploaded exactly once', async () => {
    let release!: () => void
    api.sale.mockImplementation(() => new Promise(res => { release = () => res({ data: { data: { invoice_no: 'X' } } }) }))
    await enqueueSale(c, 'u', sale())
    const runs = [runSync(c), runSync(c), runSync(c), runSync(c)]
    await new Promise(r => setTimeout(r, 30))
    expect(isSyncRunning(c)).toBe(true)
    release()
    const res = await Promise.all(runs)
    expect(api.sale).toHaveBeenCalledTimes(1)
    expect(res.filter(r => !r.skipped).length).toBe(1)
    expect(isSyncRunning(c)).toBe(false)
  })

  it('network failure: stops the whole run, everything stays pending, no retry is consumed', async () => {
    api.sale.mockRejectedValue(httpErr(undefined, { message: 'Network Error' }))
    await enqueueSale(c, 'u', sale()); await enqueueSale(c, 'u', sale())
    const r = await runSync(c)
    expect(r.stoppedOffline).toBe(true); expect(api.sale).toHaveBeenCalledTimes(1)     // did not hammer the rest
    const q = await listQueue(c)
    expect(q.every(t => t.status === 'pending' && t.retry_count === 0)).toBe(true)
  })

  it('401: stops the run and asks for sign-in; items stay pending (not failed, not discarded)', async () => {
    api.sale.mockRejectedValue(httpErr(401, { message: 'Unauthorized' }))
    await enqueueSale(c, 'u', sale()); await enqueueSale(c, 'u', sale())
    const r = await runSync(c)
    expect(r.needsLogin).toBe(true); expect(api.sale).toHaveBeenCalledTimes(1)
    const q = await listQueue(c)
    expect(q.every(t => t.status === 'pending' && t.retry_count === 0)).toBe(true)
    expect(q[0].error_kind).toBe('session'); expect(q[1].error_kind).toBeUndefined()      // the 2nd was never attempted
  })

  it('stock conflict: marked "attention" with the reason, kept (never deleted), and does NOT block the next transaction', async () => {
    api.sale.mockRejectedValueOnce(httpErr(409, { code: 'INSUFFICIENT_STOCK', message: 'Insufficient stock for "Para" (requested 5, available 1)' }))
    api.sale.mockImplementationOnce(() => ok({ invoice_no: 'INV-2' }))
    const a = await enqueueSale(c, 'u', sale()); await new Promise(r => setTimeout(r, 3)); const b = await enqueueSale(c, 'u', sale())
    const r = await runSync(c)
    expect(r).toMatchObject({ attention: 1, synced: 1 })
    const q = Object.fromEntries((await listQueue(c)).map(t => [t.client_txn_id, t]))
    expect(q[a.client_txn_id]).toMatchObject({ status: 'attention', error_kind: 'stock_conflict', error_code: 'INSUFFICIENT_STOCK' })
    expect(q[a.client_txn_id].last_error).toMatch(/Insufficient stock/)
    expect(q[b.client_txn_id].status).toBe('synced')
    expect((await reservedByBatch(c)).batch.get('b')).toBe(-2)           // the conflicted invoice still holds its provisional stock
  })

  it.each([
    ['locked fiscal year', httpErr(400, { code: 'FISCAL_YEAR_CLOSED', message: 'Fiscal year closed', retryable: false }), 'fiscal_locked'],
    ['permission denied', httpErr(403, { message: 'Forbidden' }), 'permission'],
    ['validation', httpErr(400, { message: 'Bad batch' }), 'validation'],
  ])('%s → attention, not retried automatically', async (_n, err, kind) => {
    api.sale.mockRejectedValue(err)
    await enqueueSale(c, 'u', sale())
    await runSync(c)
    const [t] = await listQueue(c)
    expect(t).toMatchObject({ status: 'attention', error_kind: kind }); expect(t.next_retry_at).toBeUndefined()
    await runSync(c)
    expect(api.sale).toHaveBeenCalledTimes(1)                           // an attention item is never auto-retried
  })

  it('server error (5xx): "failed" with exponential backoff; retried only once due; escalates to attention after MAX_RETRIES', async () => {
    api.sale.mockRejectedValue(httpErr(503, { message: 'Service unavailable' }))
    const t0 = await enqueueSale(c, 'u', sale())
    await runSync(c)
    let [t] = await listQueue(c)
    expect(t).toMatchObject({ status: 'failed', retry_count: 1, error_kind: 'server', attempts: 1 })
    expect(new Date(t.next_retry_at!).getTime()).toBeGreaterThan(Date.now())
    await runSync(c); expect(api.sale).toHaveBeenCalledTimes(1)          // not due yet → untouched
    for (let i = 1; i < MAX_RETRIES; i++) {
      await updateQueueItem(c, t0.client_txn_id, { next_retry_at: new Date(Date.now() - 1).toISOString() })
      await runSync(c)
    }
    ;[t] = await listQueue(c)
    expect(t.status).toBe('attention'); expect(t.attempts).toBe(MAX_RETRIES)
  })

  it('honours Retry-After on 429', async () => {
    api.sale.mockRejectedValue(httpErr(429, { retryAfterMs: 10 * 60_000 }))
    await enqueueSale(c, 'u', sale()); await runSync(c)
    const [t] = await listQueue(c)
    expect(new Date(t.next_retry_at!).getTime() - Date.now()).toBeGreaterThan(9 * 60_000)
  })

  it('an in-flight transaction found after an app restart is re-sent with the same key (server dedupes)', async () => {
    const t = await enqueueSale(c, 'u', sale())
    await updateQueueItem(c, t.client_txn_id, { status: 'pending' })
    api.sale.mockImplementation((p: any) => ok({ invoice_no: 'INV-9', replayed_for: p.client_txn_id }))
    await runSync(c)
    expect((await listQueue(c))[0].server_response).toMatchObject({ replayed_for: t.client_txn_id })
  })

  it('an unknown (newer) transaction type is kept and flagged, never dropped', async () => {
    const t = await enqueueSale(c, 'u', sale())
    await updateQueueItem(c, t.client_txn_id, { type: 'journal' as any })
    await runSync(c)
    expect((await listQueue(c))[0]).toMatchObject({ status: 'attention' })
  })

  it('companies are isolated: running company A never uploads company B\'s queue', async () => {
    const a = co(), b = co()
    api.sale.mockImplementation(() => ok({ invoice_no: 'I' }))
    await enqueueSale(b, 'u', sale())
    await runSync(a)
    expect(api.sale).not.toHaveBeenCalled(); expect((await listQueue(b))[0].status).toBe('pending')
  })
})

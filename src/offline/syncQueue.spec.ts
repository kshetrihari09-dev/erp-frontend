import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { openDB } from 'idb'
import { getOfflineDb } from './db'
import {
  enqueueTransaction, enqueueSale, listQueue, updateQueueItem, discardQueueItem, retryQueueItem, retryAllFailed,
  recoverInterrupted, queueStats, reservedByBatch, reservationsFor, countPending,
} from './syncQueue'

let n = 0
const co = () => `company-${++n}-${Math.random().toString(36).slice(2, 8)}`
const salePayload = (over: Record<string, unknown> = {}) => ({
  date_ad: '2026-06-01', payment_mode: 'cash', net_total: 1000,
  items: [{ product_id: 'p1', batch_id: 'b1', batch_no: 'B1', qty: 5, bonus: 2, rate: 100, amount: 500 }, { product_id: 'p2', batch_id: 'b2', qty: 3, rate: 100, amount: 300 }],
  ...over,
})

describe('offline queue — persistence & atomicity', () => {
  let c: string
  beforeEach(() => { c = co() })

  it('persists a queued sale with its original payload, a client_txn_id and a temp ref (survives re-opening the DB)', async () => {
    const t = await enqueueSale(c, 'u1', salePayload(), { party_name: 'ABC' })
    expect(t.status).toBe('pending'); expect(t.temp_ref).toMatch(/^OFFLINE-/); expect(t.payload.client_txn_id).toBe(t.client_txn_id)
    const stored = (await listQueue(c))[0]
    expect(stored.payload.items).toEqual(salePayload().items)        // original payload preserved verbatim
    expect(stored.summary?.party_name).toBe('ABC'); expect(stored.summary?.amount).toBe(1000)
    expect(await countPending(c)).toBe(1)
  })

  it('reuses the idempotency key the online attempt already sent (no second key → no duplicate invoice)', async () => {
    const key = '11111111-1111-4111-8111-111111111111'
    const t = await enqueueSale(c, 'u1', salePayload({ client_txn_id: key }))
    expect(t.client_txn_id).toBe(key)
    const again = await enqueueSale(c, 'u1', salePayload({ client_txn_id: key }))   // same submit queued twice → still ONE row
    expect(again.client_txn_id).toBe(key); expect((await listQueue(c)).length).toBe(1)
  })

  it('writes the provisional stock reservations in the same transaction; bonus never leaves stock; purchase adds', async () => {
    const t = await enqueueSale(c, 'u1', salePayload())
    const r = await reservedByBatch(c)
    expect(r.batch.get('b1')).toBe(-5); expect(r.batch.get('b2')).toBe(-3)        // qty only — bonus 2 is not deducted
    expect(r.product.get('p1')).toBe(-5)
    await enqueueTransaction(c, 'u1', 'purchase', { items: [{ product_id: 'p1', qty: 10 }] })
    expect((await reservedByBatch(c)).product.get('p1')).toBe(5)                   // -5 sale + 10 purchase
    expect(reservationsFor('sale', t.client_txn_id, salePayload()).length).toBe(2)
  })

  it('never double-counts: discarding a transaction releases exactly its reservations', async () => {
    const a = await enqueueSale(c, 'u1', salePayload()); await enqueueSale(c, 'u1', salePayload())
    expect((await reservedByBatch(c)).batch.get('b1')).toBe(-10)
    await discardQueueItem(c, a.client_txn_id)
    expect((await reservedByBatch(c)).batch.get('b1')).toBe(-5)
    expect((await listQueue(c)).length).toBe(1)
  })

  it('recoverInterrupted returns only in-flight uploads to pending and touches nothing else', async () => {
    const a = await enqueueSale(c, 'u1', salePayload()), b = await enqueueSale(c, 'u1', salePayload()), d = await enqueueSale(c, 'u1', salePayload())
    await updateQueueItem(c, a.client_txn_id, { status: 'syncing' })
    await updateQueueItem(c, b.client_txn_id, { status: 'attention', last_error: 'x' })
    await updateQueueItem(c, d.client_txn_id, { status: 'synced' })
    expect(await recoverInterrupted(c)).toBe(1)
    const by = Object.fromEntries((await listQueue(c)).map(t => [t.client_txn_id, t.status]))
    expect(by[a.client_txn_id]).toBe('pending'); expect(by[b.client_txn_id]).toBe('attention'); expect(by[d.client_txn_id]).toBe('synced')
  })

  it('manual retry keeps the SAME client_txn_id and clears the error; retryAllFailed covers failed + attention only', async () => {
    const a = await enqueueSale(c, 'u1', salePayload()), b = await enqueueSale(c, 'u1', salePayload()), p = await enqueueSale(c, 'u1', salePayload())
    await updateQueueItem(c, a.client_txn_id, { status: 'attention', error_kind: 'stock_conflict', last_error: 'no stock', retry_count: 3 })
    await updateQueueItem(c, b.client_txn_id, { status: 'failed', next_retry_at: new Date(Date.now() + 1e6).toISOString(), retry_count: 2 })
    expect(await retryAllFailed(c)).toBe(2)
    const q = await listQueue(c)
    for (const t of q) { expect(t.status).toBe('pending'); expect(t.last_error).toBeUndefined(); expect(t.retry_count).toBe(0) }
    expect(q.map(t => t.client_txn_id).sort()).toEqual([a.client_txn_id, b.client_txn_id, p.client_txn_id].sort())
    await retryQueueItem(c, a.client_txn_id)
  })

  it('stats count every state and expose the earliest scheduled retry', async () => {
    const [a, b, d] = [await enqueueSale(c, 'u', salePayload()), await enqueueSale(c, 'u', salePayload()), await enqueueSale(c, 'u', salePayload())]
    const soon = new Date(Date.now() + 5000).toISOString(), later = new Date(Date.now() + 60000).toISOString()
    await updateQueueItem(c, a.client_txn_id, { status: 'failed', next_retry_at: later })
    await updateQueueItem(c, b.client_txn_id, { status: 'failed', next_retry_at: soon })
    await updateQueueItem(c, d.client_txn_id, { status: 'synced', synced_at: '2026-06-02T00:00:00.000Z' })
    const s = await queueStats(c)
    expect(s).toMatchObject({ pending: 0, failed: 2, synced: 1, attention: 0, lastSyncedAt: '2026-06-02T00:00:00.000Z' })
    expect(s.nextRetryAt).toBe(new Date(soon).getTime())
  })
})

describe('company isolation & migration', () => {
  it('queues, reservations and catalogue of one company are invisible to another', async () => {
    const a = co(), b = co()
    await enqueueSale(a, 'u1', salePayload())
    expect((await listQueue(b)).length).toBe(0)
    expect((await reservedByBatch(b)).batch.size).toBe(0)
    const dbA = await getOfflineDb(a), dbB = await getOfflineDb(b)
    await dbA.put('products', { id: 'x', name: 'Only A' } as any)
    expect(await dbB.get('products', 'x')).toBeUndefined()
  })

  it('v1 → v2 upgrade keeps every queued transaction, recovers in-flight ones, escalates exhausted failures (nothing deleted)', async () => {
    const c = co(), name = `zerthix-offline-${c}`
    const v1 = await openDB(name, 1, {
      upgrade(db) {
        db.createObjectStore('products', { keyPath: 'id' }).createIndex('item_code', 'item_code')
        db.createObjectStore('batches', { keyPath: 'id' }).createIndex('product_id', 'product_id')
        db.createObjectStore('parties', { keyPath: 'id' }).createIndex('phone', 'phone')
        const q = db.createObjectStore('syncQueue', { keyPath: 'client_txn_id' }); q.createIndex('status', 'status'); q.createIndex('created_at', 'created_at')
        db.createObjectStore('meta', { keyPath: 'key' })
      },
    })
    const base = { type: 'sale', created_at: '2026-06-01T00:00:00.000Z', device_id: 'd', user_id: 'u', payload: { items: [] }, temp_ref: 'OFFLINE-1', retry_count: 0 }
    await v1.put('syncQueue', { ...base, client_txn_id: 'a', status: 'syncing' })
    await v1.put('syncQueue', { ...base, client_txn_id: 'b', status: 'failed', retry_count: 8, last_error: 'period locked' })
    await v1.put('syncQueue', { ...base, client_txn_id: 'c', status: 'synced' })
    await v1.put('syncQueue', { ...base, client_txn_id: 'd', status: 'pending' })
    await v1.put('products', { id: 'p', name: 'Kept' })
    v1.close()

    const db = await getOfflineDb(c)                  // runs the v2 upgrade
    const rows = Object.fromEntries((await db.getAll('syncQueue')).map(t => [t.client_txn_id, t.status]))
    expect(rows).toEqual({ a: 'pending', b: 'attention', c: 'synced', d: 'pending' })
    expect((await db.get('products', 'p'))?.name).toBe('Kept')
    expect(db.objectStoreNames.contains('suppliers')).toBe(true); expect(db.objectStoreNames.contains('reservations')).toBe(true)
  })
})

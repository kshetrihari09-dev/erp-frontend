/**
 * offline/syncQueue.ts
 *
 * CRUD over the `syncQueue` IndexedDB store (db.ts) plus the provisional-stock ledger (`reservations`). It only answers
 * "what is in the queue right now" — WHEN and HOW to upload is syncEngine.ts / OfflineProvider.tsx.
 *
 * Durability: a transaction is written to IndexedDB in ONE readwrite transaction together with its stock reservations, so a
 * crash can never leave a queued invoice without its provisional deduction (or the reverse). Nothing here ever deletes a
 * queued transaction except the explicit, user-initiated discardQueueItem().
 */
import { getOfflineDb, type QueuedTransaction, type QueuedTxnType, type StockReservation, type SyncStatus } from './db'
import { generateClientTxnId, generateTempRef, getDeviceId } from './idGen'

/** Free ("bonus") quantity does NOT leave stock on this ERP's sales (the server deducts `qty` only — see the stock register
 *  note "free qty is shown for reference; it does not change stock"), so the provisional ledger must not deduct it either. */
export const BONUS_AFFECTS_STOCK = false

type Line = { product_id?: string; batch_id?: string; batch_no?: string; qty?: number | string; bonus?: number | string }

/** Provisional stock movements implied by a payload — the SAME quantities the server will deduct/add when it accepts it. */
export function reservationsFor(type: QueuedTxnType, clientTxnId: string, payload: Record<string, unknown>, now = new Date().toISOString()): StockReservation[] {
  const items = (Array.isArray(payload.items) ? payload.items : []) as Line[]
  const out: StockReservation[] = []
  items.forEach((it, i) => {
    if (!it.product_id) return
    const qty = Number(it.qty) || 0
    const bonus = BONUS_AFFECTS_STOCK ? (Number(it.bonus) || 0) : 0
    const q = qty + bonus
    if (!(q > 0)) return
    out.push({
      key: `${clientTxnId}:${i}`, client_txn_id: clientTxnId, product_id: it.product_id,
      batch_id: it.batch_id || undefined, batch_no: it.batch_no || undefined,
      qty_delta: type === 'sale' ? -q : q, created_at: now,
    })
  })
  return out
}

function summaryOf(payload: Record<string, unknown>, extra?: QueuedTransaction['summary']): QueuedTransaction['summary'] {
  const p = payload as any
  return {
    amount: Number(extra?.amount ?? p.net_total ?? p.grand_total ?? p.total ?? 0) || undefined,
    party_name: extra?.party_name, doc_date: extra?.doc_date ?? p.date_ad ?? p.date,
  }
}

/** Queue any supported transaction. Returns the stored record (with its temporary reference). */
export async function enqueueTransaction(
  companyId: string, userId: string, type: QueuedTxnType,
  payload: Record<string, unknown>, summary?: QueuedTransaction['summary'],
): Promise<QueuedTransaction> {
  // reuse the key the online attempt already used (see SalesPage / PurchasePage), else mint one
  const client_txn_id = typeof payload.client_txn_id === 'string' && payload.client_txn_id ? payload.client_txn_id : generateClientTxnId()
  const created_at = new Date().toISOString()
  const txn: QueuedTransaction = {
    client_txn_id, type, created_at, device_id: getDeviceId(), user_id: userId,
    // original payload preserved verbatim (+ the idempotency key the server dedupes on)
    payload: { ...payload, client_txn_id },
    temp_ref: generateTempRef(client_txn_id),
    status: 'pending', retry_count: 0, attempts: 0,
    summary: summaryOf(payload, summary),
  }
  const db = await getOfflineDb(companyId)
  const tx = db.transaction(['syncQueue', 'reservations'], 'readwrite')
  await tx.objectStore('syncQueue').put(txn)
  for (const r of reservationsFor(type, client_txn_id, txn.payload, created_at)) await tx.objectStore('reservations').put(r)
  await tx.done
  return txn
}

/** Back-compat wrapper — the Sales page and existing tests call this. */
export function enqueueSale(companyId: string, userId: string, payload: Record<string, unknown>, summary?: QueuedTransaction['summary']) {
  return enqueueTransaction(companyId, userId, 'sale', payload, summary)
}

export async function listQueue(companyId: string, status?: SyncStatus): Promise<QueuedTransaction[]> {
  const db = await getOfflineDb(companyId)
  const all = await db.getAllFromIndex('syncQueue', 'created_at')
  return status ? all.filter(t => t.status === status) : all
}

export async function countPending(companyId: string): Promise<number> {
  const db = await getOfflineDb(companyId)
  return (await db.getAllFromIndex('syncQueue', 'status', 'pending')).length
}

export async function updateQueueItem(companyId: string, clientTxnId: string, patch: Partial<QueuedTransaction>): Promise<void> {
  const db = await getOfflineDb(companyId)
  const tx = db.transaction('syncQueue', 'readwrite')
  const existing = await tx.store.get(clientTxnId)
  if (existing) await tx.store.put({ ...existing, ...patch })
  await tx.done
}

/** Frees the provisional stock a transaction was holding (after it synced — the server now owns the quantity — or after the
 *  person deliberately discarded it). */
export async function releaseReservations(companyId: string, clientTxnId: string): Promise<void> {
  const db = await getOfflineDb(companyId)
  const tx = db.transaction('reservations', 'readwrite')
  const keys = await tx.store.index('client_txn_id').getAllKeys(clientTxnId)
  for (const k of keys) await tx.store.delete(k)
  await tx.done
}

/** Σ provisional quantity per batch / per product for everything still waiting to upload. */
export async function reservedByBatch(companyId: string): Promise<{ batch: Map<string, number>; product: Map<string, number> }> {
  const db = await getOfflineDb(companyId)
  const all = await db.getAll('reservations')
  const batch = new Map<string, number>(), product = new Map<string, number>()
  for (const r of all) {
    if (r.batch_id) batch.set(r.batch_id, (batch.get(r.batch_id) || 0) + r.qty_delta)
    product.set(r.product_id, (product.get(r.product_id) || 0) + r.qty_delta)
  }
  return { batch, product }
}

/** Failed transactions are never silently removed — this is only the person's deliberate "Discard" on the review screen. */
export async function discardQueueItem(companyId: string, clientTxnId: string): Promise<void> {
  const db = await getOfflineDb(companyId)
  const tx = db.transaction(['syncQueue', 'reservations'], 'readwrite')
  const item = await tx.objectStore('syncQueue').get(clientTxnId)
  // a synced record is history (kept so the dashboard can show the server voucher number); an unsynced one is the person's call
  if (item) await tx.objectStore('syncQueue').delete(clientTxnId)
  const keys = await tx.objectStore('reservations').index('client_txn_id').getAllKeys(clientTxnId)
  for (const k of keys) await tx.objectStore('reservations').delete(k)
  await tx.done
}

/** Manual "retry now" for one item: immediately due again, never regenerates the client_txn_id (so the server still sees the
 *  exact same idempotent transaction). Works on 'failed' and 'attention' items. */
export async function retryQueueItem(companyId: string, clientTxnId: string): Promise<void> {
  await updateQueueItem(companyId, clientTxnId, { status: 'pending', retry_count: 0, next_retry_at: undefined, last_error: undefined, error_kind: undefined, error_code: undefined })
}

/** "Retry failed transactions": every failed / needs-attention item becomes due at once. */
export async function retryAllFailed(companyId: string): Promise<number> {
  const items = (await listQueue(companyId)).filter(t => t.status === 'failed' || t.status === 'attention')
  for (const t of items) await retryQueueItem(companyId, t.client_txn_id)
  return items.length
}

/** App start / reconnect: an upload that was 'syncing' when the page died has an unknown outcome → back to 'pending'. Safe:
 *  re-uploading is idempotent server-side (client_txn_id). Never touches any other status. */
export async function recoverInterrupted(companyId: string): Promise<number> {
  const db = await getOfflineDb(companyId)
  const tx = db.transaction('syncQueue', 'readwrite')
  let n = 0
  let c = await tx.store.openCursor()
  while (c) {
    if (c.value.status === 'syncing') { await c.update({ ...c.value, status: 'pending' }); n++ }
    c = await c.continue()
  }
  await tx.done
  return n
}

export interface QueueStats {
  pending: number; syncing: number; failed: number; attention: number; synced: number
  /** earliest future retry among 'failed' items (ms epoch) — the provider schedules its timer from this */
  nextRetryAt: number | null
  lastSyncedAt: string | null
}
export async function queueStats(companyId: string): Promise<QueueStats> {
  const all = await listQueue(companyId)
  const s: QueueStats = { pending: 0, syncing: 0, failed: 0, attention: 0, synced: 0, nextRetryAt: null, lastSyncedAt: null }
  for (const t of all) {
    s[t.status]++
    if (t.status === 'failed' && t.next_retry_at) {
      const at = new Date(t.next_retry_at).getTime()
      if (s.nextRetryAt === null || at < s.nextRetryAt) s.nextRetryAt = at
    }
    if (t.status === 'synced' && t.synced_at && (!s.lastSyncedAt || t.synced_at > s.lastSyncedAt)) s.lastSyncedAt = t.synced_at
  }
  return s
}

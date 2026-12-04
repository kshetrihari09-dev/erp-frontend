/**
 * offline/syncEngine.ts
 *
 * Uploads queued offline transactions to the EXISTING create endpoints (salesAPI.create / purchasesAPI.create): no parallel
 * endpoint, no bypass of the server's validation, stock deduction, fiscal-year checks or voucher posting — the server stays
 * the only authority. This file decides what to send, in what order, and what a response MEANS.
 *
 * Guarantees
 *  • ONE run at a time per company (module mutex + a cross-tab Web Lock where supported): two triggers (reconnect, timer, manual
 *    button, another tab) can never upload concurrently. Server-side client_txn_id idempotency is the second line of defence.
 *  • Strict created_at order, one transaction at a time — two offline sales of the same low-stock batch reach the server in the
 *    order they happened, and a purchase made before a sale is posted before it.
 *  • Network failure ≠ business rejection:
 *      network (no HTTP response) → stop the whole run, leave everything pending, retry on reconnect;
 *      session expired (401)      → stop the run, items stay pending (a person must sign in — never counted as a failure);
 *      429 / 5xx / timeout        → 'failed' + exponential backoff (next_retry_at), retried automatically while the app is open;
 *      409 stock / 403 permission / locked fiscal year / validation → 'attention': kept, never auto-retried, never discarded.
 *  • A synced transaction keeps the server's real voucher number; its provisional stock reservation is released.
 */
import { salesAPI, purchasesAPI } from '@/services/api'
import { MAX_RETRIES, type QueuedTransaction, type QueuedTxnType, type SyncErrorKind } from './db'
import { listQueue, updateQueueItem, releaseReservations } from './syncQueue'

export { MAX_RETRIES }

/** 30s, 1m, 2m, 4m … capped at 30m. */
export function backoffMs(retryCount: number): number {
  return Math.min(30_000 * 2 ** retryCount, 30 * 60_000)
}

export interface SyncRunResult {
  attempted: number
  synced:    number
  /** retryable failures (will be retried automatically) */
  failed:    number
  /** business rejections that need a person */
  attention: number
  /** stopped early because the connection dropped again mid-run */
  stoppedOffline: boolean
  /** stopped because the server session is no longer valid (401) — sign in again, then sync */
  needsLogin: boolean
  /** another run was already in progress — nothing was done */
  skipped?: boolean
}

type Uploader = (payload: Record<string, unknown>) => Promise<{ data: { data?: unknown } }>
/** Every queueable type and the existing online call that posts it. Adding a type = adding a line here (its route MUST accept
 *  client_txn_id idempotently, and its business rules must not need server history the device does not have). */
export const REGISTRY: Record<QueuedTxnType, Uploader> = {
  sale:     (p) => salesAPI.create(p as any) as any,
  purchase: (p) => purchasesAPI.create(p as any) as any,
}

export function isNetworkError(err: any): boolean {
  // http.ts reshapes every rejection to { message, status, … }; `status` is undefined only when axios got NO HTTP response
  // at all (DNS failure, refused connection, timeout, blocked preflight) — "we're not really online".
  return err?.status === undefined
}

const FISCAL_CODES = /FISCAL|PERIOD|LOCKED|CLOSED/i

/** What a rejection means and whether replaying the identical payload could ever succeed. */
export function classifyError(err: any): { kind: SyncErrorKind; retryable: boolean; code?: string | number } {
  if (isNetworkError(err)) return { kind: 'network', retryable: true }
  const status = Number(err?.status), code = err?.code as string | undefined
  if (status === 401) return { kind: 'session', retryable: true, code: status }
  if (status === 403) return { kind: 'permission', retryable: false, code: code ?? status }
  if (code === 'INSUFFICIENT_STOCK' || (status === 409 && /stock/i.test(String(err?.message)))) return { kind: 'stock_conflict', retryable: false, code: code ?? status }
  if ((code && FISCAL_CODES.test(code)) || (err?.retryable === false && /fiscal|period|locked|closed/i.test(String(err?.message)))) return { kind: 'fiscal_locked', retryable: false, code: code ?? status }
  if (status === 408 || status === 425 || status === 429 || status >= 500) return { kind: 'server', retryable: true, code: code ?? status }
  if (err?.retryable === false) return { kind: 'validation', retryable: false, code: code ?? status }
  // any other 4xx: the server understood and refused this payload
  return { kind: 'validation', retryable: false, code: code ?? status }
}

/** Is this item due for an upload attempt right now? ('attention' and 'synced' never are — they wait for a person / are done.) */
export function isDue(item: QueuedTransaction, now = Date.now()): boolean {
  if (item.status === 'synced' || item.status === 'attention' || item.status === 'syncing') return false
  if (item.status === 'failed' && item.retry_count >= MAX_RETRIES) return false
  if (!item.next_retry_at) return true
  return new Date(item.next_retry_at).getTime() <= now
}

const running = new Map<string, Promise<SyncRunResult>>()

/** Runs one sync pass (drains whatever is due now). Re-entrant calls return the run already in progress. */
export function runSync(
  companyId: string,
  onItemSynced?: (item: QueuedTransaction) => void,
  opts: { shouldStop?: () => boolean } = {},
): Promise<SyncRunResult> {
  const existing = running.get(companyId)
  if (existing) return existing.then(r => ({ ...r, skipped: true }))
  const p = withCrossTabLock(companyId, () => doRun(companyId, onItemSynced, opts))
    .finally(() => { running.delete(companyId) })
  running.set(companyId, p)
  return p
}

export function isSyncRunning(companyId: string): boolean { return running.has(companyId) }

async function withCrossTabLock<T>(companyId: string, fn: () => Promise<T>): Promise<T> {
  const locks = (typeof navigator !== 'undefined' ? (navigator as any).locks : undefined)
  if (!locks?.request) return fn()
  // ifAvailable: if another tab holds the lock, this run is a no-op (that tab is already draining the same queue)
  const out = await locks.request(`zerthix-sync-${companyId}`, { ifAvailable: true }, async (lock: unknown) => {
    if (!lock) return { skippedByOtherTab: true } as const
    return fn()
  })
  if (out && (out as any).skippedByOtherTab) return { attempted: 0, synced: 0, failed: 0, attention: 0, stoppedOffline: false, needsLogin: false, skipped: true } as unknown as T
  return out as T
}

async function doRun(companyId: string, onItemSynced: ((i: QueuedTransaction) => void) | undefined, opts: { shouldStop?: () => boolean }): Promise<SyncRunResult> {
  const result: SyncRunResult = { attempted: 0, synced: 0, failed: 0, attention: 0, stoppedOffline: false, needsLogin: false }
  // snapshot of what is due; re-read each item right before upload so a manual discard / retry made meanwhile is honoured
  const due = (await listQueue(companyId)).filter(t => isDue(t))

  for (const snap of due) {
    if (opts.shouldStop?.()) break
    const fresh = (await listQueue(companyId)).find(t => t.client_txn_id === snap.client_txn_id)
    if (!fresh || !isDue(fresh)) continue                       // discarded / already synced / re-scheduled meanwhile
    const upload = REGISTRY[fresh.type]
    if (!upload) {                                              // unknown type (newer app wrote it): keep it, flag it, never drop it
      await updateQueueItem(companyId, fresh.client_txn_id, { status: 'attention', error_kind: 'validation', last_error: `Unsupported transaction type "${fresh.type}" — update the app.` })
      result.attention++; continue
    }

    result.attempted++
    const attempts = (fresh.attempts ?? 0) + 1
    await updateQueueItem(companyId, fresh.client_txn_id, { status: 'syncing', attempts, last_attempt_at: new Date().toISOString() })

    try {
      // payload already contains client_txn_id (enqueueTransaction) → server dedupes a retried upload and replays the original result
      const res = await upload(fresh.payload)
      const server_response = res.data?.data as any
      await updateQueueItem(companyId, fresh.client_txn_id, {
        status: 'synced', server_response, synced_at: new Date().toISOString(),
        last_error: undefined, error_kind: undefined, error_code: undefined, next_retry_at: undefined,
      })
      await releaseReservations(companyId, fresh.client_txn_id)
      result.synced++
      onItemSynced?.({ ...fresh, status: 'synced', server_response })
    } catch (err: any) {
      const c = classifyError(err)

      if (c.kind === 'network') {
        // not actually online: leave this item and everything behind it exactly as it was
        await updateQueueItem(companyId, fresh.client_txn_id, { status: 'pending' })
        result.stoppedOffline = true
        break
      }
      if (c.kind === 'session') {
        // the connection is fine but the login is not: nothing can upload until the person signs in again. Not a failure of the
        // transaction itself, so it neither consumes a retry nor changes its state beyond a visible reason.
        await updateQueueItem(companyId, fresh.client_txn_id, { status: 'pending', last_error: 'Sign in again to sync this transaction.', error_kind: 'session', error_code: 401 })
        result.needsLogin = true
        break
      }

      if (!c.retryable) {
        await updateQueueItem(companyId, fresh.client_txn_id, {
          status: 'attention', last_error: err?.message || 'Rejected by the server', error_kind: c.kind, error_code: c.code,
          retry_count: fresh.retry_count, next_retry_at: undefined,
        })
        result.attention++
        continue        // one rejected transaction must not block the rest of the queue
      }

      const retry_count = fresh.retry_count + 1
      const exhausted = retry_count >= MAX_RETRIES
      // honour the server's own Retry-After on 429 when it gave one
      const wait = Math.max(backoffMs(retry_count), Number(err?.retryAfterMs) || 0)
      await updateQueueItem(companyId, fresh.client_txn_id, {
        status: exhausted ? 'attention' : 'failed', retry_count,
        last_error: err?.message || 'Sync failed', error_kind: c.kind, error_code: c.code,
        next_retry_at: exhausted ? undefined : new Date(Date.now() + wait).toISOString(),
      })
      exhausted ? result.attention++ : result.failed++
    }
  }
  return result
}

/** Items still waiting for the server (anything not synced) — "Syncing N transactions…". */
export async function pendingSyncCount(companyId: string): Promise<number> {
  return (await listQueue(companyId)).filter(t => t.status !== 'synced').length
}

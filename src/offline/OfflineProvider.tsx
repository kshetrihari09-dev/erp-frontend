/**
 * offline/OfflineProvider.tsx
 *
 * The one place that decides WHEN to sync (db / catalogSync / syncQueue / syncEngine are timing-agnostic). Mounted once at the
 * app root, reads company/user from authStore (no auth of its own), exposes connectivity + queue + catalog state.
 *
 * Triggers (all funnel into ONE guarded drain, so they can never overlap):
 *   • company available while online (login / company switch) — recover interrupted uploads, drain queue, refresh catalog
 *   • connectivity returns (offline → online)
 *   • a scheduled timer for the earliest `next_retry_at` of any failed item — retries run while the app stays open, with no
 *     reconnect event needed (previously a backoff only ever fired on the next reconnect)
 *   • a 60 s foreground heartbeat while anything is waiting (the reliable fallback: browser Background Sync is not universal,
 *     and this app keeps its auth token in memory only, so a service worker could not upload on its own anyway)
 *   • tab becomes visible / window focus
 *   • the manual "Sync now" / "Retry failed" buttons
 * Application restart: the queue lives in IndexedDB; on start `recoverInterrupted` returns any upload that died mid-flight to
 * pending, and the first online drain re-sends it — idempotent server-side via client_txn_id.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import useAuthStore from '@/store/authStore'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import { syncCatalog, CatalogSyncRateLimited, CatalogStorageError, getCatalogStatus, subscribeCatalogProgress, getStorageEstimate, type CatalogSyncProgress } from './catalogSync'
import { runSync, isSyncRunning, type SyncRunResult } from './syncEngine'
import { enqueueTransaction, listQueue, retryQueueItem, retryAllFailed, discardQueueItem, queueStats, recoverInterrupted, type QueueStats } from './syncQueue'
import type { QueuedTransaction, QueuedTxnType } from './db'

type SyncPhase = 'idle' | 'syncing-queue' | 'syncing-catalog'

export interface CatalogInfo {
  lastCatalogSync: string | null
  lastCatalogAttempt: string | null
  lastCatalogError: { at: string; message: string; kind: string } | null
  counts: { products: number; customers: number; suppliers: number; batches: number }
}

interface OfflineContextValue {
  isOnline:        boolean
  /** raw network/server reachability (true even in an offline-unlocked session) */
  connected:       boolean
  /** the app is running on the device-local offline sign-in: sign in online to upload queued transactions */
  offlineSession:  boolean
  checkingOnline:  boolean
  syncPhase:       SyncPhase
  /** transactions not yet accepted by the server (pending + syncing + failed + attention) */
  pendingCount:    number
  stats:           QueueStats
  catalog:         CatalogInfo | null
  catalogProgress: CatalogSyncProgress | null
  /** true when the server rejected our session (401): sign in again, then sync */
  needsLogin:      boolean
  /** set when device storage is full / unavailable */
  storageProblem:  string | null
  justSyncedCount: number
  enqueueOfflineSale:     (payload: Record<string, unknown>, summary?: QueuedTransaction['summary']) => Promise<QueuedTransaction>
  enqueueOfflinePurchase: (payload: Record<string, unknown>, summary?: QueuedTransaction['summary']) => Promise<QueuedTransaction>
  /** Upload what is due, then refresh the catalog. */
  syncNow:        () => Promise<void>
  /** Manual full refresh of the offline catalog (ignores the incremental cursor). */
  refreshCatalog: (opts?: { forceFull?: boolean }) => Promise<void>
  retryFailed:    () => Promise<void>
  listPendingTransactions: () => Promise<QueuedTransaction[]>
  retryTransaction:   (clientTxnId: string) => Promise<void>
  discardTransaction: (clientTxnId: string) => Promise<void>
}

const OfflineContext = createContext<OfflineContextValue | null>(null)

const CATALOG_REFRESH_INTERVAL_MS = 10 * 60_000
const HEARTBEAT_MS = 60_000
const EMPTY_STATS: QueueStats = { pending: 0, syncing: 0, failed: 0, attention: 0, synced: 0, nextRetryAt: null, lastSyncedAt: null }
/** Never let a very short timer spin: at most one scheduled retry per second. */
const MIN_TIMER_MS = 1000

export function OfflineProvider({ children }: { children: ReactNode }) {
  const company = useAuthStore(s => s.company)
  const user    = useAuthStore(s => s.user)
  const token   = useAuthStore(s => s.token)
  const { isOnline: connected, checking: checkingOnline, checkNow } = useOnlineStatus()
  const offlineSession = useAuthStore(s => s.offlineSession)
  // An offline-unlocked session has NO server token (offline/offlineSession.ts): it can queue, never call the server. To every
  // screen it is therefore "offline" even when the network is up — a screen that tried the server would only hit a 401.
  const isOnline = connected && !offlineSession
  // An offline-unlocked session (offline/offlineSession.ts) has no server token: it can queue, never upload.
  const canUpload = connected && !offlineSession && !!token

  const [syncPhase, setSyncPhase] = useState<SyncPhase>('idle')
  const [stats, setStats] = useState<QueueStats>(EMPTY_STATS)
  const [catalog, setCatalog] = useState<CatalogInfo | null>(null)
  const [catalogProgress, setCatalogProgress] = useState<CatalogSyncProgress | null>(null)
  const [needsLogin, setNeedsLogin] = useState(false)
  const [storageProblem, setStorageProblem] = useState<string | null>(null)
  const [justSyncedCount, setJustSyncedCount] = useState(0)

  const wasOnlineRef = useRef(isOnline)
  const justTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const companyRef = useRef<string | undefined>(company?.id)
  companyRef.current = company?.id

  const refreshStats = useCallback(async () => {
    const id = companyRef.current
    if (!id) { setStats(EMPTY_STATS); setCatalog(null); return }
    try {
      setStats(await queueStats(id))
      setCatalog(await getCatalogStatus(id))
    } catch (e) { setStorageProblem(e instanceof Error ? e.message : 'Offline storage unavailable') }
  }, [])

  useEffect(() => subscribeCatalogProgress(setCatalogProgress), [])

  /** Drain the queue once (guarded: concurrent calls share the run in progress). */
  const drainQueue = useCallback(async (): Promise<SyncRunResult | null> => {
    const id = companyRef.current
    if (!id || !canUpload) return null
    setSyncPhase(p => p === 'idle' ? 'syncing-queue' : p)
    try {
      const r = await runSync(id)
      if (r.synced > 0) {
        setJustSyncedCount(r.synced)
        if (justTimer.current) clearTimeout(justTimer.current)
        justTimer.current = setTimeout(() => setJustSyncedCount(0), 4000)
      }
      setNeedsLogin(r.needsLogin)
      if (r.stoppedOffline) void checkNow()           // the upload could not reach the server: re-verify connectivity now
      return r
    } catch (e) {
      console.error('[offline] sync run failed', e)
      return null
    } finally {
      await refreshStats()
      setSyncPhase(p => p === 'syncing-queue' ? 'idle' : p)
    }
  }, [canUpload, checkNow, refreshStats])

  const doCatalog = useCallback(async (forceFull = false) => {
    const id = companyRef.current
    if (!id || !canUpload) return
    setSyncPhase('syncing-catalog')
    try {
      await syncCatalog(id, { forceFull })
      setStorageProblem(null)
    } catch (e) {
      // The previous good cache stays in place; offline billing keeps working against it.
      if (e instanceof CatalogSyncRateLimited) console.warn('[offline]', e.message)
      else if (e instanceof CatalogStorageError) setStorageProblem(e.message)
      else console.error('[offline] catalog sync failed', e)
    } finally {
      await refreshStats()
      setSyncPhase('idle')
    }
  }, [canUpload, refreshStats])

  const runFullSync = useCallback(async () => {
    if (!companyRef.current || !canUpload) return
    // transactions first (they matter most), then pick up stock/price changes made anywhere while this device was away
    const r = await drainQueue()
    if (r?.needsLogin) return
    await doCatalog(false)
  }, [canUpload, drainQueue, doCatalog])

  // ── company available / session starts: recover interrupted uploads, then sync if possible ──────────────────────────
  useEffect(() => {
    const id = company?.id
    if (!id) { setStats(EMPTY_STATS); setCatalog(null); return }
    let cancelled = false
    void (async () => {
      try { await recoverInterrupted(id) } catch (e) { setStorageProblem(e instanceof Error ? e.message : 'Offline storage unavailable') }
      if (cancelled) return
      await refreshStats()
      // best-effort durable storage so the browser does not evict the catalogue / queue under pressure
      try { await navigator.storage?.persist?.() } catch { /* not supported */ }
      const est = await getStorageEstimate()
      if (est && est.pct >= 90) setStorageProblem(`Device storage is ${est.pct}% full — offline data may fail to save. Free some space.`)
      if (canUpload) void runFullSync()
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company?.id, !!token])

  // ── reconnect ───────────────────────────────────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (isOnline && !wasOnlineRef.current) void runFullSync()
    wasOnlineRef.current = isOnline
  }, [isOnline, runFullSync])

  // ── scheduled retry: wake up exactly when the earliest failed item becomes due ─────────────────────────────────────
  useEffect(() => {
    if (!canUpload || stats.nextRetryAt === null) return
    const wait = Math.max(MIN_TIMER_MS, stats.nextRetryAt - Date.now())
    const t = setTimeout(() => { void drainQueue() }, wait)
    return () => clearTimeout(t)
  }, [canUpload, stats.nextRetryAt, drainQueue])

  // ── foreground heartbeat while anything waits (works with or without Background Sync) ─────────────────────────────
  useEffect(() => {
    if (!canUpload) return
    const waiting = stats.pending + stats.failed > 0
    if (!waiting) return
    const t = setInterval(() => { if (!isSyncRunning(companyRef.current || '')) void drainQueue() }, HEARTBEAT_MS)
    return () => clearInterval(t)
  }, [canUpload, stats.pending, stats.failed, drainQueue])

  // ── back on screen ──────────────────────────────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible' && canUpload) void drainQueue() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => { document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onVisible) }
  }, [canUpload, drainQueue])

  // ── periodic light catalog refresh while online (incremental, cheap) ────────────────────────────────────────────────
  useEffect(() => {
    if (!canUpload || !company?.id) return
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void doCatalog(false)
    }, CATALOG_REFRESH_INTERVAL_MS)
    return () => clearInterval(id)
  }, [canUpload, company?.id, doCatalog])

  const enqueue = useCallback(async (type: QueuedTxnType, payload: Record<string, unknown>, summary?: QueuedTransaction['summary']) => {
    if (!company?.id || !user?.id) throw new Error('No authenticated company/user for offline queue')
    let txn: QueuedTransaction
    try { txn = await enqueueTransaction(company.id, user.id, type, payload, summary) }
    catch (e: any) {
      // surfaced to the caller (the form shows "Could not save") — a queued sale is NEVER silently lost
      const msg = e?.name === 'QuotaExceededError' ? 'This device is out of storage space — the transaction could not be saved. Free some space and try again.' : (e?.message || 'Could not save offline')
      setStorageProblem(msg); throw new Error(msg)
    }
    await refreshStats()
    return txn
  }, [company?.id, user?.id, refreshStats])

  const enqueueOfflineSale     = useCallback((p: Record<string, unknown>, s?: QueuedTransaction['summary']) => enqueue('sale', p, s), [enqueue])
  const enqueueOfflinePurchase = useCallback((p: Record<string, unknown>, s?: QueuedTransaction['summary']) => enqueue('purchase', p, s), [enqueue])

  const listPendingTransactions = useCallback(async () => (companyRef.current ? listQueue(companyRef.current) : []), [])

  const retryTransaction = useCallback(async (clientTxnId: string) => {
    if (!companyRef.current) return
    await retryQueueItem(companyRef.current, clientTxnId)
    await refreshStats()
    await drainQueue()
  }, [refreshStats, drainQueue])

  const retryFailed = useCallback(async () => {
    if (!companyRef.current) return
    await retryAllFailed(companyRef.current)
    await refreshStats()
    await drainQueue()
  }, [refreshStats, drainQueue])

  const discardTransaction = useCallback(async (clientTxnId: string) => {
    if (!companyRef.current) return
    await discardQueueItem(companyRef.current, clientTxnId)
    await refreshStats()
  }, [refreshStats])

  const refreshCatalog = useCallback(async (opts?: { forceFull?: boolean }) => { await doCatalog(!!opts?.forceFull) }, [doCatalog])

  const value = useMemo<OfflineContextValue>(() => ({
    isOnline, connected, offlineSession, checkingOnline, syncPhase,
    pendingCount: stats.pending + stats.syncing + stats.failed + stats.attention,
    stats, catalog, catalogProgress, needsLogin: needsLogin || (offlineSession && connected && stats.pending + stats.failed + stats.attention > 0), storageProblem, justSyncedCount,
    enqueueOfflineSale, enqueueOfflinePurchase, syncNow: runFullSync, refreshCatalog, retryFailed,
    listPendingTransactions, retryTransaction, discardTransaction,
  }), [isOnline, connected, offlineSession, checkingOnline, syncPhase, stats, catalog, catalogProgress, needsLogin, storageProblem, justSyncedCount,
    enqueueOfflineSale, enqueueOfflinePurchase, runFullSync, refreshCatalog, retryFailed, listPendingTransactions, retryTransaction, discardTransaction])

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>
}

export function useOffline(): OfflineContextValue {
  const ctx = useContext(OfflineContext)
  if (!ctx) throw new Error('useOffline() must be used within <OfflineProvider>')
  return ctx
}

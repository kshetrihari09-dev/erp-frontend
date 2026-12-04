/**
 * PendingTransactionsPanel.tsx — the Offline Status Dashboard
 *
 * The actual "where do I see pending sales bills" screen — until now the
 * only thing surfacing the offline queue was OfflineStatusIndicator's
 * corner pill, which shows a count and nothing else (not even clickable).
 * This panel opens from that pill and lists every queued transaction:
 * still-offline / waiting-to-retry / needs-attention (permanently failed,
 * e.g. a locked accounting period — see syncEngine.ts's `retryable: false`
 * handling), with the server's own message for why, and two actions:
 *
 *   - Retry now  — re-queues it as immediately due and kicks off a sync
 *     pass right away (OfflineProvider.retryTransaction), instead of
 *     waiting out backoff or, for a permanently-failed item, waiting
 *     forever.
 *   - Discard    — removes it from the queue for good (syncQueue.ts's
 *     discardQueueItem). Only offered on failed items — a deliberate
 *     "give up on this one, I'll re-enter it by hand" action, never
 *     automatic (requirement #5: failed transactions are never silently
 *     removed).
 *
 * Read-only otherwise: this never talks to the server directly, only to
 * the local IndexedDB queue via OfflineProvider — the actual upload still
 * goes through syncEngine.ts's existing runSync, unchanged.
 */
import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Clock, RefreshCw, AlertTriangle, Trash2, WifiOff, Loader2, CheckCircle2, Database, RotateCcw } from 'lucide-react'
import { useOffline } from '@/offline/OfflineProvider'
import type { QueuedTransaction } from '@/offline/db'
import { TYPE_LABEL, amountOf, describe, formatAgo, serverNumber, sortForDashboard } from '@/offline/statusModel'

interface Props { onClose: () => void }

function Badge({ item }: { item: QueuedTransaction }) {
  const d = describe(item)
  const Icon = d.tone === 'ok' ? CheckCircle2 : d.tone === 'danger' ? AlertTriangle : d.tone === 'info' ? Loader2 : d.tone === 'warn' ? Clock : WifiOff
  const cls = d.tone === 'ok' ? 'synced' : d.tone === 'danger' ? 'danger' : d.tone === 'info' ? 'syncing' : d.tone === 'warn' ? 'warn' : 'pending'
  return <span className={`ptp-badge ptp-badge--${cls}`}><Icon size={12} className={d.tone === 'info' ? 'ptp-spin' : ''} /> {d.label}</span>
}

const stat: React.CSSProperties = { flex: '1 1 90px', padding: '6px 10px', borderRadius: 8, background: 'var(--surface-2)', fontSize: 12 }

export default function PendingTransactionsPanel({ onClose }: Props) {
  const {
    listPendingTransactions, retryTransaction, discardTransaction, syncNow, retryFailed, refreshCatalog,
    isOnline, stats, catalog, catalogProgress, syncPhase, needsLogin, storageProblem,
  } = useOffline()
  const [items, setItems]     = useState<QueuedTransaction[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId]   = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setItems(sortForDashboard(await listPendingTransactions()))
    setLoading(false)
  }, [listPendingTransactions])

  useEffect(() => { void refresh() }, [refresh, stats])
  useEffect(() => { const id = setInterval(refresh, 5000); return () => clearInterval(id) }, [refresh])

  async function act(id: string, fn: () => Promise<void>) { setBusyId(id); try { await fn(); await refresh() } finally { setBusyId(null) } }
  const busy = syncPhase !== 'idle'
  const outstanding = stats.pending + stats.syncing + stats.failed + stats.attention
  const attention = stats.attention + (needsLogin ? 1 : 0)

  return createPortal(
    <div className="ptp-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="ptp-panel" role="dialog" aria-modal="true" aria-label="Offline status">
        <div className="ptp-header">
          <div>
            <h2 className="ptp-title">Offline &amp; Sync Status</h2>
            <p className="ptp-subtitle">{outstanding === 0 ? 'Everything is synced.' : `${outstanding} transaction${outstanding === 1 ? '' : 's'} not yet on the server`}</p>
          </div>
          <button type="button" className="ptp-close" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>

        <div className="ptp-toolbar" style={{ flexWrap: 'wrap', gap: 6 }}>
          <span className="ptp-conn" data-testid="offline-conn">{isOnline ? '🟢 Online' : '🟠 Offline'}</span>
          <button type="button" className="ptp-btn-sync" data-testid="sync-now" onClick={() => void syncNow()} disabled={!isOnline || busy}>
            <RefreshCw size={13} className={busy ? 'ptp-spin' : ''} /> Sync now
          </button>
          <button type="button" className="ptp-btn-sync" data-testid="retry-failed" onClick={() => void retryFailed()} disabled={!isOnline || busy || stats.failed + stats.attention === 0}>
            <RotateCcw size={13} /> Retry failed
          </button>
          <button type="button" className="ptp-btn-sync" data-testid="refresh-catalog" onClick={() => void refreshCatalog({ forceFull: true })} disabled={!isOnline || busy} title="Re-download products, batches, customers and suppliers">
            <Database size={13} /> Refresh offline data
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '0 14px 8px' }} data-testid="offline-stats">
          <div style={stat}><b>{stats.pending}</b> pending</div>
          <div style={stat}><b>{stats.synced}</b> synced</div>
          <div style={stat}><b>{stats.failed}</b> retrying</div>
          <div style={{ ...stat, background: attention ? 'rgba(220,38,38,.12)' : stat.background }}><b>{stats.attention}</b> need attention</div>
        </div>
        <div style={{ padding: '0 14px 8px', fontSize: 12, color: 'var(--text-3)' }}>
          <div>Offline data last updated: <b data-testid="last-catalog">{formatAgo(catalog?.lastCatalogSync)}</b>
            {catalog ? ` · ${catalog.counts.products} products · ${catalog.counts.batches} batches · ${catalog.counts.customers} customers · ${catalog.counts.suppliers} suppliers` : ''}</div>
          <div>Transactions last synced: <b data-testid="last-txn">{formatAgo(stats.lastSyncedAt)}</b></div>
          {catalogProgress && catalogProgress.phase !== 'done' && (
            <div data-testid="catalog-progress" style={{ marginTop: 4 }}>
              Updating offline data — {catalogProgress.phase} ({catalogProgress.step}/{catalogProgress.totalSteps}{catalogProgress.recordsLoaded ? `, ${catalogProgress.recordsLoaded} records` : ''})
              <div style={{ height: 4, background: 'var(--border)', borderRadius: 2, marginTop: 3 }}>
                <div style={{ height: 4, borderRadius: 2, background: '#2563eb', width: `${Math.round((catalogProgress.step / catalogProgress.totalSteps) * 100)}%` }} />
              </div>
            </div>
          )}
          {catalog?.lastCatalogError && <div role="alert" style={{ color: '#b91c1c', marginTop: 4 }}>Last offline-data refresh failed: {catalog.lastCatalogError.message}</div>}
          {storageProblem && <div role="alert" data-testid="storage-problem" style={{ color: '#b91c1c', marginTop: 4 }}>{storageProblem}</div>}
          {needsLogin && <div role="alert" style={{ color: '#b45309', marginTop: 4 }}>Your session has ended. Sign in again to upload the waiting transactions.</div>}
        </div>

        <div className="ptp-body">
          {loading ? (
            <div className="ptp-empty"><Loader2 size={18} className="ptp-spin" /> Loading…</div>
          ) : items.length === 0 ? (
            <div className="ptp-empty">No offline transactions.</div>
          ) : items.map(item => {
            const d = describe(item), real = serverNumber(item)
            return (
              <div key={item.client_txn_id} className="ptp-row" data-testid="txn-row">
                <div className="ptp-row-main">
                  <div className="ptp-row-top">
                    <span className="ptp-ref">{real ?? item.temp_ref}</span>
                    <Badge item={item} />
                  </div>
                  <div className="ptp-row-meta">
                    {TYPE_LABEL[item.type] ?? item.type} · {new Date(item.created_at).toLocaleString()} · Rs. {amountOf(item).toFixed(2)}
                    {item.summary?.party_name ? ` · ${item.summary.party_name}` : ''}
                    {real ? ` · temp ref ${item.temp_ref}` : ''}
                  </div>
                  {d.reason && <div className="ptp-row-error">{d.reason}</div>}
                  {item.status === 'failed' && item.next_retry_at && (
                    <div className="ptp-row-retry-hint">Retrying automatically around {new Date(item.next_retry_at).toLocaleTimeString()} (attempt {item.attempts ?? item.retry_count})</div>
                  )}
                </div>
                {item.status !== 'synced' && item.status !== 'syncing' && (
                  <div className="ptp-row-actions">
                    <button type="button" className="ptp-btn-retry" onClick={() => void act(item.client_txn_id, () => retryTransaction(item.client_txn_id))}
                      disabled={!isOnline || busyId === item.client_txn_id} title={isOnline ? 'Retry now' : 'Reconnect to retry'}>
                      <RefreshCw size={12} /> Retry
                    </button>
                    {(item.status === 'failed' || item.status === 'attention') && (
                      <button type="button" className="ptp-btn-discard" disabled={busyId === item.client_txn_id} title="Discard — will not be uploaded"
                        onClick={() => { if (window.confirm('Discard this transaction? It will NOT be uploaded — this cannot be undone.')) void act(item.client_txn_id, () => discardTransaction(item.client_txn_id)) }}>
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>,
    document.body,
  )
}

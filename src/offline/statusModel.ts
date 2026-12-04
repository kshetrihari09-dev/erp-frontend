/** offline/statusModel.ts — pure view-model helpers for the offline status dashboard (testable without React). */
import type { QueuedTransaction, SyncErrorKind } from './db'

export type Tone = 'ok' | 'info' | 'warn' | 'danger' | 'muted'

export const TYPE_LABEL: Record<string, string> = { sale: 'Sales invoice', purchase: 'Purchase invoice' }

export const ERROR_KIND_LABEL: Record<SyncErrorKind, string> = {
  network: 'No connection', server: 'Server busy / error', stock_conflict: 'Stock conflict', fiscal_locked: 'Fiscal year / period locked',
  permission: 'Permission denied', validation: 'Rejected by server', session: 'Sign-in required', unknown: 'Needs attention',
}

/** The amount shown for a queued transaction: the figure captured at queue time, else summed from the saved lines. */
export function amountOf(t: QueuedTransaction): number {
  if (t.summary?.amount) return Number(t.summary.amount)
  const items = (t.payload?.items as any[]) || []
  return items.reduce((s, it) => s + (Number(it.amount) || 0) + (Number(it.cc_amount) || 0), 0)
}

/** The REAL number once the server accepted it (invoice / bill number) — absent while the transaction is only provisional. */
export function serverNumber(t: QueuedTransaction): string | null {
  const r = t.server_response as any
  return t.status === 'synced' ? (r?.invoice_no ?? r?.purchase_no ?? r?.voucher_no ?? r?.bill_no ?? null) : null
}

export function describe(t: QueuedTransaction): { label: string; tone: Tone; needsAction: boolean; reason: string | null } {
  switch (t.status) {
    case 'synced':    return { label: 'Synced', tone: 'ok', needsAction: false, reason: null }
    case 'syncing':   return { label: 'Syncing…', tone: 'info', needsAction: false, reason: null }
    case 'attention': return { label: 'Needs attention', tone: 'danger', needsAction: true, reason: t.last_error || (t.error_kind ? ERROR_KIND_LABEL[t.error_kind] : null) }
    case 'failed':    return { label: 'Waiting to retry', tone: 'warn', needsAction: false, reason: t.last_error || null }
    default:          return { label: t.error_kind === 'session' ? 'Sign in to sync' : 'Pending synchronization', tone: t.error_kind === 'session' ? 'warn' : 'muted', needsAction: t.error_kind === 'session', reason: t.last_error || null }
  }
}

export function formatAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'Never'
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
  if (s < 60) return 'Just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(iso).toLocaleString()
}

/** Most-urgent first: needs-attention, then waiting/pending (oldest first = upload order), then synced (newest first). */
export function sortForDashboard(items: QueuedTransaction[]): QueuedTransaction[] {
  const rank = (t: QueuedTransaction) => (t.status === 'attention' ? 0 : t.status === 'failed' ? 1 : t.status === 'syncing' ? 2 : t.status === 'pending' ? 3 : 4)
  return [...items].sort((a, b) => rank(a) - rank(b) ||
    (a.status === 'synced' ? b.created_at.localeCompare(a.created_at) : a.created_at.localeCompare(b.created_at)))
}

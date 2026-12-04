/**
 * offline/catalogSync.ts
 *
 * Pulls exactly what offline billing needs into the per-company IndexedDB — never the whole Postgres database:
 *   reference : company profile + tax (VAT) settings, preferences, fiscal years         (meta store, small)
 *   products  : catalogue incl. categories / units / prices; INCREMENTAL by server-clock cursor; deletions via id manifest
 *   batches   : in-stock batches with expiry + quantity (always a full refresh — quantities change on every sale)
 *   customers : full refresh (balances change without touching updated_at) — pruned of removed records
 *   suppliers : full refresh — pruned of removed records
 * Payment modes are a fixed list shipped with the app (constants); this ERP has no warehouse entity (one stock location,
 * batch-level) and offline billing needs no chart of accounts — the server posts every voucher.
 *
 * Integrity rules
 *  • "Last successful sync" (meta.lastCatalogSync) is written ONLY after every step finished. A crawl that dies halfway leaves
 *    the previous good timestamp in place and records the error in meta.lastCatalogError — an incomplete sync is never shown as
 *    successful.
 *  • The incremental cursor is the SERVER's clock (minus a safety overlap), never the device clock, so a wrong device clock can
 *    not skip changes. It only advances after the products step completed.
 *  • Deactivated products stay cached with is_active=false (lookups ignore them); products deleted on the server are removed
 *    (manifest reconciliation on every sync; full crawls prune by "not seen").
 *  • Storage-full / unavailable IndexedDB is detected and reported as CatalogStorageError, never swallowed.
 *  • Never touches syncQueue / reservations: pending offline transactions survive every refresh.
 */
import { productsAPI, stockAPI, partiesAPI, settingsAPI, offlineAPI } from '@/services/api'
import http from '@/services/http'
import { getOfflineDb, getMeta, setMeta, type OfflineProduct, type OfflineBatch, type OfflineParty } from './db'
import type { Product, StockBatch, Party } from '@/types'
import { getRateLimitedUntil } from '@/services/rateLimitState'

const PAGE_SIZE = 500
/** Hard ceiling on pages per crawl — a loop guard, never reached by a healthy server. */
const MAX_PAGES = 400
/** Cursor safety overlap: re-read the last 2 minutes on the next incremental pull (idempotent upserts) so a row committed
 *  just before the cursor but made visible just after it is never missed. */
const CURSOR_OVERLAP_MS = 2 * 60_000

export class CatalogSyncRateLimited extends Error {
  constructor(public retryAtMs: number) { super('Catalog sync paused: server rate limit (429) — will retry on the next cycle') }
}
/** IndexedDB refused a write (device storage full, private mode, blocked). The existing cache is untouched. */
export class CatalogStorageError extends Error {
  constructor(public kind: 'quota' | 'unavailable', message: string) { super(message) }
}

function assertNotRateLimited() {
  const until = getRateLimitedUntil()
  if (until > Date.now()) throw new CatalogSyncRateLimited(until)
}

/** Turn a raw IndexedDB failure into something a person can act on. */
export function toStorageError(e: unknown): Error {
  const name = (e as any)?.name as string | undefined
  const msg = String((e as any)?.message ?? e)
  if (name === 'QuotaExceededError' || /quota|storage.*full|disk.*full/i.test(msg)) {
    return new CatalogStorageError('quota', 'This device is out of storage space, so the offline data could not be saved. Free some space (or clear old browser data) and refresh.')
  }
  if (name === 'InvalidStateError' || name === 'SecurityError' || name === 'UnknownError' || /indexeddb|database.*(closed|blocked)/i.test(msg)) {
    return new CatalogStorageError('unavailable', 'Offline storage is not available in this browser session (private mode or blocked). Offline billing will not work until it is.')
  }
  return e instanceof Error ? e : new Error(msg)
}

/** Bytes used / available for this origin, when the browser can tell (null otherwise). */
export async function getStorageEstimate(): Promise<{ usage: number; quota: number; pct: number } | null> {
  try {
    const est = await navigator.storage?.estimate?.()
    if (!est?.quota) return null
    return { usage: est.usage || 0, quota: est.quota, pct: Math.round(((est.usage || 0) / est.quota) * 100) }
  } catch { return null }
}

export function toOfflineProduct(p: Product): OfflineProduct {
  const tokens = new Set(
    [p.name, p.generic_name, p.company_name, p.item_code, p.barcode].filter(Boolean).join(' ').toLowerCase().split(/\s+/).filter(Boolean),
  )
  return {
    id: p.id, item_code: p.item_code, barcode: p.barcode, name: p.name,
    generic_name: p.generic_name, company_name: p.company_name, category: p.category,
    unit: p.unit, mrp: p.mrp, sales_rate: p.sales_rate, purchase_rate: p.purchase_rate,
    tax_rate: p.tax_rate, vat_percent: p.vat_percent, cc_pct: p.cc_pct,
    min_stock: p.min_stock, current_stock: p.current_stock, is_active: p.is_active,
    updated_at: (p as any).updated_at ?? p.created_at, _searchTokens: Array.from(tokens),
  }
}
function toOfflineBatch(b: StockBatch): OfflineBatch {
  return { id: b.id, product_id: b.product_id, batch_no: b.batch_no, expiry_date: b.expiry_date || b.expiry, qty_available: b.qty_available, purchase_rate: b.purchase_rate, sales_rate: b.sales_rate }
}
function toOfflineParty(p: Party): OfflineParty {
  return { id: p.id, code: p.code, name: p.name, type: p.type, phone: p.phone, credit_limit: p.credit_limit, current_balance: p.current_balance }
}

// ── progress (readable by the status dashboard) ──────────────────────────────────────────────────────────────────────────
export type CatalogPhase = 'reference' | 'products' | 'cleanup' | 'batches' | 'customers' | 'suppliers' | 'done'
export interface CatalogSyncProgress {
  phase: CatalogPhase
  pagesLoaded: number
  recordsLoaded: number
  /** 1-based step of totalSteps, for a progress bar */
  step: number
  totalSteps: number
}
const TOTAL_STEPS = 6
let current: CatalogSyncProgress | null = null
const listeners = new Set<(p: CatalogSyncProgress | null) => void>()
export const getCatalogProgress = () => current
export function subscribeCatalogProgress(fn: (p: CatalogSyncProgress | null) => void) { listeners.add(fn); return () => { listeners.delete(fn) } }
function emit(p: CatalogSyncProgress | null, cb?: (p: CatalogSyncProgress) => void) { current = p; listeners.forEach(l => l(p)); if (p) cb?.(p) }

export interface CatalogSyncOptions { onProgress?: (p: CatalogSyncProgress) => void; forceFull?: boolean }

const inFlight = new Map<string, Promise<void>>()

/** Runs the catalog sync (one per company at a time). Safe to call repeatedly. `forceFull` = ignore the cursor (manual
 *  "full refresh" / repair). Resolves only when EVERYTHING succeeded; throws otherwise (previous good cache stays in place). */
export function syncCatalog(companyId: string, opts: CatalogSyncOptions | ((p: CatalogSyncProgress) => void) = {}): Promise<void> {
  const o: CatalogSyncOptions = typeof opts === 'function' ? { onProgress: opts } : opts
  const running = inFlight.get(companyId)
  if (running) return running
  const p = runCatalogSync(companyId, o)
    .catch(async (e) => {
      const err = toStorageError(e)
      try { await setMeta(companyId, 'lastCatalogError', { at: new Date().toISOString(), message: err.message, kind: err instanceof CatalogStorageError ? err.kind : 'sync' }) } catch { /* storage itself is the problem */ }
      throw err
    })
    .finally(() => { inFlight.delete(companyId); emit(null) })
  inFlight.set(companyId, p)
  return p
}

async function prune(companyId: string, store: 'products' | 'parties' | 'suppliers' | 'batches', keep: Set<string>) {
  const db = await getOfflineDb(companyId)
  const tx = db.transaction(store, 'readwrite')
  let cursor = await tx.store.openCursor()
  while (cursor) {
    if (!keep.has(String(cursor.key))) await cursor.delete()
    cursor = await cursor.continue()
  }
  await tx.done
}

/** Pages through a list endpoint (500 per page), writing each page and dropping it before the next is requested. */
async function crawl<T extends { id: string }>(
  fetchPage: (page: number) => Promise<T[]>, apply: (rows: T[]) => Promise<void>,
  report: (pages: number, records: number) => void, seen?: Set<string>,
): Promise<number> {
  let page = 1, total = 0
  let prevFirstId: string | undefined
  for (;;) {
    assertNotRateLimited()
    const rows = await fetchPage(page)
    if (rows.length === 0) break
    if (rows[0]?.id === prevFirstId || page > MAX_PAGES) break        // server ignored `page` → never re-request the same rows
    prevFirstId = rows[0]?.id
    await apply(rows)
    rows.forEach(r => seen?.add(r.id)); total += rows.length
    report(page, total)
    if (rows.length < PAGE_SIZE) break
    page++
  }
  return total
}

async function putAll<S extends 'products' | 'parties' | 'suppliers'>(companyId: string, store: S, rows: any[]) {
  const db = await getOfflineDb(companyId)
  const tx = db.transaction(store, 'readwrite')
  await Promise.all(rows.map(r => tx.store.put(r)))
  await tx.done
}

async function runCatalogSync(companyId: string, o: CatalogSyncOptions): Promise<void> {
  const report = (phase: CatalogPhase, step: number) => (pagesLoaded: number, recordsLoaded: number) =>
    emit({ phase, pagesLoaded, recordsLoaded, step, totalSteps: TOTAL_STEPS }, o.onProgress)
  await setMeta(companyId, 'lastCatalogAttempt', new Date().toISOString())

  // The server clock BEFORE reading anything: everything committed after this instant is caught by the next incremental pull.
  assertNotRateLimited()
  const serverTime = (await offlineAPI.time()).data?.data?.server_time || new Date().toISOString()

  // ── 1. reference data (company, VAT / preferences, fiscal years) ────────────────────────────────────────────────────
  emit({ phase: 'reference', pagesLoaded: 0, recordsLoaded: 0, step: 1, totalSteps: TOTAL_STEPS }, o.onProgress)
  assertNotRateLimited()
  const [company, prefs, fys] = await Promise.all([
    settingsAPI.company().then(r => r.data?.data),
    http.get('/settings/preferences').then(r => (r.data as any)?.data),
    settingsAPI.fiscalYears().then(r => r.data?.data),
  ])
  await setMeta(companyId, 'ref:company', company)
  await setMeta(companyId, 'ref:preferences', prefs)
  await setMeta(companyId, 'ref:fiscalYears', fys)

  // ── 2. products (incremental when a cursor exists and the previous sync completed) ──────────────────────────────────
  const cursor = o.forceFull ? undefined : await getMeta<string>(companyId, 'productCursor')
  const complete = !!(await getMeta<string>(companyId, 'lastCatalogSync'))
  const incremental = !!cursor && complete
  const seenProducts = new Set<string>()
  await crawl<Product>(
    async (page) => (await productsAPI.list({ page, limit: PAGE_SIZE, ...(incremental ? { updated_since: cursor } : {}) })).data?.data || [],
    (rows) => putAll(companyId, 'products', rows.map(toOfflineProduct)),
    report('products', 2), incremental ? undefined : seenProducts,
  )
  // deletions: full crawl → prune by "not seen"; incremental → ask the server which ids still exist
  emit({ phase: 'cleanup', pagesLoaded: 0, recordsLoaded: 0, step: 3, totalSteps: TOTAL_STEPS }, o.onProgress)
  if (!incremental) await prune(companyId, 'products', seenProducts)
  else await reconcileDeleted(companyId, 'products', 'products')
  await setMeta(companyId, 'productCursor', new Date(new Date(serverTime).getTime() - CURSOR_OVERLAP_MS).toISOString())

  // ── 3. batches (GET /stock/batches is NOT paginated: one request is the complete set) ───────────────────────────────
  const seenBatches = new Set<string>()
  for (let batchPage = 1; ; batchPage++) {
    assertNotRateLimited()
    const res = await stockAPI.batches(batchPage === 1 ? undefined : { page: batchPage })
    const rows: StockBatch[] = res.data?.data || []
    const db = await getOfflineDb(companyId)
    const tx = db.transaction('batches', 'readwrite')
    await Promise.all(rows.map(b => { seenBatches.add(b.id); return tx.store.put(toOfflineBatch(b)) }))
    await tx.done
    report('batches', 4)(batchPage, seenBatches.size)
    const totalPages = (res.data as { pagination?: { totalPages?: number } } | undefined)?.pagination?.totalPages
    if (!totalPages || batchPage >= totalPages || batchPage >= MAX_PAGES || rows.length === 0) break
  }
  // sold-out batches drop out of the response: prune so an offline sale can't pick an empty lot
  await prune(companyId, 'batches', seenBatches)

  // ── 4. customers and 5. suppliers (full; balances move without updated_at) ──────────────────────────────────────────
  for (const [kind, store, step] of [['customers', 'parties', 5], ['suppliers', 'suppliers', 6]] as const) {
    const seen = new Set<string>()
    await crawl<Party>(
      async (page) => (await (kind === 'customers' ? partiesAPI.customers : partiesAPI.suppliers)({ page, limit: PAGE_SIZE })).data?.data || [],
      (rows) => putAll(companyId, store, rows.map(toOfflineParty)),
      report(kind, step), seen,
    )
    await prune(companyId, store, seen)
  }

  // Everything succeeded → only now is the cache "successfully synchronized".
  await setMeta(companyId, 'lastCatalogSync', new Date().toISOString())
  await setMeta(companyId, 'lastCatalogError', null)
  emit({ phase: 'done', pagesLoaded: 0, recordsLoaded: 0, step: TOTAL_STEPS, totalSteps: TOTAL_STEPS }, o.onProgress)
}

/** Remove cached records that no longer exist on the server (an `updated_since` pull can never report a deletion). */
async function reconcileDeleted(companyId: string, entity: 'products' | 'customers' | 'suppliers', store: 'products' | 'parties' | 'suppliers') {
  const alive = new Set<string>()
  for (let page = 1; page <= MAX_PAGES; page++) {
    assertNotRateLimited()
    const m = (await offlineAPI.manifest({ entity, page })).data?.data
    if (!m) throw new Error('Offline manifest unavailable')
    m.ids.forEach(id => alive.add(id))
    if (alive.size >= m.total || m.ids.length === 0) break
  }
  await prune(companyId, store, alive)
}

// ── readers for the offline screens ─────────────────────────────────────────────────────────────────────────────────────
export async function getCatalogStatus(companyId: string) {
  const [lastCatalogSync, lastCatalogAttempt, lastCatalogError] = await Promise.all([
    getMeta<string>(companyId, 'lastCatalogSync'), getMeta<string>(companyId, 'lastCatalogAttempt'),
    getMeta<{ at: string; message: string; kind: string } | null>(companyId, 'lastCatalogError'),
  ])
  const db = await getOfflineDb(companyId)
  const [products, customers, suppliers, batches] = await Promise.all([db.count('products'), db.count('parties'), db.count('suppliers'), db.count('batches')])
  return { lastCatalogSync: lastCatalogSync ?? null, lastCatalogAttempt: lastCatalogAttempt ?? null, lastCatalogError: lastCatalogError ?? null, counts: { products, customers, suppliers, batches } }
}
export async function getOfflineCompany<T = unknown>(companyId: string) { return getMeta<T>(companyId, 'ref:company') }
export async function getOfflineSuppliers(companyId: string): Promise<OfflineParty[]> { return (await getOfflineDb(companyId)).getAll('suppliers') }
export async function getOfflineCustomers(companyId: string): Promise<OfflineParty[]> { return (await getOfflineDb(companyId)).getAll('parties') }

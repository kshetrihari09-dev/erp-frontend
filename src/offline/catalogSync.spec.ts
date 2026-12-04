import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, vi } from 'vitest'

const m = vi.hoisted(() => ({
  products: [] as any[], batches: [] as any[], customers: [] as any[], suppliers: [] as any[],
  productCalls: [] as any[], failAt: '' as string, serverTime: '2026-06-10T10:00:00.000Z',
}))
const page = (rows: any[], p: any) => { const L = p?.limit ?? 500, pg = p?.page ?? 1; return Promise.resolve({ data: { data: rows.slice((pg - 1) * L, pg * L) } }) }
vi.mock('@/services/api', () => ({
  productsAPI: { list: (p: any) => { m.productCalls.push(p); if (m.failAt === 'products') return Promise.reject(new Error('boom')); const rows = p?.updated_since ? m.products.filter(x => x.updated_at > p.updated_since) : m.products; return page(rows, p) } },
  stockAPI: { batches: () => (m.failAt === 'batches' ? Promise.reject(new Error('batches down')) : Promise.resolve({ data: { data: m.batches } })) },
  partiesAPI: { customers: (p: any) => page(m.customers, p), suppliers: (p: any) => page(m.suppliers, p) },
  settingsAPI: { company: () => Promise.resolve({ data: { data: { id: 'c', name: 'Acme', vat_percent: 13 } } }), fiscalYears: () => Promise.resolve({ data: { data: [{ id: 'fy1', name: '2083/84' }] } }) },
  offlineAPI: { time: () => Promise.resolve({ data: { data: { server_time: m.serverTime } } }), manifest: ({ entity }: any) => Promise.resolve({ data: { data: { ids: (entity === 'products' ? m.products : m.customers).map((x: any) => x.id), total: (entity === 'products' ? m.products : m.customers).length } } }) },
}))
vi.mock('@/services/http', () => ({ default: { get: () => Promise.resolve({ data: { data: { general: {} } } }) } }))
vi.mock('@/services/rateLimitState', () => ({ getRateLimitedUntil: () => 0 }))

import { syncCatalog, getCatalogStatus, toStorageError, CatalogStorageError, getOfflineSuppliers } from './catalogSync'
import { getOfflineDb, getMeta } from './db'
import { enqueueSale, listQueue, reservedByBatch } from './syncQueue'
import { searchProductsOffline, lookupByCodeOffline, lookupBySkuOffline, getBatchesOffline } from './productLookup'

let n = 0
const co = () => `cat-${++n}-${Math.random().toString(36).slice(2, 8)}`
const P = (id: string, name: string, extra: any = {}) => ({ id, name, item_code: 'SKU-' + id, barcode: 'BC' + id, is_active: true, sales_rate: 10, current_stock: 50, created_at: '2026-01-01', updated_at: '2026-06-01T00:00:00.000Z', ...extra })

beforeEach(() => {
  m.products = [P('1', 'Paracetamol 500'), P('2', 'Amoxicillin 250'), P('3', 'Old Syrup', { is_active: false })]
  m.batches = [{ id: 'b1', product_id: '1', batch_no: 'B1', expiry_date: '2027-01-01', qty_available: 20, sales_rate: 10 }, { id: 'b2', product_id: '1', batch_no: 'B2', expiry_date: '2026-09-01', qty_available: 5 }]
  m.customers = [{ id: 'c1', code: 'C1', name: 'ABC Traders', type: 'customer', phone: '98', current_balance: 100 }]
  m.suppliers = [{ id: 's1', code: 'S1', name: 'Supplier One', type: 'supplier' }]
  m.productCalls = []; m.failAt = ''; m.serverTime = '2026-06-10T10:00:00.000Z'
})

describe('catalog sync', () => {
  it('first sync downloads products, batches, customers, suppliers, company/tax reference data and records the last-success time', async () => {
    const c = co(); const seen: string[] = []
    await syncCatalog(c, p => { if (!seen.includes(p.phase)) seen.push(p.phase) })
    const st = await getCatalogStatus(c)
    expect(st.counts).toEqual({ products: 3, customers: 1, suppliers: 1, batches: 2 })
    expect(st.lastCatalogSync).toBeTruthy(); expect(st.lastCatalogError).toBeNull()
    expect(await getMeta<any>(c, 'ref:company')).toMatchObject({ name: 'Acme', vat_percent: 13 })
    expect(await getMeta<any>(c, 'ref:fiscalYears')).toHaveLength(1)
    expect(seen).toEqual(['reference', 'products', 'cleanup', 'batches', 'customers', 'suppliers', 'done'])    // progress reported per phase
    expect((await getOfflineSuppliers(c)).map(s => s.name)).toEqual(['Supplier One'])
  })

  it('second sync is INCREMENTAL by the SERVER-clock cursor (minus overlap), and picks up only changed products', async () => {
    const c = co()
    await syncCatalog(c)
    expect(await getMeta<string>(c, 'productCursor')).toBe('2026-06-10T09:58:00.000Z')    // server time − 2 min, never the device clock
    m.productCalls = []
    m.products = [...m.products, P('4', 'New Product', { updated_at: '2026-06-10T09:59:00.000Z' })]
    m.products[0] = { ...m.products[0], sales_rate: 99, updated_at: '2026-06-10T09:59:30.000Z' }
    await syncCatalog(c)
    expect(m.productCalls[0].updated_since).toBe('2026-06-10T09:58:00.000Z')
    const db = await getOfflineDb(c)
    expect((await db.get('products', '4'))?.name).toBe('New Product')
    expect((await db.get('products', '1'))?.sales_rate).toBe(99)
  })

  it('removes products deleted on the server (manifest reconciliation) and keeps deactivated ones flagged inactive', async () => {
    const c = co()
    await syncCatalog(c)
    m.products = m.products.filter(p => p.id !== '2')                                     // deleted on the server
    m.products = m.products.map(p => p.id === '1' ? { ...p, is_active: false, updated_at: '2026-06-10T09:59:00.000Z' } : p)   // deactivated
    await syncCatalog(c)
    const db = await getOfflineDb(c)
    expect(await db.get('products', '2')).toBeUndefined()
    expect((await db.get('products', '1'))?.is_active).toBe(false)
    expect((await searchProductsOffline(c, 'Paracetamol')).length).toBe(0)                // lookups ignore inactive products
  })

  it('customers / suppliers / batches removed on the server disappear from the device after a refresh', async () => {
    const c = co(); await syncCatalog(c)
    m.customers = []; m.batches = m.batches.slice(0, 1); m.suppliers = []
    await syncCatalog(c)
    expect(await getCatalogStatus(c)).toMatchObject({ counts: { customers: 0, batches: 1, suppliers: 0 } })
  })

  it('an INCOMPLETE sync is never marked successful: last good timestamp is kept and the error recorded; cache stays usable', async () => {
    const c = co(); await syncCatalog(c)
    const good = (await getCatalogStatus(c)).lastCatalogSync
    await new Promise(r => setTimeout(r, 5))
    m.failAt = 'batches'
    await expect(syncCatalog(c)).rejects.toThrow('batches down')
    const st = await getCatalogStatus(c)
    expect(st.lastCatalogSync).toBe(good); expect(st.lastCatalogError?.message).toMatch(/batches down/)
    expect(st.counts.products).toBe(3)                                                     // previous good cache untouched
  })

  it('a failed FIRST sync leaves lastCatalogSync unset (no false "synced")', async () => {
    const c = co(); m.failAt = 'products'
    await expect(syncCatalog(c)).rejects.toThrow('boom')
    expect((await getCatalogStatus(c)).lastCatalogSync).toBeNull()
  })

  it('forceFull ignores the cursor; concurrent calls share one run', async () => {
    const c = co(); await syncCatalog(c); m.productCalls = []
    await Promise.all([syncCatalog(c, { forceFull: true }), syncCatalog(c, { forceFull: true })])
    expect(m.productCalls.length).toBe(1); expect(m.productCalls[0].updated_since).toBeUndefined()
  })

  it('pages through large catalogues (1,200 products → 3 pages) without losing or duplicating a record', async () => {
    const c = co(); m.products = Array.from({ length: 1200 }, (_, i) => P(String(i + 1000), 'Item ' + i))
    await syncCatalog(c)
    expect((await getCatalogStatus(c)).counts.products).toBe(1200); expect(m.productCalls.length).toBe(3)
  })

  it('preserves pending offline transactions and their provisional stock across every refresh', async () => {
    const c = co(); await syncCatalog(c)
    const t = await enqueueSale(c, 'u', { items: [{ product_id: '1', batch_id: 'b1', qty: 4 }] })
    await syncCatalog(c, { forceFull: true })
    expect((await listQueue(c)).map(x => x.client_txn_id)).toEqual([t.client_txn_id])
    expect((await reservedByBatch(c)).batch.get('b1')).toBe(-4)
  })
})

describe('offline lookups (cached data + provisional stock)', () => {
  it('search by name, SKU and barcode; batches FEFO; stock shown = cached − this device\'s pending sales', async () => {
    const c = co(); await syncCatalog(c)
    expect((await searchProductsOffline(c, 'para')).map(p => p.name)).toEqual(['Paracetamol 500'])
    expect((await lookupByCodeOffline(c, 'BC2'))?.name).toBe('Amoxicillin 250')           // barcode scan
    expect((await lookupBySkuOffline(c, 'SKU-1'))?.name).toBe('Paracetamol 500')         // SKU
    expect((await getBatchesOffline(c, '1')).map(b => b.batch_no)).toEqual(['B2', 'B1'])   // earliest expiry first
    await enqueueSale(c, 'u', { items: [{ product_id: '1', batch_id: 'b2', qty: 5 }, { product_id: '1', batch_id: 'b1', qty: 3 }] })
    const after = await getBatchesOffline(c, '1')
    expect(after.map(b => [b.batch_no, b.qty_available])).toEqual([['B1', 17]])           // B2 fully reserved → not offered again
    expect((await lookupByCodeOffline(c, 'BC1'))?.current_stock).toBe(42)
  })
})

describe('storage failures', () => {
  it('quota / unavailable IndexedDB errors become actionable CatalogStorageErrors', () => {
    const q = toStorageError(Object.assign(new Error('x'), { name: 'QuotaExceededError' }))
    expect(q).toBeInstanceOf(CatalogStorageError); expect((q as CatalogStorageError).kind).toBe('quota'); expect(q.message).toMatch(/storage space/)
    const u = toStorageError(Object.assign(new Error('x'), { name: 'InvalidStateError' }))
    expect((u as CatalogStorageError).kind).toBe('unavailable')
    expect(toStorageError(new Error('plain'))).not.toBeInstanceOf(CatalogStorageError)
  })
})

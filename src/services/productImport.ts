/**
 * productImport.ts — data layer for the Product List "Import" feature.
 *
 * Mirrors productExport.ts's column set so an exported file can be edited
 * and re-imported. Deliberately only ever touches product MASTER fields
 * through the existing single-row POST /products and PUT /products/:id
 * endpoints (there is no bulk-import endpoint, and this app has no
 * dedicated bulk-write API — adding one would be a backend change).
 *
 * Current Stock / Batch / Expiry are live values and are never imported.
 * Only the separate "Opening ..." columns add stock, and only through
 * POST /products/:id/adjust (new batch + movement + Stock Register line).
 */
import * as XLSX from 'xlsx'
import { productsAPI } from './api'
import type { Product } from '@/types'

export interface ImportRow {
  rowNumber:      number   // 1-based, matches the spreadsheet row (header = row 1)
  name:           string
  generic_name:   string
  company_name:   string   // Brand / Manufacturer — same underlying field, see productExport.ts
  category:       string
  item_code:      string   // used only to MATCH an existing product; never sent on create
  barcode:        string
  unit:           string
  purchase_rate:  number
  sales_rate:     number | null
  tax_rate:       number | null
  min_stock:      number
  is_active:      boolean
  opening_stock:  number
  opening_batch:  string
  opening_expiry: string
  opening_date:   string
  opening_rate:   number | null
  errors:         string[]
}

export type ImportAction = 'create' | 'update' | 'error'

export interface ImportPlanRow extends ImportRow {
  action:            ImportAction
  matchedProductId?: string
  /** Rate that will be sent with the opening stock. */
  effectiveRate:     number
  /** Another batch for the new product created by this earlier row. */
  batchOfRow?:       number
  warning?:          string
}

export interface ImportPlan {
  rows:            ImportPlanRow[]
  toCreate:        number
  toUpdate:        number
  toSkip:          number   // rows with validation errors
  unknownHeaders:  string[]
}

export interface ImportResult {
  created: number
  updated: number
  openingAdded:  number
  openingFailed: { rowNumber: number; name: string; message: string }[]
  failed:  { rowNumber: number; name: string; message: string }[]
}

// Recognized headers → canonical field. Includes the export's exact column
// names (case-insensitive) plus a few common aliases.
const HEADER_MAP: Record<string, string> = {
  'product name':   'name',
  'name':           'name',
  'generic name':   'generic_name',
  'brand':          'company_name',
  'manufacturer':   'company_name',
  'category':       'category',
  'product code':   'item_code',
  'code':           'item_code',
  'barcode':        'barcode',
  'unit':           'unit',
  'purchase rate':  'purchase_rate',
  'sales rate':     'sales_rate',
  'sale rate':      'sales_rate',
  'tax/vat':        'tax_rate',
  'tax':            'tax_rate',
  'vat':            'tax_rate',
  'minimum stock':  'min_stock',
  'min stock':      'min_stock',
  'status':         'is_active',
  'opening stock':          'opening_stock',
  'opening qty':            'opening_stock',
  'opening quantity':       'opening_stock',
  'opening batch':          'opening_batch',
  'opening batch no':       'opening_batch',
  'opening batch number':   'opening_batch',
  'opening expiry':         'opening_expiry',
  'opening expiry date':    'opening_expiry',
  'opening purchase rate':  'opening_rate',
  'opening date':           'opening_date',
  'opening stock date':     'opening_date',
  'opening rate':           'opening_rate',
}

// Recognized but deliberately not imported (see file header comment).
const IGNORED_HEADERS = new Set(['current stock', 'batch', 'expiry'])

function toNumberOrNull(v: unknown): number | null {
  if (v === '' || v == null) return null
  const n = Number(String(v).replace(/[,%\s]/g, ''))
  return isNaN(n) ? null : n
}

function toStatusBool(v: unknown): boolean {
  const s = String(v ?? '').trim().toLowerCase()
  return s !== 'inactive' && s !== 'no' && s !== 'false' && s !== '0'
}

// The export writes "—" for blank values; read it back as blank.
const cell = (v: unknown) => { const s = String(v ?? '').trim(); return s === '—' ? '' : s }

/** Returns MM/YY or MM/YYYY, '' when blank, or an error message. */
function parseExpiry(v: unknown): { value: string; error?: string } {
  if (typeof v === 'number') {
    // Excel turns a typed "06/2028" into the 1st of that month; any other day means the intent was lost.
    const d = XLSX.SSF.parse_date_code(v)
    if (d && d.d === 1 && d.y >= 2000) return { value: `${String(d.m).padStart(2, '0')}/${d.y}` }
    return { value: '', error: 'Opening Expiry was converted to a date by Excel; format the cell as Text and enter MM/YY' }
  }
  const s = cell(v)
  if (!s) return { value: '' }
  const m = /^(0?[1-9]|1[0-2])\/(\d{2}|\d{4})$/.exec(s)
  return m ? { value: `${m[1].padStart(2, '0')}/${m[2]}` } : { value: s, error: 'Opening Expiry must be MM/YY or MM/YYYY' }
}

/** Returns YYYY-MM-DD (AD), '' when blank, or an error. Ambiguous forms like 6/1/2026 are refused. */
function parseOpeningDate(v: unknown): { value: string; error?: string } {
  const pad = (n: number) => String(n).padStart(2, '0')
  let s = cell(v)
  if (typeof v === 'number') { // an Excel date cell
    const d = XLSX.SSF.parse_date_code(v)
    if (d) s = `${d.y}-${pad(d.m)}-${pad(d.d)}`
  }
  if (!s) return { value: '' }
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s)
  const iso = m ? `${m[1]}-${pad(+m[2])}-${pad(+m[3])}` : ''
  const t = Date.parse(iso)
  if (!iso || Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== iso) {
    return { value: s, error: 'Opening Date must be YYYY-MM-DD (AD)' }
  }
  const now = new Date()
  if (iso > `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`) {
    return { value: iso, error: 'Opening Date cannot be in the future (use the AD date, not BS)' }
  }
  return { value: iso }
}

/** Blank → null; anything else must be a non-negative number that fits the database. */
function parseAmount(v: unknown, label: string, max: number, errors: string[]): number | null {
  const s = cell(v)
  if (!s) return null
  const n = toNumberOrNull(s)
  if (n == null || !Number.isFinite(n) || n < 0 || n > max) {
    errors.push(`${label} must be a number from 0 to ${max}`)
    return null
  }
  return n
}

/** Reads a .xlsx/.xls/.csv File into an array of raw {header: value} rows. */
async function readRows(file: File): Promise<Record<string, unknown>[]> {
  const isCsv = /\.csv$/i.test(file.name)
  const wb = isCsv
    ? XLSX.read(await file.text(), { type: 'string', raw: true })
    : XLSX.read(await file.arrayBuffer(), { type: 'array' })
  const sheet = wb.Sheets[wb.SheetNames[0]]
  return XLSX.utils.sheet_to_json(sheet, { defval: '' })
}

/** Parses an uploaded file into validated import rows + any unrecognized column names. */
export async function parseImportFile(file: File): Promise<{ rows: ImportRow[]; unknownHeaders: string[] }> {
  const raw = await readRows(file)
  const unknownHeaders = new Set<string>()

  const rows: ImportRow[] = raw.map((r, i) => {
    const mapped: Record<string, unknown> = {}
    for (const key of Object.keys(r)) {
      const norm = key.trim().toLowerCase()
      const field = HEADER_MAP[norm]
      if (field) mapped[field] = r[key]
      else if (!IGNORED_HEADERS.has(norm)) unknownHeaders.add(key)
    }

    const errors: string[] = []
    const name = cell(mapped.name)
    if (!name) errors.push('Product Name is required')

    const sales_rate = toNumberOrNull(mapped.sales_rate)
    if (sales_rate == null) errors.push('Sales Rate is required and must be a number')
    else if (sales_rate < 0) errors.push('Sales Rate must be 0 or greater')

    const purchase_rate = toNumberOrNull(mapped.purchase_rate) ?? 0
    const tax_rate       = toNumberOrNull(mapped.tax_rate)
    if (tax_rate != null && (tax_rate < 0 || tax_rate > 100)) errors.push('Tax/VAT must be between 0 and 100')

    const min_stock = toNumberOrNull(mapped.min_stock) ?? 50

    const opening_stock = parseAmount(mapped.opening_stock, 'Opening Stock', 10_000_000, errors) ?? 0
    const opening_rate  = parseAmount(mapped.opening_rate, 'Opening Purchase Rate', 99_999_999.99, errors)
    const expiry        = parseExpiry(mapped.opening_expiry)
    if (expiry.error) errors.push(expiry.error)
    const openingDate = parseOpeningDate(mapped.opening_date)
    if (openingDate.error) errors.push(openingDate.error)
    const opening_batch = cell(mapped.opening_batch)
    if (opening_batch.length > 100) errors.push('Opening Batch must be 100 characters or fewer')
    if (opening_stock > 0 && purchase_rate < 0) errors.push('Purchase Rate must be 0 or greater')

    return {
      opening_stock, opening_batch, opening_expiry: expiry.value, opening_date: openingDate.value, opening_rate,
      rowNumber:     ((r as any).__rowNum__ ?? i + 1) + 1, // real sheet row, even after blank lines
      name,
      generic_name:  cell(mapped.generic_name),
      company_name:  cell(mapped.company_name),
      category:      cell(mapped.category),
      item_code:     cell(mapped.item_code),
      barcode:       cell(mapped.barcode),
      unit:          cell(mapped.unit) || 'Strip',
      purchase_rate,
      sales_rate,
      tax_rate,
      min_stock,
      is_active:     mapped.is_active === undefined ? true : toStatusBool(mapped.is_active),
      errors,
    }
  })

  return { rows, unknownHeaders: [...unknownHeaders] }
}

/**
 * Decides create vs. update for each row by matching against the current
 * product list: Barcode first (it's the backend's own uniqueness key),
 * then Product Code, else it's a new product.
 */
export function buildImportPlan(rows: ImportRow[], existingProducts: Product[]): ImportPlan {
  const byBarcode  = new Map(existingProducts.filter(p => p.barcode).map(p => [p.barcode!.trim().toLowerCase(), p]))
  const byItemCode = new Map(existingProducts.map(p => [p.item_code.trim().toLowerCase(), p]))

  const byId   = new Map(existingProducts.map(p => [p.id, p]))
  const names  = new Set(existingProducts.map(p => p.name.trim().toLowerCase()))
  const newByBarcode = new Map<string, ImportRow>()
  const seenOpening  = new Map<string, number>()

  let toCreate = 0, toUpdate = 0, toSkip = 0
  const planRows: ImportPlanRow[] = rows.map(row => {
    const match = (row.barcode && byBarcode.get(row.barcode.toLowerCase()))
      || (row.item_code && byItemCode.get(row.item_code.toLowerCase()))
    const effectiveRate = row.opening_rate || row.purchase_rate
      || Number(match ? byId.get(match.id)?.purchase_rate : 0) || 0
    const skip = (errors: string[]): ImportPlanRow => { toSkip++; return { ...row, errors, effectiveRate, action: 'error' } }
    if (row.errors.length) return skip(row.errors)

    // Barcode and Product Code naming two different products: refuse to guess which one is meant.
    const codeMatch = row.item_code ? byItemCode.get(row.item_code.toLowerCase()) : undefined
    if (match && codeMatch && codeMatch.id !== match.id) {
      return skip([`Barcode belongs to "${match.name}" but Product Code belongs to "${codeMatch.name}"`])
    }

    // The same opening line twice in one file would double the stock.
    if (row.opening_stock > 0) {
      const key = JSON.stringify([match ? match.id : row.barcode || row.item_code || row.name,
        row.opening_batch, row.opening_expiry, row.opening_date, row.opening_stock, effectiveRate]).toLowerCase()
      const first = seenOpening.get(key)
      if (first) return skip([`Duplicate of the opening stock on row ${first}`])
      seenOpening.set(key, row.rowNumber)
    }

    if (match) {
      toUpdate++
      const renamed = match.name.trim().toLowerCase() !== row.name.toLowerCase()
      return { ...row, effectiveRate, action: 'update', matchedProductId: match.id,
        warning: renamed ? `This will update "${match.name}" and rename it to "${row.name}". Check it is the same product.` : undefined }
    }

    // Extra batch of a product this file is already creating: same barcode AND name.
    const barcode = row.barcode.toLowerCase()
    const parent  = barcode ? newByBarcode.get(barcode) : undefined
    if (parent && row.opening_stock > 0 && parent.name.toLowerCase() === row.name.toLowerCase()) {
      return { ...row, effectiveRate: row.opening_rate || row.purchase_rate || parent.purchase_rate, action: 'create', batchOfRow: parent.rowNumber }
    }
    if (barcode && !parent) newByBarcode.set(barcode, row)
    toCreate++
    const warning = row.opening_stock > 0 && names.has(row.name.toLowerCase())
      ? 'A product with this name already exists, but Barcode/Product Code did not match. This creates a second product with its own stock.'
      : undefined
    return { ...row, effectiveRate, action: 'create', warning }
  })

  return { rows: planRows, toCreate, toUpdate, toSkip, unknownHeaders: [] }
}

/** Whether this row will call the stock adjustment endpoint. */
export function receivesOpening(r: ImportPlanRow, addToExisting: boolean): boolean {
  return r.action !== 'error' && r.opening_stock > 0 && (r.action === 'create' || addToExisting)
}

/**
 * Executes the plan sequentially against the existing single-row
 * create/update endpoints (no bulk endpoint exists), reporting progress
 * and collecting per-row failures instead of aborting the whole import.
 */
export async function runImport(
  planRows: ImportPlanRow[],
  onProgress?: (done: number, total: number) => void,
  { addToExisting = false }: { addToExisting?: boolean } = {},
): Promise<ImportResult> {
  const actionable = planRows.filter(r => r.action !== 'error')
  const result: ImportResult = { created: 0, updated: 0, openingAdded: 0, openingFailed: [], failed: [] }
  const createdIds = new Map<number, string>()
  const errorText = (e: any, fallback: string): string => e?.response?.data?.message || e?.message || fallback

  for (let i = 0; i < actionable.length; i++) {
    const row = actionable[i]
    const payload: Partial<Product> = {
      name:          row.name,
      generic_name:  row.generic_name || undefined,
      company_name:  row.company_name || undefined,
      category:      row.category || undefined,
      barcode:       row.barcode || undefined,
      unit:          row.unit,
      purchase_rate: row.purchase_rate,
      sales_rate:    row.sales_rate as number,
      min_stock:     row.min_stock,
      is_active:     row.is_active,
      ...(row.tax_rate != null ? { tax_rate: row.tax_rate } : {}),
    }

    let productId: string | undefined
    if (row.batchOfRow) {
      productId = createdIds.get(row.batchOfRow)
    } else {
      try {
        if (row.action === 'update' && row.matchedProductId) {
          await productsAPI.update(row.matchedProductId, payload)
          productId = row.matchedProductId
          result.updated++
        } else {
          const res: any = await productsAPI.create(payload)
          productId = res?.data?.data?.id
          if (productId) createdIds.set(row.rowNumber, productId)
          result.created++
        }
      } catch (e) {
        result.failed.push({ rowNumber: row.rowNumber, name: row.name, message: errorText(e, 'Failed to save this row') })
      }
    }

    if (receivesOpening(row, addToExisting)) {
      const fail = (message: string) => result.openingFailed.push({ rowNumber: row.rowNumber, name: row.name, message })
      if (!productId) {
        fail('Not attempted: the product was not saved')
      } else {
        try {
          await productsAPI.adjust(productId, {
            qty:           row.opening_stock,
            reason:        'Opening stock',
            batch_no:      row.opening_batch  || undefined,
            expiry:        row.opening_expiry || undefined,
            purchase_rate: row.effectiveRate,
            date:          row.opening_date || undefined,
          })
          result.openingAdded++
        } catch (e: any) {
          // No response (timeout/network) means the server may still have saved it.
          fail(errorText(e, 'Stock adjustment failed') + (e?.response ? '' : ' — check this product’s stock before retrying'))
        }
      }
    }

    onProgress?.(i + 1, actionable.length)
  }

  return result
}

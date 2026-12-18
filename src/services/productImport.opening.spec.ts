import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as XLSX from 'xlsx'

const api = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), adjust: vi.fn() }))
vi.mock('./api', () => ({ productsAPI: api, stockAPI: {} }))

import { parseImportFile, buildImportPlan, runImport } from './productImport'
import { buildExportRows } from './productExport'

const HEAD = 'Product Name,Barcode,Sales Rate,Purchase Rate,Opening Stock,Opening Batch,Opening Expiry,Opening Purchase Rate'
const csv = (...lines: string[]) => {
  const text = [HEAD, ...lines].join('\n')
  return { name: 'a.csv', text: async () => text } as unknown as File
}
const existing = [{ id: 'old', name: 'Old', barcode: '0099', item_code: 'P1', purchase_rate: 7, current_stock: 50 }] as any
const plan = async (...lines: string[]) => buildImportPlan((await parseImportFile(csv(...lines))).rows, existing)

beforeEach(() => {
  vi.resetAllMocks()
  api.create.mockResolvedValue({ data: { data: { id: 'new' } } })
  api.update.mockResolvedValue({})
  api.adjust.mockResolvedValue({})
})

describe('opening inventory import', () => {
  it('creates, then adjusts with the product rate as fallback', async () => {
    const r = await runImport((await plan('A,111,10,4,5,B1,06/28,')).rows)
    expect(api.adjust).toHaveBeenCalledWith('new', { qty: 5, reason: 'Opening stock', batch_no: 'B1', expiry: '06/28', purchase_rate: 4 })
    expect(r).toMatchObject({ created: 1, openingAdded: 1 })
  })

  it('skips the adjustment for empty or zero stock', async () => {
    await runImport((await plan('A,111,10,4,,,,', 'B,222,10,4,0,,,')).rows)
    expect(api.create).toHaveBeenCalledTimes(2)
    expect(api.adjust).not.toHaveBeenCalled()
  })

  it('adds to existing products only when opted in', async () => {
    const p = await plan('Old,0099,10,,3,B2,12/2027,')
    await runImport(p.rows)
    expect(api.adjust).not.toHaveBeenCalled()
    await runImport(p.rows, undefined, { addToExisting: true })
    expect(api.adjust).toHaveBeenCalledWith('old', expect.objectContaining({ qty: 3, purchase_rate: 7 }))
  })

  it('creates one product with several batches', async () => {
    const r = await runImport((await plan('A,111,10,4,5,B1,06/28,', 'A,111,10,4,8,B2,07/28,5')).rows)
    expect(api.create).toHaveBeenCalledTimes(1)
    expect(api.adjust.mock.calls.map(c => [c[0], c[1].batch_no])).toEqual([['new', 'B1'], ['new', 'B2']])
    expect(r.openingAdded).toBe(2)
  })

  it('reports row errors for bad expiry, quantity, rate and repeated lines', async () => {
    const p = await plan('A,1,10,4,5,B,13/28,', 'B,2,10,4,-1,,,', 'C,3,10,4,1,,,abc', 'D,4,10,4,1,X,,', 'D,4,10,4,1,X,,')
    expect(p.rows.map(r => r.action)).toEqual(['error', 'error', 'error', 'create', 'error'])
    expect(p.rows[0]).toMatchObject({ rowNumber: 2, errors: [expect.stringContaining('MM/YY')] })
  })

  it('reports partial failures separately', async () => {
    api.create.mockResolvedValueOnce({ data: { data: { id: 'n1' } } }).mockRejectedValueOnce(new Error('dupe'))
    api.adjust.mockRejectedValue({ response: { data: { message: 'Forbidden' } } })
    const r = await runImport((await plan('A,1,10,4,5,,,', 'B,2,10,4,5,,,')).rows)
    expect(r).toMatchObject({ created: 1, openingAdded: 0 })
    expect(r.failed).toHaveLength(1)
    expect(r.openingFailed.map(f => f.message)).toEqual(['Forbidden', 'Not attempted: the product was not saved'])
  })

  it('sends the opening date and rejects bad or future ones', async () => {
    const parse = async (date: string) => {
      const text = `Product Name,Sales Rate,Opening Stock,Opening Date\nA,1,1,${date}`
      return buildImportPlan((await parseImportFile({ name: 'a.csv', text: async () => text } as unknown as File)).rows, [])
    }
    await runImport((await parse('2026-4-1')).rows)
    expect(api.adjust).toHaveBeenCalledWith('new', expect.objectContaining({ date: '2026-04-01' }))
    for (const bad of ['6/1/2026', '2026-02-30', '2083-01-01']) expect((await parse(bad)).toSkip).toBe(1)
  })

  it('never guesses between two products, and warns before renaming', async () => {
    const two = [...existing, { id: 'b', name: 'Other', barcode: '555', item_code: 'P2', purchase_rate: 1 }] as any
    const text = 'Product Name,Barcode,Product Code,Sales Rate\nOld,0099,P2,1\nSomething else,,P2,1'
    const p = buildImportPlan((await parseImportFile({ name: 'a.csv', text: async () => text } as unknown as File)).rows, two)
    expect(p.rows.map(r => r.action)).toEqual(['error', 'update'])
    expect(p.rows[1].warning).toContain('"Other"')
  })

  it('reads xlsx date cells safely', async () => {
    const ws = XLSX.utils.aoa_to_sheet([['Product Name', 'Sales Rate', 'Opening Stock', 'Opening Expiry'], ['A', 1, 1, 46905], ['B', 1, 1, 46920]])
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws)
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
    const { rows } = await parseImportFile({ name: 'a.xlsx', arrayBuffer: async () => buf } as unknown as File)
    expect(rows[0].opening_expiry).toBe('06/2028')
    expect(rows[1].errors).toHaveLength(1)
  })

  it('re-importing an export matches the product and adds no stock', async () => {
    const ws = XLSX.utils.json_to_sheet(buildExportRows(existing.map((p: any) => ({ ...p, sales_rate: 10 })), new Map()))
    const text = XLSX.utils.sheet_to_csv(ws)
    const { rows } = await parseImportFile({ name: 'a.csv', text: async () => text } as unknown as File)
    const p = buildImportPlan(rows, existing)
    await runImport(p.rows, undefined, { addToExisting: true })
    expect(p.toUpdate).toBe(1)
    expect(api.adjust).not.toHaveBeenCalled()
  })
})

/**
 * The ORIGINAL / COPY OF ORIGINAL - n label: drawn once by InvoiceTemplate so every layout and paper size shows it,
 * included in the node print / PDF clone, numbered per physical copy, and absent (markup untouched) when there is no label.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import { createRef } from 'react'
import InvoicePaper from './InvoicePaper'
import InvoiceTemplate, { type PrintData } from './InvoiceTemplate'
import { usePrint } from './usePrint'
import { renderHook } from '@testing-library/react'
import { printLabel } from '@/utils/printLabel'
import { DEFAULT_TPL } from '@/store/templateStore'

const DATA: PrintData = {
  voucherNo: 'INV-0007', saleId: 's7', type: 'SALE', date: '2026-05-05', partyName: 'Delta Medical', netTotal: 1000, subtotal: 1000,
  items: [{ product_name: 'Paracetamol 500', qty: 10, rate: 100, amount: 1000 }],
  company: { id: 'c', name: 'Zerthix Pharma' } as any,
}
const labelNodes = (root: ParentNode) => [...root.querySelectorAll('[data-print-label]')]

describe('printLabel()', () => {
  test('1 → ORIGINAL, then COPY OF ORIGINAL - 1, - 2, - 3 …', () => {
    expect([1, 2, 3, 4, 12].map(printLabel)).toEqual(['ORIGINAL', 'COPY OF ORIGINAL - 1', 'COPY OF ORIGINAL - 2', 'COPY OF ORIGINAL - 3', 'COPY OF ORIGINAL - 11'])
  })
})

describe('label appears in every layout and paper size', () => {
  const layouts = ['default', 'pharma', 'boxed', 'soldto', 'commercial'] as const
  for (const size of ['a4', 'thermal-80', 'thermal-58'] as const) {
    for (const layout of layouts) {
      test(`${size} / ${layout}: label once, invoice details unchanged`, () => {
        const ref = createRef<HTMLDivElement>()
        const { container } = render(<InvoiceTemplate ref={ref} data={{ ...DATA, printLabel: 'COPY OF ORIGINAL - 2' }} size={size} tpl={{ ...DEFAULT_TPL, layout } as any} />)
        expect(labelNodes(container)).toHaveLength(1)
        expect(labelNodes(container)[0].textContent).toBe('COPY OF ORIGINAL - 2')
        expect(container.textContent).toContain('INV-0007')
        expect(container.textContent).toContain('Paracetamol 500')
        // the ref (what print / PDF clone) is the node that contains the label AND the invoice
        expect(ref.current!.contains(labelNodes(container)[0])).toBe(true)
        expect(ref.current!.textContent).toContain('INV-0007')
        // inside the invoice itself: the first line of the layout's own root (not a wrapper around it)
        expect(ref.current!.firstElementChild).toBe(labelNodes(container)[0])
      })
    }
  }
  test('through InvoicePaper (what the preview modal renders)', () => {
    const { container } = render(<InvoicePaper data={{ ...DATA, printLabel: 'ORIGINAL' }} size="a4" tpl={DEFAULT_TPL} />)
    expect(container.textContent).toContain('ORIGINAL')
  })
})

describe('no label → the layout is exactly as before', () => {
  test('no data-print-label node and the same markup as an invoice without the field', () => {
    const a = render(<InvoiceTemplate data={DATA} size="a4" tpl={DEFAULT_TPL} />)
    expect(labelNodes(a.container)).toHaveLength(0)
    const html = a.container.innerHTML.replace(/Printed:[^<]*/g, '')
    a.unmount()
    const b = render(<InvoiceTemplate data={{ ...DATA, saleId: undefined }} size="a4" tpl={DEFAULT_TPL} />)
    expect(b.container.innerHTML.replace(/Printed:[^<]*/g, '')).toBe(html)
  })
  test('non-sale documents never get a label', () => {
    const { container } = render(<InvoiceTemplate data={{ ...DATA, type: 'PURCHASE', saleId: undefined }} size="a4" tpl={DEFAULT_TPL} />)
    expect(labelNodes(container)).toHaveLength(0)
  })
})

describe('usePrint numbers each physical copy', () => {
  beforeEach(() => { (window as any).print = vi.fn(); vi.stubGlobal('requestAnimationFrame', (cb: any) => { cb(0); return 0 }) })
  afterEach(() => { document.getElementById('erp-print-root')?.remove(); vi.unstubAllGlobals() })
  test('copy 1 = first issued number, copy 2 = the next; the on-screen node is left alone', () => {
    const ref = createRef<HTMLDivElement>()
    render(<InvoiceTemplate ref={ref} data={{ ...DATA, printLabel: 'ORIGINAL' }} size="a4" tpl={DEFAULT_TPL} />)
    const { result } = renderHook(() => usePrint())
    result.current.print(ref as any, { size: 'a4', copies: 2, voucherNo: 'INV-0007', copyLabels: ['ORIGINAL', 'COPY OF ORIGINAL - 1'] })
    const root = document.getElementById('erp-print-root')!
    expect(labelNodes(root).map(n => n.textContent)).toEqual(['ORIGINAL', 'COPY OF ORIGINAL - 1'])
    expect(labelNodes(ref.current!.parentElement!).map(n => n.textContent)).toEqual(['ORIGINAL'])
    expect((window as any).print).toHaveBeenCalledTimes(1)
  })
})

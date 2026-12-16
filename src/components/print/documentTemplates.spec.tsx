/**
 * Invoice template integration across Sales, Purchase, Sales Return and Purchase Return.
 *
 * Pins: per-document titles (no cross-talk), every layout × every document on A4, thermal fallback (explicit, never silent),
 * no sales-only fields on purchase / return documents, return settlement / reference / VAT preserved, Settings → Printing
 * propagating to all four documents, the Settings live preview == the print modal for every document × layout, and
 * historical-shaped documents (no `extra`, no `company`, no BS date, old saved template) still printing.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent, within } from '@testing-library/react'

vi.mock('framer-motion', async () => {
  const React = await import('react')
  const strip = (p: any) => { const { initial, animate, exit, transition, whileHover, whileTap, layout, ...rest } = p; return rest }
  const make = (tag: string) => React.forwardRef((p: any, r: any) => React.createElement(tag, { ...strip(p), ref: r }))
  return { motion: new Proxy({}, { get: (_t, tag: string) => make(tag) }), AnimatePresence: ({ children }: any) => children }
})
const printSpy = vi.fn()
vi.mock('./usePrint', async (orig) => {
  const real: any = await orig()
  return { ...real, usePrint: () => ({ print: printSpy, downloadPDF: vi.fn() }) }
})

import InvoiceTemplate, { type PrintData } from './InvoiceTemplate'
import PrintPreviewModal from './PrintPreviewModal'
import TemplateTab from '@/modules/settings/TemplateTab'
import { DEMO_BY_KIND } from '@/modules/settings/demoPrintData'
import { DOC_KINDS, DOC_PROFILES, layoutSupport, resolveDocTitle, resolveLayout, type DocKind } from './documentProfile'
import useTemplateStore, { DEFAULT_TPL, migrateTemplate, type TemplateConfig } from '@/store/templateStore'
import useAuthStore from '@/store/authStore'
import { resolvePrintData } from './InvoicePaper'
import { buildPurchasePrint } from '@/modules/purchases/purchasePrint'

const COMPANY: any = { id: 'c', name: 'Zerthix Pharma Pvt. Ltd.', address: 'Traffic Chowk, Butwal-8', phone: '071-540000', pan_no: '600123456',
  logo_url: 'data:image/png;base64,iVBORw0KGgo=', email: 'info@zerthix.test', registration_no: 'R-77', date_system: 'AD', invoice_prefix: 'INV', currency: 'NPR', vat_percent: 0 }
const LAYOUTS = ['standard', 'pharma', 'boxed', 'soldto', 'commercial'] as const
const ADVANCED = LAYOUTS.filter(l => l !== 'standard')
const TITLES: Record<DocKind, string> = { SALE: 'TAX INVOICE', PURCHASE: 'PURCHASE BILL', SALE_RETURN: 'SALES RETURN NOTE', PURCHASE_RETURN: 'PURCHASE RETURN NOTE' }

const tplWith = (over: Partial<TemplateConfig> = {}): TemplateConfig => ({ ...DEFAULT_TPL, ...over })
const withCo = (d: PrintData): PrintData => resolvePrintData(d, COMPANY)
const html = (d: PrintData, tpl: TemplateConfig, size: 'a4' | 'thermal-80' | 'thermal-58' = 'a4') =>
  render(<InvoiceTemplate data={withCo(d)} size={size} tpl={tpl} />).container
const text = (d: PrintData, tpl: TemplateConfig, size: 'a4' | 'thermal-80' | 'thermal-58' = 'a4') => html(d, tpl, size).textContent || ''

beforeEach(() => {
  printSpy.mockClear()
  useAuthStore.getState().setAuth({ token: 't', user: { id: 'u', name: 'Owner', email: 'o@x.t', role: 'owner', permissions: [] } as any, company: COMPANY })
  useTemplateStore.getState().resetTemplate()
})

describe('document titles', () => {
  test('each document prints its own default title (not the old global INVOICE) on every layout', () => {
    for (const layout of LAYOUTS) for (const k of DOC_KINDS) {
      expect(text(DEMO_BY_KIND[k], tplWith({ layout })), `${layout}/${k}`).toContain(TITLES[k])
    }
    expect(DEFAULT_TPL.docTitles).toEqual({})
  })

  test('a custom title applies to ONE document only', () => {
    const tpl = tplWith({ docTitles: { PURCHASE: 'GOODS RECEIPT' } })
    for (const layout of LAYOUTS) {
      const t = tplWith({ ...tpl, layout })
      expect(text(DEMO_BY_KIND.PURCHASE, t)).toContain('GOODS RECEIPT')
      expect(text(DEMO_BY_KIND.PURCHASE, t)).not.toContain('PURCHASE BILL')
      for (const k of ['SALE', 'SALE_RETURN', 'PURCHASE_RETURN'] as const) {
        expect(text(DEMO_BY_KIND[k], t), `${layout}/${k}`).toContain(TITLES[k])
        expect(text(DEMO_BY_KIND[k], t)).not.toContain('GOODS RECEIPT')
      }
    }
  })

  test('blank / whitespace title falls back to the default; vouchers keep their own titles', () => {
    expect(resolveDocTitle({ docTitles: { SALE: '   ' } }, 'SALE')).toBe('TAX INVOICE')
    expect(resolveDocTitle({ docTitles: { SALE: 'X' } }, 'RECEIPT')).toBe('RECEIPT VOUCHER')
    expect(resolveDocTitle(undefined, 'PURCHASE_RETURN')).toBe('PURCHASE RETURN NOTE')
  })

  test('saved settings from before per-document titles: default "INVOICE" is dropped, a real custom title stays on Sales only', () => {
    expect(migrateTemplate({ docTitle: 'INVOICE', layout: 'pharma' })).toEqual({ layout: 'pharma', docTitles: {} })
    expect(migrateTemplate({ docTitle: '' }).docTitles).toEqual({})
    expect(migrateTemplate({ docTitle: 'CASH MEMO' }).docTitles).toEqual({ SALE: 'CASH MEMO' })
    expect(migrateTemplate({ docTitle: 'CASH MEMO', docTitles: { PURCHASE: 'P' } }).docTitles).toEqual({ PURCHASE: 'P' })
    expect((migrateTemplate({ docTitle: 'CASH MEMO' }) as any).docTitle).toBeUndefined()
  })
})

describe('advanced layouts are available for every supported document (no SALE-only gate)', () => {
  const MARK: Record<string, RegExp> = { pharma: /Inwords Rs\./, boxed: /In Words :/, soldto: /Amount in words/, commercial: /Rupees in words/ }
  test('A4: every advanced layout renders its own layout for all four documents', () => {
    for (const layout of ADVANCED) for (const k of DOC_KINDS) {
      expect(layoutSupport(layout, k, 'a4').ok, `${layout}/${k}`).toBe(true)
      expect(text(DEMO_BY_KIND[k], tplWith({ layout })), `${layout}/${k}`).toMatch(MARK[layout])
    }
  })

  test('thermal: advanced layouts are explicitly unsupported, with a reason, and the Standard layout prints', () => {
    for (const layout of ADVANCED) for (const k of DOC_KINDS) {
      const sup = layoutSupport(layout, k, 'thermal-80')
      expect(sup.ok).toBe(false); expect(sup.reason).toMatch(/A4/)
      expect(resolveLayout(layout, k, 'thermal-80', true)).toMatchObject({ layout: 'standard' })
      expect(resolveLayout(layout, k, 'thermal-80', true).fallbackReason).toBe(sup.reason)
      const t = text(DEMO_BY_KIND[k], tplWith({ layout }), 'thermal-80')
      expect(t).toContain(TITLES[k]); expect(t).not.toMatch(MARK[layout])
    }
  })

  test('unknown / old saved layout value means Standard, never an error', () => {
    expect(resolveLayout('default' as any, 'SALE', 'a4', true)).toEqual({ layout: 'standard' })
    expect(layoutSupport('default' as any, 'PURCHASE', 'thermal-80').ok).toBe(true)
  })

  test('vouchers (no item grid) keep the standard layout', () => {
    expect(resolveLayout('pharma', 'RECEIPT', 'a4', false)).toMatchObject({ layout: 'standard' })
  })
})

describe('labels adapt to the document; no sales-only fields on purchase / return documents', () => {
  const SALES_ONLY = [/Previous Balance/i, /Current Balance/i, /Transport/, /No of cases/, /C\/N/, /Payments due on/, /Outstanding Balance/, /Division/]
  const withBalances = (d: PrintData): PrintData => ({ ...d, previousBalance: 100, currentBalance: 600, extra: { ...(d.extra || {}), transport: 'Sita Travels', cnNo: '9', division: 'North', dueDate: '2026-01-01', outstanding: 55 } })

  test('sales-only fields never print on Purchase / Sales Return / Purchase Return (all layouts)', () => {
    for (const layout of LAYOUTS) for (const k of ['PURCHASE', 'SALE_RETURN', 'PURCHASE_RETURN'] as const) {
      const t = text(withBalances(DEMO_BY_KIND[k]), tplWith({ layout }))
      for (const re of SALES_ONLY) expect(t, `${layout}/${k} ${re}`).not.toMatch(re)
      expect(t).not.toContain('Sita Travels')
    }
  })

  test('Sales keeps its balances and dispatch details', () => {
    for (const layout of LAYOUTS) {
      const t = text(withBalances({ ...DEMO_BY_KIND.SALE }), tplWith({ layout }))
      expect(t, layout).toMatch(/Previous Balance/i); expect(t).toContain('Rs. 100.00'); expect(t).toContain('Rs. 600.00')
    }
    expect(text(withBalances(DEMO_BY_KIND.SALE), tplWith({ layout: 'soldto' }))).toContain('Sita Travels')
  })

  test('number / reference / party wording per document (standard)', () => {
    const std = (k: DocKind) => text(DEMO_BY_KIND[k], tplWith())
    expect(std('SALE')).toContain('Invoice No:');            expect(std('SALE')).toContain('Bill To')
    expect(std('PURCHASE')).toContain('Bill No:');           expect(std('PURCHASE')).toContain('Vendor')
    expect(std('SALE_RETURN')).toContain('Return No:');      expect(std('SALE_RETURN')).toContain('Original Invoice:')
    expect(std('PURCHASE_RETURN')).toContain('Return No:');  expect(std('PURCHASE_RETURN')).toContain('Original Bill:')
  })

  test('advanced layouts carry the same wording', () => {
    expect(text(DEMO_BY_KIND.PURCHASE, tplWith({ layout: 'boxed' }))).toMatch(/Supplier Code[\s\S]*Supplier Name[\s\S]*Sup Pho No[\s\S]*Bill No/)
    expect(text(DEMO_BY_KIND.SALE, tplWith({ layout: 'boxed' }))).toMatch(/Customer Code[\s\S]*Customer Name[\s\S]*Cus Pho No[\s\S]*Invoice No/)
    expect(text(DEMO_BY_KIND.PURCHASE, tplWith({ layout: 'soldto' }))).toContain('SOLD BY')
    expect(text(DEMO_BY_KIND.SALE_RETURN, tplWith({ layout: 'soldto' }))).toContain('RETURNED BY')
    expect(text(DEMO_BY_KIND.PURCHASE_RETURN, tplWith({ layout: 'soldto' }))).toContain('RETURNED TO')
    expect(text(DEMO_BY_KIND.SALE, tplWith({ layout: 'soldto' }))).toContain('SOLD TO')
    expect(text(DEMO_BY_KIND.PURCHASE, tplWith({ layout: 'pharma' }))).toContain('Bill No.:')
    expect(text(DEMO_BY_KIND.SALE_RETURN, tplWith({ layout: 'commercial' }))).toContain('Return No.')
    // date labels follow the document too (a return is not an "Invoice")
    expect(text(DEMO_BY_KIND.PURCHASE_RETURN, tplWith({ layout: 'boxed' }))).toMatch(/Return Miti[\s\S]*Return Date/)
    expect(text(DEMO_BY_KIND.PURCHASE_RETURN, tplWith({ layout: 'boxed' }))).not.toContain('Invoice Date')
    expect(text(DEMO_BY_KIND.PURCHASE, tplWith({ layout: 'pharma' }))).toContain('Bill Issue Date')
    expect(text(DEMO_BY_KIND.SALE, tplWith({ layout: 'pharma' }))).toContain('Invoice Issue Date')
  })

  test('return documents keep their reference, settlement text, VAT and net credit on every layout', () => {
    for (const layout of LAYOUTS) {
      const sr = text(DEMO_BY_KIND.SALE_RETURN, tplWith({ layout }))
      expect(sr, layout).toContain('INV-2081-0042'); expect(sr).toContain(DEMO_BY_KIND.SALE_RETURN.settlement!)
      const pr = text(DEMO_BY_KIND.PURCHASE_RETURN, tplWith({ layout }))
      expect(pr, layout).toContain('PUR-2081-0118'); expect(pr).toContain(DEMO_BY_KIND.PURCHASE_RETURN.settlement!)
      const withTax = text({ ...DEMO_BY_KIND.SALE_RETURN, taxAmt: 13 }, tplWith({ layout }))
      expect(withTax, layout).toMatch(/VAT \(incl\.\)/i)
    }
    for (const layout of ADVANCED) expect(text(DEMO_BY_KIND.SALE_RETURN, tplWith({ layout }))).toMatch(/net credit/i)
  })

  test('purchase keeps paid / balance due on every layout', () => {
    for (const layout of LAYOUTS) {
      const t = text(DEMO_BY_KIND.PURCHASE, tplWith({ layout }))
      expect(t, layout).toMatch(/paid/i); expect(t).toMatch(/balance due/i)
    }
  })

  test('MRP column only where documents carry MRP; bonus / batch / expiry / CC preserved', () => {
    for (const layout of ['pharma', 'boxed', 'soldto', 'commercial'] as const) {
      expect(text(DEMO_BY_KIND.SALE, tplWith({ layout })), layout).toMatch(/M\.?R\.?P/)
      expect(text(DEMO_BY_KIND.PURCHASE, tplWith({ layout })), layout).not.toMatch(/M\.?R\.?P/)
      expect(text(DEMO_BY_KIND.PURCHASE_RETURN, tplWith({ layout })), layout).not.toMatch(/M\.?R\.?P/)
    }
    const p = text(DEMO_BY_KIND.PURCHASE, tplWith())
    expect(p).toContain('P-2201'); expect(p).toContain('2027-08'); expect(p).toContain('Bonus'); expect(p).toContain('CC Amt')
    const pr = text(DEMO_BY_KIND.PURCHASE_RETURN, tplWith())
    expect(pr).toContain('A-0915'); expect(pr).not.toContain('Bonus')      // a purchase return has no free goods
    const sr = text(DEMO_BY_KIND.SALE_RETURN, tplWith())
    expect(sr).toContain('Bonus'); expect(sr).toContain('CC Amt')           // this sales return carries both
    expect(text(DEMO_BY_KIND.PURCHASE, tplWith({ layout: 'boxed' }))).toContain('Free')
    expect(text(DEMO_BY_KIND.PURCHASE_RETURN, tplWith({ layout: 'boxed' }))).not.toContain('Free')
  })

  test('totals are printed exactly as given (no recalculation) on every document × layout', () => {
    for (const layout of LAYOUTS) for (const k of DOC_KINDS) {
      const d = DEMO_BY_KIND[k]
      const t = text(d, tplWith({ layout })).replace(/,/g, '')
      expect(t, `${layout}/${k}`).toContain(Number(d.netTotal).toFixed(2).replace(/\.00$/, ''))
    }
  })
})

describe('Settings → Printing applies to all four documents', () => {
  test('company header toggles + footer text on every document and layout', () => {
    for (const layout of LAYOUTS) for (const k of DOC_KINDS) {
      const on = text(DEMO_BY_KIND[k], tplWith({ layout, footerText: 'Goods once sold will not be taken back' }))
      expect(on, `${layout}/${k}`).toContain('Zerthix Pharma Pvt. Ltd.')
      expect(on).toContain('Traffic Chowk'); expect(on).toContain('071-540000'); expect(on).toContain('600123456')
      expect(on).toContain('Goods once sold will not be taken back')
      const off = text(DEMO_BY_KIND[k], tplWith({ layout, showCompanyName: false, showAddress: false, showPhone: false, showPAN: false }))
      expect(off, `${layout}/${k} off`).not.toContain('Traffic Chowk')
      expect(off).not.toContain('071-540000')
      expect(off).not.toContain('600123456')
    }
  })

  test('logo toggle (layouts that print a logo) on every document', () => {
    for (const layout of ['standard', 'boxed', 'soldto', 'commercial'] as const) for (const k of DOC_KINDS) {
      expect(html(DEMO_BY_KIND[k], tplWith({ layout, showLogo: true })).querySelectorAll('img'), `${layout}/${k} on`).toHaveLength(1)
      expect(html(DEMO_BY_KIND[k], tplWith({ layout, showLogo: false })).querySelectorAll('img'), `${layout}/${k} off`).toHaveLength(0)
    }
  })

  test('font size changes every layout; medium is the reference size', () => {
    for (const layout of LAYOUTS) for (const k of DOC_KINDS) {
      const small = html(DEMO_BY_KIND[k], tplWith({ layout, fontSize: 'small' })).innerHTML
      const med   = html(DEMO_BY_KIND[k], tplWith({ layout, fontSize: 'medium' })).innerHTML
      const large = html(DEMO_BY_KIND[k], tplWith({ layout, fontSize: 'large' })).innerHTML
      const strip = (h: string) => h.replace(/Printed:[^<]*/g, '')
      expect(strip(small), `${layout}/${k}`).not.toBe(strip(med)); expect(strip(large)).not.toBe(strip(med))
    }
    expect(html(DEMO_BY_KIND.SALE, tplWith({ layout: 'pharma', fontSize: 'medium' })).innerHTML).toContain('font-size: 10px')
    expect(html(DEMO_BY_KIND.SALE, tplWith({ layout: 'pharma', fontSize: 'large' })).innerHTML).toContain('font-size: 11px')
  })

  test('primary colour reaches the layouts that use an accent, for every document', () => {
    for (const layout of ['standard', 'commercial'] as const) for (const k of DOC_KINDS) {
      expect(html(DEMO_BY_KIND[k], tplWith({ layout, primaryColor: '#ff00aa' })).innerHTML.toLowerCase(), `${layout}/${k}`).toMatch(/#ff00aa|rgb\(255, 0, 170\)/)
    }
  })

  test('notes / signatures / BS-date toggles', () => {
    for (const k of DOC_KINDS) {
      expect(text(DEMO_BY_KIND[k], tplWith({ showSignature: false }))).not.toContain('Authorised By')
      expect(text(DEMO_BY_KIND[k], tplWith({ showSignature: true }))).toContain('Authorised By')
    }
    for (const layout of ADVANCED) for (const k of DOC_KINDS) {
      expect(text(DEMO_BY_KIND[k], tplWith({ layout, showSignature: false })), `${layout}/${k}`).not.toMatch(/Prepared [Bb]y|\(Checked By\)/)
    }
  })

  test('thermal prints a title + totals for every document', () => {
    for (const k of DOC_KINDS) {
      const t = text(DEMO_BY_KIND[k], tplWith(), 'thermal-80')
      expect(t).toContain(TITLES[k]); expect(t).toContain(DEMO_BY_KIND[k].voucherNo)
    }
  })

  test('historical-shaped documents print on every layout: no extra, no company, no BS date, sparse lines', () => {
    const legacy = (k: DocKind): PrintData => ({
      voucherNo: 'OLD-1', type: k, date: '2024-05-05', netTotal: 100,
      items: [{ product_name: 'Old item', qty: 1, rate: 100, amount: 100 }],
    })
    // a purchase saved before discounts / CC / rounding / supplier bill numbers existed, through the real builder
    const oldPurchase = buildPurchasePrint({ bill_no: 'PUR-OLD', date_ad: '2023-01-01', party_name: 'Old Supplier', net_total: 200, paid_amount: 200, due_amount: 0,
      items: [{ product_name: 'Old item', qty: 2, rate: 100, amount: 200 }] })
    expect(oldPurchase).toMatchObject({ type: 'PURCHASE', discountAmt: 0, subtotal: 200, roundOff: 0, netTotal: 200 })
    for (const layout of LAYOUTS) {
      const t = text(oldPurchase, tplWith({ layout }))
      expect(t, layout).toContain('PUR-OLD'); expect(t).toContain('PURCHASE BILL'); expect(t).toContain('Old Supplier')
    }
    for (const layout of LAYOUTS) for (const k of DOC_KINDS) for (const size of ['a4', 'thermal-80'] as const) {
      const c = render(<InvoiceTemplate data={legacy(k)} size={size} tpl={tplWith({ layout })} />).container
      expect(c.textContent, `${layout}/${k}/${size}`).toContain('OLD-1'); expect(c.textContent).toContain(TITLES[k])
    }
  })
})

describe('Settings live preview', () => {
  const paper = (root: ParentNode) => root.querySelector('[data-invoice-paper]')!.firstElementChild as HTMLElement
  // Same CSS, whatever order React happened to set the properties in (the Settings preview re-renders in place when the
  // document type changes, the modal renders fresh), so compare each style attribute as a sorted set of declarations.
  const norm = (h: string) => h
    .replace(/Printed:[^<]*/g, 'Printed: -')
    .replace(/\d{1,2}:\d{2}(:\d{2})?\s?(AM|PM)?/gi, 'T')
    .replace(/style="([^"]*)"/g, (_m, st: string) => `style="${st.split(';').map(x => x.trim()).filter(Boolean).sort().join(';')}"`)
  const tabs = (c: HTMLElement) => within(c.querySelector('[aria-label="Preview document type"]') as HTMLElement)

  test('has a document-type selector with all four documents, defaulting to Sales', () => {
    const { container } = render(<TemplateTab />)
    const t = tabs(container)
    for (const k of DOC_KINDS) expect(t.getByRole('tab', { name: DOC_PROFILES[k].label })).toBeTruthy()
    expect(t.getByRole('tab', { name: 'Sales' }).getAttribute('aria-selected')).toBe('true')
    expect(paper(container).textContent).toContain('TAX INVOICE')
  })

  test('each selection previews that document with realistic sample data', () => {
    const { container } = render(<TemplateTab />)
    for (const k of DOC_KINDS) {
      fireEvent.click(tabs(container).getByRole('tab', { name: DOC_PROFILES[k].label }))
      const t = paper(container).textContent || ''
      expect(t).toContain(TITLES[k]); expect(t).toContain(DEMO_BY_KIND[k].voucherNo); expect(t).toContain(DEMO_BY_KIND[k].partyName!)
      expect(t).toContain('Zerthix Pharma Pvt. Ltd.')
    }
  })

  test('preview == print modal output for every document × layout × paper size', () => {
    for (const paperSize of ['A4', 'thermal'] as const) for (const layout of LAYOUTS) for (const k of DOC_KINDS) {
      useTemplateStore.getState().setTemplate({ layout, paperSize, footerText: 'Footer line' })
      const s = render(<TemplateTab />)
      fireEvent.click(tabs(s.container).getByRole('tab', { name: DOC_PROFILES[k].label }))
      const sHtml = norm(paper(s.container).outerHTML)
      s.unmount()
      const m = render(<PrintPreviewModal data={DEMO_BY_KIND[k]} open onClose={() => {}} />)
      const mHtml = norm(paper(document.body).outerHTML)
      m.unmount()
      expect(sHtml, `${paperSize}/${layout}/${k}`).toBe(mHtml)
    }
  })

  test('title fields are per document: editing one leaves the others untouched', () => {
    const { container, getByLabelText } = render(<TemplateTab />)
    fireEvent.change(getByLabelText('Purchase title'), { target: { value: 'GOODS RECEIPT' } })
    expect(useTemplateStore.getState().activeTemplate.docTitles).toEqual({ PURCHASE: 'GOODS RECEIPT' })
    fireEvent.change(getByLabelText('Sales Return title'), { target: { value: 'CREDIT NOTE' } })
    expect(useTemplateStore.getState().activeTemplate.docTitles).toEqual({ PURCHASE: 'GOODS RECEIPT', SALE_RETURN: 'CREDIT NOTE' })
    expect((getByLabelText('Sales title') as HTMLInputElement).placeholder).toBe('TAX INVOICE')
    fireEvent.click(tabs(container).getByRole('tab', { name: 'Purchase' }))
    expect(paper(container).textContent).toContain('GOODS RECEIPT')
    fireEvent.click(tabs(container).getByRole('tab', { name: 'Sales' }))
    expect(paper(container).textContent).toContain('TAX INVOICE')
    fireEvent.change(getByLabelText('Purchase title'), { target: { value: '' } })
    fireEvent.click(tabs(container).getByRole('tab', { name: 'Purchase' }))
    expect(paper(container).textContent).toContain('PURCHASE BILL')
  })

  test('layout buttons: all enabled on A4; advanced ones disabled with a reason on thermal', () => {
    const { container, getByRole, rerender } = render(<TemplateTab />)
    const btn = (n: RegExp) => getByRole('button', { name: n }) as HTMLButtonElement
    for (const n of [/^Pharma/, /^Distributor/, /^Manufacturer/, /^Commercial/]) expect(btn(n).disabled).toBe(false)
    fireEvent.click(btn(/^Pharma/))
    expect(useTemplateStore.getState().activeTemplate.layout).toBe('pharma')
    fireEvent.click(getByRole('button', { name: 'Thermal 80mm' }))
    rerender(<TemplateTab />)
    for (const n of [/^Pharma/, /^Distributor/, /^Manufacturer/, /^Commercial/]) { expect(btn(n).disabled).toBe(true); expect(btn(n).title).toMatch(/A4/) }
    expect(btn(/^Standard/).disabled).toBe(false)
    expect(container.textContent).toMatch(/thermal paper prints the Standard layout/i)   // visible note for the chosen layout
  })

  test('Test Print prints the selected document with the configured copies / margin', () => {
    useTemplateStore.getState().setTemplate({ copies: 3, marginMM: 15 })
    const { container, getByRole } = render(<TemplateTab />)
    fireEvent.click(tabs(container).getByRole('tab', { name: 'Purchase Return' }))
    fireEvent.click(getByRole('button', { name: /Test Print/ }))
    expect(printSpy).toHaveBeenCalledTimes(1)
    expect(printSpy.mock.calls[0][1]).toMatchObject({ type: 'PURCHASE_RETURN', voucherNo: DEMO_BY_KIND.PURCHASE_RETURN.voucherNo, copies: 3, marginMM: 15 })
  })
})

describe('print modal (shared by all four pages)', () => {
  test('a settings change is reflected immediately in every document preview', () => {
    for (const k of DOC_KINDS) {
      const m = render(<PrintPreviewModal data={DEMO_BY_KIND[k]} open onClose={() => {}} />)
      expect(document.body.textContent).not.toContain('Footer ZZ')
      m.unmount()
    }
    useTemplateStore.getState().setTemplate({ footerText: 'Footer ZZ', layout: 'boxed' })
    for (const k of DOC_KINDS) {
      const m = render(<PrintPreviewModal data={DEMO_BY_KIND[k]} open onClose={() => {}} />)
      expect(document.body.textContent, k).toContain('Footer ZZ'); expect(document.body.textContent).toMatch(/In Words :/)
      m.unmount()
    }
  })

  test('print uses the configured copies / margin / duplicate label and the document type; thermal + advanced layout shows the fallback note', async () => {
    useTemplateStore.getState().setTemplate({ copies: 2, marginMM: 14, duplicateLabel: 'COPY', layout: 'pharma', paperSize: 'thermal' })
    for (const k of ['PURCHASE', 'SALE_RETURN', 'PURCHASE_RETURN', 'SALE'] as const) {
      printSpy.mockClear()
      const m = render(<PrintPreviewModal data={DEMO_BY_KIND[k]} open onClose={() => {}} />)
      expect(document.body.querySelector('[data-testid="layout-fallback-note"]')!.textContent).toMatch(/A4 layout/)
      fireEvent.keyDown(window, { key: 'p', ctrlKey: true })
      await Promise.resolve()
      expect(printSpy, k).toHaveBeenCalled()
      expect(printSpy.mock.calls[0][1], k).toMatchObject({ type: k, voucherNo: DEMO_BY_KIND[k].voucherNo, copies: 2, marginMM: 14, duplicateLabel: 'COPY', size: 'thermal-80' })
      m.unmount()
    }
  })

  test('no fallback note on A4', () => {
    useTemplateStore.getState().setTemplate({ layout: 'pharma' })
    render(<PrintPreviewModal data={DEMO_BY_KIND.PURCHASE} open onClose={() => {}} />)
    expect(document.body.querySelector('[data-testid="layout-fallback-note"]')).toBeNull()
  })
})

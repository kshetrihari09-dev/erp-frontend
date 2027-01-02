/**
 * Direct Sales Return screen (no original invoice). Real component; the server is a small stand-in that prices the lines the
 * way the backend does, so what is asserted is what the screen SENDS and how it reacts to what comes back.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react'

const h = vi.hoisted(() => ({
  scan: (_p: any) => {}, notFound: (_c: string) => {}, openCreate: vi.fn(), searchFocus: vi.fn(), picked: null as any, online: true,
  toasts: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  api: {} as Record<string, any>,
}))

// the shared row components, stubbed only where they reach the network
vi.mock('@/components/forms/ProductSearchCell', async () => {
  const React = await import('react')
  return { default: React.forwardRef((props: any, ref: any) => {
    const el = React.useRef<HTMLButtonElement>(null)
    React.useImperativeHandle(ref, () => ({ focus: () => el.current?.focus(), openCreate: () => h.openCreate() }))
    const name = props.products.find((p: any) => p.id === props.value)?.name
    return <button ref={el} type="button" className="psc-trigger" data-testid="row-search" onClick={() => props.onChange(h.picked)}>{name || 'Select product…'}</button>
  }) }
})
vi.mock('@/hooks/useProductBatches', () => ({ default: () => ({ batches: [], loading: false }) }))
vi.mock('@/utils/beep', () => ({ playSuccessBeep: () => {}, playErrorBeep: () => {} }))
vi.mock('@/components/forms/UnifiedProductInput', async () => {
  const React = await import('react')
  return { default: React.forwardRef((props: any, ref: any) => { h.scan = props.onProductResolved; h.notFound = props.onNotFound; React.useImperativeHandle(ref, () => ({ focus: h.searchFocus, focusSilently: h.searchFocus })); return null }) }
})
vi.mock('@/components/forms/FiscalYearHint', () => ({ default: () => null, useFiscalYearCheck: () => ({ blocked: false, status: 'ok', message: '' }) }))
vi.mock('@/components/shared/DateSystemInput', () => ({ default: (p: any) => <input id={p.id} aria-label="Return date" type="date" value={p.valueAD} onChange={e => p.onChangeAD(e.target.value)} /> }))
vi.mock('@/offline/OfflineProvider', () => ({ useOffline: () => ({ isOnline: h.online }) }))
vi.mock('@/store/uiStore', () => {
  const store = { ...h.toasts, dateMode: 'AD', theme: 'light' }
  return { default: Object.assign((sel?: any) => (sel ? sel(store) : store), { getState: () => store }) }
})
vi.mock('@/services/api', () => ({
  partiesAPI: { customers: () => Promise.resolve({ data: { data: [{ id: 'c1', name: 'Delta Medical', phone: '9800000000' }] } }) },
  salesReturnsAPI: new Proxy({}, { get: (_t, k: string) => (...a: any[]) => h.api[k](...a) }),
}))

import SalesReturnDirect from './SalesReturnDirect'

const P1 = { id: 'p1', name: 'Paracetamol 500', unit: 'Strip', sales_rate: 100, tax_rate: 0 }
const P2 = { id: 'p2', name: 'Taxed Syrup', unit: 'Bottle', sales_rate: 113, tax_rate: 13 }
const BATCHES: Record<string, any[]> = {
  p1: [{ id: 'b-old', batch_no: 'OLD-1', expiry_date: '2026-01-31', qty_remaining: 0, unit_cost: 50, expired: true },
       { id: 'b-ok', batch_no: 'OK-2', expiry_date: '2028-12-31', qty_remaining: 40, unit_cost: 50, expired: false }],
  p2: [{ id: 'b2', batch_no: 'SY-1', expiry_date: '2029-06-30', qty_remaining: 10, unit_cost: 80, expired: false }],
}
const detail = (over: any = {}) => ({ id: 'r1', return_no: 'SR-1', net_credit: 300, settlement: 'adjust', return_type: 'direct', status: 'posted', items: [], ...over })

beforeEach(() => {
  h.online = true; Object.values(h.toasts).forEach(f => f.mockClear())
  h.api = {
    productBatches: vi.fn((id: string) => Promise.resolve({ data: { data: { product: { tax_rate: ({ p1: P1, p2: P2 } as any)[id]?.tax_rate ?? 0 }, batches: BATCHES[id] ?? [] } } })),
    previewDirect: vi.fn((body: any) => {
      const lines = body.lines.map((l: any) => { const g = l.qty * l.rate, d = g * (l.discount_pct || 0) / 100; return { net: g - d, tax: 0 } })
      const goods = body.lines.reduce((s: number, l: any) => s + l.qty * l.rate, 0), net = lines.reduce((s: number, l: any) => s + l.net, 0)
      return Promise.resolve({ data: { data: { totals: { goods, discount: goods - net, tax: 0, round_off: 0, net_credit: Math.round(net) }, lines } } })
    }),
    createDirect: vi.fn(() => Promise.resolve({ data: { data: detail() } })),
    updateDirectDraft: vi.fn(() => Promise.resolve({ data: { data: detail({ id: 'd1', status: 'draft', return_no: null }) } })),
    postDirectDraft: vi.fn(() => Promise.resolve({ data: { data: detail({ id: 'd1' }) } })),
    record: vi.fn(),
  }
})

const setup = (props: any = {}) => {
  const onPosted = vi.fn()
  const r = render(<SalesReturnDirect active onPosted={onPosted} {...props} />)
  return { ...r, onPosted }
}
const addProduct = async (p: any) => { act(() => { h.scan(p) }); await waitFor(() => expect(h.api.productBatches).toHaveBeenCalledWith(p.id)); await screen.findByLabelText(`Batch for ${p.name}`) }
const pickCustomer = async () => {
  fireEvent.focus(screen.getByLabelText('Search customer'))
  fireEvent.click(await screen.findByText('Delta Medical'))
}
const postBtn = () => screen.getByRole('button', { name: 'Post Return' }) as HTMLButtonElement
const itemRows = () => Array.from(document.querySelectorAll<HTMLTableRowElement>('tr[data-row-id]'))
const qtyOf = (name: string) => screen.getByLabelText(`Quantity of ${name}`) as HTMLInputElement
const lastBody = (fn: string) => h.api[fn].mock.calls.at(-1)[0]
const fillValid = async (reason = 'Damaged') => { await pickCustomer(); await addProduct(P1); fireEvent.click(screen.getByRole('button', { name: reason })); await waitFor(() => expect(postBtn().disabled).toBe(false)) }

describe('direct return screen', () => {
  test('each product row has a VAT % field that starts from the product, can be changed, and is what gets sent', async () => {
    setup(); await addProduct(P2)
    const vat = () => screen.getByLabelText('VAT % of Taxed Syrup') as HTMLInputElement
    await waitFor(() => expect(vat().value).toBe('13'))
    await waitFor(() => expect(lastBody('previewDirect').lines[0].tax_rate).toBe(13))
    fireEvent.change(vat(), { target: { value: '5' } })
    await waitFor(() => expect(lastBody('previewDirect').lines[0].tax_rate).toBe(5))
    expect(vat().value).toBe('5')                                                    // not overwritten by the product's 13
    fireEvent.change(vat(), { target: { value: '' } })
    await waitFor(() => expect(lastBody('previewDirect').lines[0].tax_rate).toBe(0))  // blank means no VAT
  })

  test('the inline VAT % column cannot go above 100', async () => {
    setup(); await addProduct(P2)
    const vat = screen.getByLabelText('VAT % of Taxed Syrup') as HTMLInputElement
    expect(vat.closest('td')).not.toBeNull()                                          // a table column, not a note under the product
    fireEvent.change(vat, { target: { value: '150' } })
    await waitFor(() => expect(vat.value).toBe('100'))
    await waitFor(() => expect(lastBody('previewDirect').lines[0].tax_rate).toBe(100))
  })

  test('says plainly it is a direct return with no invoice, and nothing can be posted yet', () => {
    setup()
    expect(screen.getByText(/Direct return — no original invoice\./)).toBeTruthy()
    expect(postBtn().disabled).toBe(true)
  })

  test('adding a product loads its batches (a non-expired one is preselected), defaults the rate from the product master, and previews on the server', async () => {
    setup(); await addProduct(P1)
    const batch = screen.getByLabelText('Batch for Paracetamol 500') as HTMLSelectElement
    expect(batch.value).toBe('b-ok')
    expect((screen.getByLabelText('Rate of Paracetamol 500') as HTMLInputElement).value).toBe('100')
    expect((screen.getByLabelText('Quantity of Paracetamol 500') as HTMLInputElement).value).toBe('1')
    await waitFor(() => expect(screen.getByTestId('direct-net-credit').textContent).toMatch(/100/))
    const body = lastBody('previewDirect')
    expect(body.lines).toEqual([{ product_id: 'p1', qty: 1, rate: 100, discount_pct: 0, tax_rate: 0, batch_id: 'b-ok' }])
    expect(body).not.toHaveProperty('sale_id')                                       // a direct return never names an invoice
  })

  test('several products in one return: separate lines, one preview, totals from the server; remove works', async () => {
    setup(); await addProduct(P1); await addProduct(P2)
    expect(itemRows()).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('Quantity of Paracetamol 500'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('Discount of Taxed Syrup'), { target: { value: '10' } })
    await waitFor(() => expect(lastBody('previewDirect').lines).toHaveLength(2))
    await waitFor(() => expect(screen.getByTestId('direct-net-credit').textContent).toMatch(/402/))     // 300 + 113·0.9=101.7 → 401.7 → 402
    fireEvent.click(within(itemRows()[1]).getByTitle('Remove row'))
    expect(itemRows()).toHaveLength(1)
  })

  test('starts with one blank row like the Sales page, and the blank row is never sent', async () => {
    setup()
    expect(itemRows()).toHaveLength(1)
    await addProduct(P1)
    expect(itemRows()).toHaveLength(1)                                              // the blank row was filled, not kept
    fireEvent.click(screen.getByRole('button', { name: /Add Row/ }))
    expect(itemRows()).toHaveLength(2)
    await waitFor(() => expect(lastBody('previewDirect').lines).toHaveLength(1))
  })

  test('picking a listed product again raises its quantity, keeps one row and returns focus to the search field', async () => {
    setup(); await addProduct(P1)
    await waitFor(() => expect(h.searchFocus).toHaveBeenCalled())
    h.searchFocus.mockClear()
    act(() => { h.scan(P1) })
    expect(itemRows()).toHaveLength(1)
    expect(qtyOf('Paracetamol 500').value).toBe('2')
    await waitFor(() => expect(h.searchFocus).toHaveBeenCalled())
    expect(h.api.productBatches).toHaveBeenCalledTimes(1)
  })

  test('a product picked inside a row brings its own rate and batches, then focus goes Batch → Enter → Qty', async () => {
    setup(); await addProduct(P1)
    h.picked = P2
    fireEvent.click(screen.getByTestId('row-search'))
    const batch = await screen.findByLabelText('Batch for Taxed Syrup') as HTMLSelectElement
    expect(batch.value).toBe('b2')
    expect((screen.getByLabelText('Rate of Taxed Syrup') as HTMLInputElement).value).toBe('113')
    fireEvent.keyDown(screen.getByTestId('row-search'), { key: 'Tab' })
    await waitFor(() => expect(document.activeElement).toBe(batch))
    fireEvent.keyDown(batch, { key: 'Enter' })
    expect(document.activeElement).toBe(qtyOf('Taxed Syrup'))
    fireEvent.keyDown(qtyOf('Taxed Syrup'), { key: 'Enter' })
    expect(document.activeElement).toBe(screen.getByLabelText('Bonus of Taxed Syrup'))
  })

  test('returned quantity is not capped by stock on hand', async () => {
    setup(); await addProduct(P1)
    fireEvent.change(qtyOf('Paracetamol 500'), { target: { value: '500' } })      // batch holds 40
    expect(qtyOf('Paracetamol 500').value).toBe('500')
    expect(qtyOf('Paracetamol 500').getAttribute('max')).toBeNull()
  })

  test('an unknown barcode shows the same "Product Not Found" dialog as Sales', () => {
    setup()
    act(() => { h.notFound('999123') })
    expect(screen.getByRole('dialog').textContent).toMatch(/Product Not Found[\s\S]*999123/)
  })

  test('phone: a new product opens the item sheet; re-scanning only raises the quantity', async () => {
    const width = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    try {
      setup()
      act(() => { h.scan(P1) })
      const sheet = await screen.findByRole('dialog', { name: 'Paracetamol 500' })
      await within(sheet).findByLabelText('Batch for Paracetamol 500')
      fireEvent.change(within(sheet).getByLabelText('Rate of Paracetamol 500'), { target: { value: '90' } })
      fireEvent.click(within(sheet).getByRole('button', { name: 'Confirm' }))
      act(() => { h.scan(P1) })
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.getAllByTestId('direct-line')).toHaveLength(1)
      expect(screen.getByTestId('direct-line').textContent).toMatch(/Qty2.*Rate90.*Amount180/)
    } finally { Object.defineProperty(window, 'innerWidth', { configurable: true, value: width }) }
  })

  test('Post stays disabled until customer, reason and a complete line exist', async () => {
    setup(); await addProduct(P1)
    expect(postBtn().disabled).toBe(true)
    await pickCustomer(); expect(postBtn().disabled).toBe(true)                      // no reason yet
    fireEvent.click(screen.getByRole('button', { name: 'Damaged' }))
    await waitFor(() => expect(postBtn().disabled).toBe(false))
    fireEvent.change(screen.getByLabelText('Quantity of Paracetamol 500'), { target: { value: '0' } })
    await waitFor(() => expect(postBtn().disabled).toBe(true))
    expect(screen.getByText('Enter a quantity')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Quantity of Paracetamol 500'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('Discount of Paracetamol 500'), { target: { value: '100' } })
    await waitFor(() => expect(screen.getByText('Discount must be 0–99.99%')).toBeTruthy())
    expect(postBtn().disabled).toBe(true)
  })

  test('there is no walk-in option, and all three settlements are offered', () => {
    setup()
    expect(screen.queryByText(/walk-?in/i)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Existing customer' })).toBeNull()
    for (const name of ['Credit to customer account', 'Cash refund', 'Bank refund']) expect(screen.getByRole('button', { name })).toBeTruthy()
  })

  test('without a customer nothing can be saved or posted — not by button, not by F9 / F12', async () => {
    setup(); await addProduct(P1)
    fireEvent.click(screen.getByRole('button', { name: 'Damaged' }))
    await waitFor(() => expect(screen.getByTestId('direct-net-credit').textContent).toMatch(/100/))
    expect(postBtn().disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Save Draft' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/Select a customer\./)).toBeTruthy()
    fireEvent.keyDown(window, { key: 'F9' }); fireEvent.keyDown(window, { key: 'F12' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(h.api.createDirect).not.toHaveBeenCalled()
  })

  test('removing the chosen customer disables saving and posting again', async () => {
    setup(); await fillValid()
    fireEvent.click(screen.getByRole('button', { name: 'Clear customer' }))
    expect(postBtn().disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Save Draft' }) as HTMLButtonElement).disabled).toBe(true)
  })

  test('an old walk-in draft opens without a customer and needs one before it can be saved or posted', async () => {
    h.api.record = vi.fn(() => Promise.resolve({ data: { data: detail({
      id: 'd1', status: 'draft', return_no: null, party_id: null, return_date: '2026-06-02', return_reason: 'Damaged', settlement: 'cash_refund',
      items: [{ id: 'i1', product_id: 'p1', product_name: 'Paracetamol 500', batch_id: 'b-ok', batch_no: 'OK-2', qty: 4, rate: 90, discount_pct: 0, tax_rate: 0 }],
    }) } }))
    setup({ draftId: 'd1' })
    expect(await screen.findByText(/This draft has no customer/)).toBeTruthy()
    const update = screen.getByRole('button', { name: 'Update Draft' }) as HTMLButtonElement
    expect(update.disabled).toBe(true); expect(postBtn().disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Credit to customer account' }).getAttribute('aria-pressed')).toBe('true')
    await pickCustomer()
    expect(screen.queryByText(/This draft has no customer/)).toBeNull()
    await waitFor(() => expect(update.disabled).toBe(false))
    fireEvent.click(update)
    await waitFor(() => expect(h.api.updateDirectDraft).toHaveBeenCalledWith('d1', expect.objectContaining({ party_id: 'c1', settlement: 'adjust' })))
  })

  test('a new / other batch needs a batch number and an expiry before it is accepted', async () => {
    setup(); await fillValid()
    fireEvent.change(screen.getByLabelText('Batch for Paracetamol 500'), { target: { value: '__new__' } })
    await waitFor(() => expect(postBtn().disabled).toBe(true))
    expect(screen.getByText('Enter the batch number')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('New batch number for Paracetamol 500'), { target: { value: 'NEW-9' } })
    expect(screen.getByText('Enter the expiry date')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Expiry for Paracetamol 500'), { target: { value: '2029-05-31' } })
    await waitFor(() => expect(postBtn().disabled).toBe(false))
    await waitFor(() => expect(lastBody('previewDirect').lines[0]).toMatchObject({ batch_no: 'NEW-9', expiry_date: '2029-05-31' }))
    expect(lastBody('previewDirect').lines[0].batch_id).toBeUndefined()
  })

  test('an expired batch shows a warning and a confirmation box; the choice is sent as accept_expired', async () => {
    setup(); await fillValid()
    expect(screen.queryByText(/Restock expired goods/)).toBeNull()
    fireEvent.change(screen.getByLabelText('Batch for Paracetamol 500'), { target: { value: 'b-old' } })
    expect(await screen.findByText(/This batch has expired/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText(/Restock expired goods/))
    fireEvent.click(postBtn()); fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Post Return' }))
    await waitFor(() => expect(h.api.createDirect).toHaveBeenCalled())
    expect(lastBody('createDirect')).toMatchObject({ accept_expired: true })
  })

  test('posting: confirm dialog first; then exactly one request with the entered data, no invoice, a client_txn_id; success is shown and the form resets', async () => {
    const { onPosted } = setup(); await fillValid('Wrong item supplied')
    fireEvent.change(screen.getByLabelText('Quantity of Paracetamol 500'), { target: { value: '3' } })
    fireEvent.click(postBtn())
    const dlg = await screen.findByRole('dialog')
    expect(within(dlg).getByText(/added back to stock/)).toBeTruthy(); expect(within(dlg).getByText(/Direct return — no original invoice/)).toBeTruthy()
    expect(h.api.createDirect).not.toHaveBeenCalled()                                // nothing is sent until confirmed
    const confirm = within(dlg).getByRole('button', { name: 'Post Return' })
    fireEvent.click(confirm); fireEvent.click(confirm)                                // double click
    await waitFor(() => expect(h.api.createDirect).toHaveBeenCalledTimes(1))
    const b = lastBody('createDirect')
    expect(b).toMatchObject({ save_as: 'post', party_id: 'c1', return_reason: 'Wrong item supplied', settlement: 'adjust' })
    expect(b.lines).toEqual([{ product_id: 'p1', qty: 3, rate: 100, discount_pct: 0, tax_rate: 0, batch_id: 'b-ok' }])
    expect(b.client_txn_id).toMatch(/^[0-9a-f-]{36}$/); expect(b).not.toHaveProperty('sale_id')
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1))
    expect(h.toasts.success).toHaveBeenCalledWith('Return SR-1 posted', expect.any(String))
    expect(itemRows()).toHaveLength(1); expect(screen.queryByLabelText(/Batch for/)).toBeNull()   // back to one blank row
    expect(screen.getByText(/posted — credit/)).toBeTruthy()
  })

  test('a server refusal keeps everything the user typed and shows the reason; expired-goods refusal explains how to continue', async () => {
    h.api.createDirect = vi.fn(() => Promise.reject({ response: { data: { message: 'Line 1: batch OK-2 is expired', code: 'EXPIRED_BATCH' } } }))
    setup(); await fillValid()
    fireEvent.click(postBtn()); fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Post Return' }))
    await waitFor(() => expect(h.toasts.warning).toHaveBeenCalled())
    expect(h.toasts.warning.mock.calls[0][1]).toMatch(/Restock expired goods/)
    expect(itemRows()).toHaveLength(1)
    h.api.createDirect = vi.fn(() => Promise.reject({ response: { data: { message: 'Fiscal year is closed' } } }))
    fireEvent.click(postBtn()); fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Post Return' }))
    await waitFor(() => expect(h.toasts.error).toHaveBeenCalledWith('Return not posted', 'Fiscal year is closed'))
    expect(itemRows()).toHaveLength(1)
  })

  test('Save Draft sends save_as=draft; a second save updates that draft; posting then updates it and posts that same draft', async () => {
    h.api.createDirect = vi.fn(() => Promise.resolve({ data: { data: detail({ id: 'd1', status: 'draft', return_no: null }) } }))
    setup(); await fillValid()
    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }))
    await waitFor(() => expect(h.api.createDirect).toHaveBeenCalledTimes(1))
    expect(lastBody('createDirect').save_as).toBe('draft')
    expect(h.toasts.success).toHaveBeenCalledWith('Draft saved', expect.any(String))
    fireEvent.click(await screen.findByRole('button', { name: 'Update Draft' }))
    await waitFor(() => expect(h.api.updateDirectDraft).toHaveBeenCalledWith('d1', expect.objectContaining({ save_as: 'draft' })))
    fireEvent.click(postBtn()); fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Post Return' }))
    await waitFor(() => expect(h.api.postDirectDraft).toHaveBeenCalledWith('d1', expect.any(Object)))
    expect(h.api.createDirect).toHaveBeenCalledTimes(1)                                // never created a second record
  })

  test('a saved draft opens with its lines, batch, reason and customer restored', async () => {
    h.api.record = vi.fn(() => Promise.resolve({ data: { data: detail({
      id: 'd1', status: 'draft', return_no: null, party_id: 'c1', party_name: 'Delta Medical', return_date: '2026-06-02', return_reason: 'Damaged', settlement: 'adjust',
      items: [{ id: 'i1', product_id: 'p1', product_name: 'Paracetamol 500', batch_id: 'b-ok', batch_no: 'OK-2', qty: 4, rate: 90, discount_pct: 5, tax_rate: 0 }],
    }) } }))
    const onHandled = vi.fn()
    setup({ draftId: 'd1', onDraftHandled: onHandled })
    await waitFor(() => expect(h.api.record).toHaveBeenCalledWith('d1'))
    expect((await screen.findByLabelText('Quantity of Paracetamol 500') as HTMLInputElement).value).toBe('4')
    expect((screen.getByLabelText('Rate of Paracetamol 500') as HTMLInputElement).value).toBe('90')
    expect((screen.getByLabelText('Discount of Paracetamol 500') as HTMLInputElement).value).toBe('5')
    await waitFor(() => expect((screen.getByLabelText('Batch for Paracetamol 500') as HTMLSelectElement).value).toBe('b-ok'))
    expect((screen.getByLabelText(/Return reason/) as HTMLInputElement).value).toBe('Damaged')
    expect(screen.getByText('Delta Medical')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Update Draft' })).toBeTruthy()
    await waitFor(() => expect(onHandled).toHaveBeenCalled())
  })

  test('offline: nothing can be saved or posted', async () => {
    h.online = false
    setup(); await addProduct(P1)
    expect(screen.getByText(/You are offline/)).toBeTruthy()
    expect(postBtn().disabled).toBe(true); expect((screen.getByRole('button', { name: 'Save Draft' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

/**
 * Purchase page — every product row has an inline VAT % column between Rate and C.C % (starts from the product, editable),
 * and the summary shows the VAT included in the bill.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const h = vi.hoisted(() => ({ scan: (_p: any) => {} }))
const P1: any = { id: 'p1', name: 'Taxed Syrup', item_code: 'P1', unit: 'Bottle', sales_rate: 150, purchase_rate: 113, mrp: 150, tax_rate: 13, current_stock: 0 }

vi.mock('@/components/forms/UnifiedProductInput', async () => {
  const React = await import('react')
  return { default: React.forwardRef((props: any, ref: any) => {
    h.scan = props.onProductResolved
    React.useImperativeHandle(ref, () => ({ focus() {}, focusSilently() {} }))
    return null
  }) }
})
vi.mock('@/components/scanner/ProductNotFoundDialog', () => ({ default: () => null }))
vi.mock('@/components/cloudStorage/AutoCloudBackup', () => ({ default: () => null }))
vi.mock('@/components/forms/FiscalYearHint', () => ({ default: () => null, useFiscalYearCheck: () => ({ ok: true, loading: false }) }))
vi.mock('@/utils/beep', () => ({ playSuccessBeep: vi.fn(), playErrorBeep: vi.fn() }))
vi.mock('@/offline/OfflineProvider', () => ({ useOffline: () => ({ isOnline: true, enqueueOfflinePurchase: vi.fn(), enqueueOfflineSale: vi.fn() }) }))
vi.mock('@/services/api', async (orig) => {
  const actual: any = await orig()
  const ok = (data: any, extra: any = {}) => Promise.resolve({ data: { success: true, data, ...extra } })
  return {
    ...actual,
    purchasesAPI: { ...actual.purchasesAPI, list: () => ok([], { pagination: { total: 0, page: 1, limit: 20, totalPages: 1 } }), get: () => ok(null) },
    partiesAPI: { ...actual.partiesAPI, suppliers: () => ok([]), list: () => ok([]) },
    productsAPI: { ...actual.productsAPI, list: () => ok([P1]), search: () => ok([P1]) },
  }
})

import PurchasePage from './PurchasePage'
import { fmt } from '@/utils'

beforeEach(() => { vi.clearAllMocks() })

describe('Purchase VAT column', () => {
  test('inline between Rate and C.C %, starts from the product, editable, and summed into VAT incl.', async () => {
    render(<MemoryRouter><PurchasePage /></MemoryRouter>)
    act(() => { h.scan(P1) })
    const vats = () => screen.getAllByLabelText('VAT % of Taxed Syrup') as HTMLInputElement[]
    await waitFor(() => expect(vats().length).toBeGreaterThan(0))
    vats().forEach(i => expect(i.value).toBe('13'))
    expect(vats()[0].closest('td')).not.toBeNull()
    const heads = screen.getAllByRole('columnheader').map(x => x.textContent?.trim())
    expect(heads.indexOf('VAT %')).toBe(heads.indexOf('Rate') + 1)
    expect(heads.indexOf('C.C %')).toBe(heads.indexOf('VAT %') + 1)
    await waitFor(() => expect(screen.getAllByText(fmt(13)).length).toBeGreaterThan(0))      // 113 × 13 / 113

    fireEvent.change(vats()[0], { target: { value: '5' } })
    await waitFor(() => vats().forEach(i => expect(i.value).toBe('5')))
    await waitFor(() => expect(screen.getAllByText(fmt(5.38)).length).toBeGreaterThan(0))    // 113 × 5 / 105
    fireEvent.change(vats()[0], { target: { value: '150' } })
    await waitFor(() => expect(vats()[0].value).toBe('100'))
  })
})

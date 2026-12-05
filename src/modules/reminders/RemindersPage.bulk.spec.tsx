/**
 * Reminders page — multi-select and bulk delete. The real page, cards, hooks, react-query cache and ConfirmDialog run;
 * only the HTTP layer is replaced by a small in-memory "server" that paginates (20 per page) and deletes, so a refresh
 * after deletion really shows what is left.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const h = vi.hoisted(() => ({
  db: [] as any[], bulk: vi.fn(), single: vi.fn(), toasts: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  bulkImpl: null as null | ((ids: string[]) => Promise<any>),
}))

vi.mock('@/store/uiStore', () => ({ default: () => h.toasts }))
vi.mock('./ReminderFormModal', () => ({ default: () => null }))
vi.mock('@/services/api', async (orig) => {
  const actual: any = await orig()
  const page = (p: number, limit: number) => h.db.slice((p - 1) * limit, p * limit)
  return {
    ...actual,
    remindersAPI: {
      list: (params: any) => Promise.resolve({ data: { success: true, data: page(params.page || 1, params.limit || 20), pagination: { total: h.db.length, page: params.page || 1, limit: params.limit || 20, totalPages: Math.max(1, Math.ceil(h.db.length / (params.limit || 20))) } } }),
      counts: () => Promise.resolve({ data: { data: { today: h.db.length, overdue: 0, upcoming: 0, completed: 0 } } }),
      types: () => Promise.resolve({ data: { data: [] } }),
      assignableUsers: () => Promise.resolve({ data: { data: [] } }),
      bulkDelete: (ids: string[]) => { h.bulk(ids); return (h.bulkImpl ?? defaultBulk)(ids) },
      delete: (id: string) => { h.single(id); h.db = h.db.filter(r => r.id !== id); return Promise.resolve({ data: { success: true } }) },
    },
  }
})
const defaultBulk = (ids: string[]) => { h.db = h.db.filter(r => !ids.includes(r.id)); return Promise.resolve({ data: { success: true, deleted_count: ids.length, deleted_ids: ids, failed: [] } }) }

import RemindersPage from './RemindersPage'

const seed = (n: number) => { h.db = Array.from({ length: n }, (_, i) => ({ id: `id-${String(i + 1).padStart(2, '0')}`, title: `Reminder ${i + 1}`, status: 'pending', priority: 'medium', type_label: 'Custom', effective_due_at: new Date(Date.now() + 3600e3).toISOString() })) }
const renderPage = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RemindersPage /></QueryClientProvider>)
const row = (n: number) => screen.findByRole('checkbox', { name: `Select Reminder ${n}` }) as Promise<HTMLInputElement>
const tick = async (...ns: number[]) => { for (const n of ns) fireEvent.click(await row(n)) }
const selectAll = () => screen.getByRole('checkbox', { name: 'Select all reminders' }) as HTMLInputElement
const bar = () => screen.queryByRole('region', { name: 'Bulk actions' })
const openConfirm = async () => { fireEvent.click(screen.getByRole('button', { name: /delete selected/i })); return screen.findByRole('dialog') }

beforeEach(() => {
  seed(5); h.bulkImpl = null
  h.bulk.mockClear(); h.single.mockClear(); Object.values(h.toasts).forEach(f => f.mockClear())
})

describe('selecting', () => {
  test('every reminder has a checkbox, there is a Select all, and no bulk controls show until something is selected', async () => {
    renderPage()
    for (let i = 1; i <= 5; i++) expect(await row(i)).toBeTruthy()
    expect(selectAll()).toBeTruthy(); expect(bar()).toBeNull()
    expect(screen.queryByText(/selected/i)).toBeNull()
  })

  test('select one: count shows 1; un-ticking it hides the bulk controls again', async () => {
    renderPage(); await tick(2)
    expect(within(bar()!).getByText('1 selected')).toBeTruthy()
    expect((await row(2)).checked).toBe(true); expect((await row(3)).checked).toBe(false)
    await tick(2); expect(bar()).toBeNull()
  })

  test('select several individually: count follows, Select all goes indeterminate until everything is ticked', async () => {
    renderPage(); await tick(1, 3, 4)
    expect(within(bar()!).getByText('3 selected')).toBeTruthy()
    expect(selectAll().checked).toBe(false); expect(selectAll().indeterminate).toBe(true)
    await tick(2, 5)
    expect(within(bar()!).getByText('5 selected')).toBeTruthy()
    expect(selectAll().checked).toBe(true); expect(selectAll().indeterminate).toBe(false)
  })

  test('select all ticks every reminder; unticking it clears them', async () => {
    renderPage(); await row(1)
    fireEvent.click(selectAll())
    expect(within(bar()!).getByText('5 selected')).toBeTruthy()
    for (let i = 1; i <= 5; i++) expect((await row(i)).checked).toBe(true)
    fireEvent.click(selectAll()); expect(bar()).toBeNull()
  })

  test('Clear selection empties the selection and hides the bar', async () => {
    renderPage(); await tick(1, 2)
    fireEvent.click(within(bar()!).getByRole('button', { name: /clear selection/i }))
    expect(bar()).toBeNull(); expect((await row(1)).checked).toBe(false); expect(h.bulk).not.toHaveBeenCalled()
  })

  test('switching tab drops the selection (never delete what is no longer on screen)', async () => {
    renderPage(); await tick(1, 2); expect(bar()).not.toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: /overdue/i })[0])
    await waitFor(() => expect(bar()).toBeNull())
  })
})

describe('deleting', () => {
  test('confirmation shows the question and the count; Cancel deletes nothing and keeps the selection', async () => {
    renderPage(); await tick(1, 2, 3)
    const dlg = await openConfirm()
    expect(within(dlg).getByText(/Are you sure you want to delete the selected reminders\?/)).toBeTruthy()
    expect(within(dlg).getByText(/3 reminders will be permanently deleted/)).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.bulk).not.toHaveBeenCalled(); expect(h.db).toHaveLength(5)
    expect(within(bar()!).getByText('3 selected')).toBeTruthy()
  })

  test('confirm deletes exactly the selected ones, refreshes the list, shows success and clears the selection', async () => {
    renderPage(); await tick(2, 4)
    const dlg = await openConfirm()
    expect(within(dlg).getByText(/2 reminders will be permanently deleted/)).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: 'Delete 2' }))
    await waitFor(() => expect(h.bulk).toHaveBeenCalledTimes(1))
    expect(h.bulk.mock.calls[0][0].sort()).toEqual(['id-02', 'id-04'])
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: 'Select Reminder 2' })).toBeNull())
    expect(screen.queryByRole('checkbox', { name: 'Select Reminder 4' })).toBeNull()
    for (const n of [1, 3, 5]) expect(await row(n)).toBeTruthy()                    // the others stay
    expect(h.toasts.success).toHaveBeenCalledWith('2 reminders deleted')
    expect(bar()).toBeNull()
  })

  test('select all + delete removes everything and shows the empty state', async () => {
    renderPage(); await row(1); fireEvent.click(selectAll())
    fireEvent.click(within(await openConfirm()).getByRole('button', { name: 'Delete 5' }))
    await waitFor(() => expect(screen.getByText(/No reminders|all caught up/i)).toBeTruthy())
    expect(h.bulk.mock.calls[0][0]).toHaveLength(5)
  })

  test('one reminder: singular wording', async () => {
    renderPage(); await tick(1)
    const dlg = await openConfirm()
    expect(within(dlg).getByText('Delete 1 reminder?')).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: 'Delete 1' }))
    await waitFor(() => expect(h.toasts.success).toHaveBeenCalledWith('1 reminder deleted'))
  })

  test('across pages: ticks on page 1 and page 2 are kept and all deleted in one go; the list stays correct after refresh', async () => {
    seed(25); renderPage(); await row(1)
    fireEvent.click(selectAll())                                                    // 20 on page 1
    expect(within(bar()!).getByText('20 selected')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '2' }))
    await tick(21, 22)                                                              // + 2 on page 2
    expect(within(bar()!).getByText('22 selected')).toBeTruthy()
    fireEvent.click(within(await openConfirm()).getByRole('button', { name: 'Delete 22' }))
    await waitFor(() => expect(h.bulk).toHaveBeenCalledTimes(1))
    expect(h.bulk.mock.calls[0][0]).toHaveLength(22)
    expect(h.db.map(r => r.id)).toEqual(['id-23', 'id-24', 'id-25'])
    // page 2 no longer exists → the page steps back and shows the 3 that are left, deleted ones do not reappear
    expect(await row(23)).toBeTruthy(); expect(screen.queryByRole('checkbox', { name: 'Select Reminder 1' })).toBeNull()
  })

  test('partial result: warning toast, and only the ones that failed stay selected', async () => {
    h.bulkImpl = async (ids) => { h.db = h.db.filter(r => r.id !== ids[0]); return { data: { success: true, deleted_count: 1, deleted_ids: [ids[0]], failed: [{ id: ids[1], reason: 'forbidden' }] } } }
    renderPage(); await tick(1, 2)
    fireEvent.click(within(await openConfirm()).getByRole('button', { name: 'Delete 2' }))
    await waitFor(() => expect(h.toasts.warning).toHaveBeenCalled())
    expect(h.toasts.warning.mock.calls[0][0]).toBe('1 reminder deleted')
    expect(within(bar()!).getByText('1 selected')).toBeTruthy()
  })

  test('nothing deleted (all refused): error toast, selection kept', async () => {
    h.bulkImpl = async (ids) => ({ data: { success: true, deleted_count: 0, deleted_ids: [], failed: ids.map(id => ({ id, reason: 'forbidden' })) } })
    renderPage(); await tick(1)
    fireEvent.click(within(await openConfirm()).getByRole('button', { name: 'Delete 1' }))
    await waitFor(() => expect(h.toasts.error).toHaveBeenCalledWith('No reminders were deleted', expect.any(String)))
    expect(within(bar()!).getByText('1 selected')).toBeTruthy(); expect(h.db).toHaveLength(5)
  })

  test('request fails (network / server error): error toast, nothing removed from the list, selection kept for retry', async () => {
    h.bulkImpl = () => Promise.reject({ message: 'Network down' })
    renderPage(); await tick(1, 2)
    fireEvent.click(within(await openConfirm()).getByRole('button', { name: 'Delete 2' }))
    await waitFor(() => expect(h.toasts.error).toHaveBeenCalledWith('Could not delete reminders', 'Network down'))
    expect(await row(1)).toBeTruthy(); expect(within(bar()!).getByText('2 selected')).toBeTruthy()
  })
})

describe('existing behaviour', () => {
  test('deleting one reminder from its own menu still works (own confirm, own endpoint, no bulk call)', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    renderPage(); await row(1)
    fireEvent.click(screen.getAllByTitle('More')[0])
    fireEvent.click(await screen.findByRole('button', { name: /delete/i }))
    await waitFor(() => expect(h.single).toHaveBeenCalledWith('id-01'))
    expect(h.bulk).not.toHaveBeenCalled()
  })
})

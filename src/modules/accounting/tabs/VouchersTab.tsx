import FiscalYearHint, { useFiscalYearCheck } from '@/components/forms/FiscalYearHint'
import { useState, useCallback, useEffect, useRef } from 'react'
import { useForm, useFieldArray } from 'react-hook-form'
import { Plus, Trash2, CheckCircle2, RotateCcw, Printer, Pencil, XCircle } from 'lucide-react'
import { accountingAPI, partiesAPI } from '@/services/api'
import { runWithSignal } from '@/services/requestSignal'
import useUIStore from '@/store/uiStore'
import useAuthStore from '@/store/authStore'
import { usePermission } from '@/hooks/usePermission'
import { Button, Modal, Badge, Pagination, SkeletonRows, Empty, SearchInput, Spinner } from '@/components/ui'
import VoucherEditPasswordDialog from '@/components/forms/VoucherEditPasswordDialog'
import { fmt } from '@/utils'
import { formatDisplayDate } from '@/utils/dateSystem'
import DateSystemInput from '@/components/shared/DateSystemInput'
import { VOUCHER_TYPES } from '@/constants'
import { PrintPreviewModal } from '@/components/print'
import type { PrintData } from '@/components/print'
import type { Voucher, Account, Party, VoucherDetailLine, VoucherDetailResponse } from '@/types'

const LIMIT = 20

/** Sums one side in paisa: the server sends amounts as strings, and adding floats drifts. */
const sumSide = (lines: VoucherDetailLine[], side: 'debit' | 'credit') =>
  lines.reduce((paisa, l) => paisa + Math.round(Number(l[side]) * 100), 0) / 100

interface VouchersTabProps {
  /** Optional: lets the parent surface the live row count (e.g. a tab badge) without altering data-fetch logic. */
  onCount?: (count: number) => void
  /** Optional: bump this number from the parent to open the "New Voucher" modal externally (e.g. a top-bar button). */
  openSignal?: number
}

export default function VouchersTab({ onCount, openSignal }: VouchersTabProps = {}) {
  const { success, error, dateMode } = useUIStore()
  const { user, hasRole } = useAuthStore()
  const { can } = usePermission()   // hides Cancel from users the server would refuse (POST …/cancel needs accounting.edit); the API enforces it regardless
  // "Authorized users" for editing a posted voucher — same trust level the
  // backend requires (can_reverse_entries), owner/admin always included.
  const canEditPosted = hasRole(['owner', 'admin']) || !!user?.can_reverse_entries
  const [vouchers, setVouchers] = useState<Voucher[]>([])
  const [total,    setTotal]    = useState(0)
  const [page,     setPage]     = useState(1)
  const [search,   setSearch]   = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [loading,  setLoading]  = useState(false)
  const [modal,    setModal]    = useState(false)
  // Detail popup: `detailTarget` is the clicked row (opens the popup), `detail` is the server's answer.
  const [detailTarget, setDetailTarget] = useState<Voucher | null>(null)
  const [detail,       setDetail]       = useState<VoucherDetailResponse | null>(null)
  const detailRequest = useRef<AbortController | null>(null)   // set while a detail fetch is in flight
  // Password confirmation step for editing a POSTED voucher (voucher pending confirmation).
  const [passwordTarget, setPasswordTarget] = useState<Voucher | null>(null)
  // Unlocked and ready to edit — carries the mandatory reason captured in the password dialog.
  const [editTarget, setEditTarget] = useState<{ voucher: Voucher; reason: string } | null>(null)
  // Print preview for an existing voucher row (separate from VoucherForm's
  // own printData below, which is only for a voucher just created there).
  const [printData, setPrintData] = useState<PrintData | null>(null)
  // Cancel: a DRAFT voucher is marked cancelled; a POSTED one is cancelled the accounting way — reversed (a reversing
  // entry, nothing deleted). Both need a reason. Cancelled / reversed vouchers have nothing left to cancel.
  const [cancelTarget, setCancelTarget] = useState<Voucher | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelling,   setCancelling]   = useState(false)
  const [cancelMode,   setCancelMode]   = useState<'cancel' | 'reverse'>('cancel')   // wording only: a posted voucher is reversed either way
  // The server returns statuses in capitals (POSTED, DRAFT …); compare case-insensitively or no action button ever shows.
  const statusOf = (v?: { status?: string } | null) => String(v?.status ?? '').toLowerCase()

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await accountingAPI.vouchers({
        page, limit: LIMIT,
        voucher_type: typeFilter || undefined,
        status: statusFilter ? statusFilter.toUpperCase() : undefined,   // the server stores DRAFT / POSTED / CANCELLED / REVERSED
      })
      setVouchers([...(r.data.data || [])].sort((a: any, b: any) => String(b.voucher_date ?? '').localeCompare(String(a.voucher_date ?? '')) || String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''))))
      setTotal(r.data.pagination?.total || 0)
    } catch (e: any) { error('Load failed', e.message) }
    finally { setLoading(false) }
  }, [page, typeFilter, statusFilter])

  useEffect(() => { load() }, [load])

  // Report the current row count up to the parent (purely informational — no fetch/logic change).
  useEffect(() => { onCount?.(total) }, [total, onCount])

  // External trigger (e.g. top-bar "+ New Voucher") opens the same existing modal.
  useEffect(() => { if (openSignal) setModal(true) }, [openSignal])

  async function openDetail(row: Voucher) {
    if (detailRequest.current) return   // one detail request at a time
    const request = new AbortController()
    detailRequest.current = request
    setDetail(null)
    setDetailTarget(row)
    try {
      const r = await runWithSignal(request.signal, () => accountingAPI.voucher(row.id))
      if (request.signal.aborted) return
      const data = r.data.data
      if (!data?.voucher || !Array.isArray(data.lines)) throw new Error('The server returned an unexpected response')
      setDetail(data)
    } catch (e: any) {
      if (request.signal.aborted) return   // the user closed the popup: nothing to report
      setDetailTarget(null)
      error('Could not load voucher', e?.message)
    } finally {
      if (detailRequest.current === request) detailRequest.current = null
    }
  }

  function closeDetail() {
    detailRequest.current?.abort()
    detailRequest.current = null
    setDetailTarget(null)
    setDetail(null)
  }

  useEffect(() => () => detailRequest.current?.abort(), [])

  async function postVoucher(id: string) {
    try { await accountingAPI.postVoucher(id); success('Voucher posted'); load() }
    catch (e: any) { error('Cannot post', e.message) }
  }

  async function cancelVoucher() {
    if (!cancelTarget || cancelling) return
    const reason = cancelReason.trim()
    if (!reason) return
    setCancelling(true)
    try {
      if (statusOf(cancelTarget) === 'posted') await accountingAPI.reverseVoucher(cancelTarget.id, reason)
      else await accountingAPI.cancelVoucher(cancelTarget.id, reason)
      success(cancelMode === 'reverse' ? 'Voucher reversed' : 'Voucher cancelled', cancelTarget.voucher_no)
      setCancelTarget(null); setCancelReason('')
      load()
    } catch (e: any) { error(cancelMode === 'reverse' ? 'Cannot reverse' : 'Cannot cancel', e?.response?.data?.message || e.message) }
    finally { setCancelling(false) }
  }

  return (
    <div>
      <div className="flex items-center gap-2 mb-3 flex-wrap acc-filter-row">
        <SearchInput value={search} onChange={setSearch} className="w-52" />
        <select className="erp-input" style={{ width: 150 }} value={typeFilter} onChange={e => { setTypeFilter(e.target.value); setPage(1) }}>
          <option value="">All Types</option>
          {VOUCHER_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
        <select className="erp-input" style={{ width: 130  }} value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setPage(1) }}>
          <option value="">All Status</option>
          {['draft','posted','cancelled','reversed'].map(s => <option key={s}>{s}</option>)}
        </select>
      </div>

      <div className="table-card">
        <div className="overflow-x-auto">
          <table className="erp-table acc-rt">
            <thead>
              <tr><th>Voucher No</th><th>Type</th><th>Date</th><th>Party</th><th>Narration</th><th className="td-right">Amount</th><th>Status</th><th></th></tr>
            </thead>
            <tbody>
              {loading
                ? <SkeletonRows cols={8} />
                : vouchers.length
                  ? vouchers.map(v => (
                      <tr key={v.id} className="clickable"
                        onClick={() => openDetail(v)}>
                        <td className="td-mono text-brand acc-rt-head">
                          {v.voucher_no}
                          {v.is_edited && (
                            <span className="badge badge-amber ml-1.5" style={{ fontSize: 9, padding: '1px 6px' }} title="This voucher has been edited since it was posted">Edited</span>
                          )}
                        </td>
                        <td data-label="Type"><span className="badge badge-blue">{v.voucher_type}</span></td>
                        <td data-label="Date" className="td-mono">{formatDisplayDate(v.voucher_date, dateMode)}</td>
                        <td data-label="Party">{v.party_name || '—'}</td>
                        <td data-label="Narration" className="acc-rt-full max-w-[180px] truncate text-[var(--text-3)]">{v.narration || '—'}</td>
                        <td data-label="Amount" className="td-right">{fmt(v.total_amount)}</td>
                        <td data-label="Status"><Badge status={v.status}/></td>
                        <td className="acc-rt-actions" onClick={e => e.stopPropagation()}>
                          <div className="flex gap-1 flex-wrap">
                            <Button variant="secondary" size="sm" icon={<Printer size={12}/>}
                              onClick={() => setPrintData({
                                voucherNo:  v.voucher_no,
                                type:       (v.voucher_type || 'JOURNAL') as any,
                                date:       v.voucher_date,
                                partyName:  v.party_name || undefined,
                                narration:  v.narration  || undefined,
                                netTotal:   Number(v.total_amount || 0),
                              })}
                            >Print</Button>
                            {statusOf(v) === 'draft' && (
                              <Button variant="primary" size="sm" icon={<CheckCircle2 size={12}/>}
                                onClick={() => postVoucher(v.id)}>Post</Button>
                            )}
                            {((statusOf(v) === 'draft' && can('accounting.edit')) || (statusOf(v) === 'posted' && canEditPosted)) && (
                              <Button variant="danger" size="sm" icon={<XCircle size={12}/>}
                                onClick={() => { setCancelMode('cancel'); setCancelReason(''); setCancelTarget(v) }}>Cancel</Button>
                            )}
                            {statusOf(v) === 'posted' && (
                              <Button variant="danger" size="sm" icon={<RotateCcw size={12}/>}
                                onClick={() => { setCancelMode('reverse'); setCancelReason(''); setCancelTarget(v) }}>Reverse</Button>
                            )}
                            {statusOf(v) === 'posted' && canEditPosted && (
                              <Button variant="secondary" size="sm" icon={<Pencil size={12}/>}
                                onClick={() => setPasswordTarget(v)}>Edit</Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  : <tr><td colSpan={8}><Empty message="No vouchers found"/></td></tr>
              }
            </tbody>
          </table>
        </div>
        <Pagination page={page} total={total} limit={LIMIT} onChange={setPage} />
      </div>

      {/* Cancel a draft voucher — reason required (the server rejects a cancel without one) */}
      <Modal open={!!cancelTarget} onClose={() => { if (!cancelling) setCancelTarget(null) }}
        title={cancelTarget ? `${cancelMode === 'reverse' ? 'Reverse' : 'Cancel'} Voucher — ${cancelTarget.voucher_no}` : ''} size="sm">
        {cancelTarget && (
          <div>
            <p className="text-sm text-[var(--text-3)] mb-3">
              {statusOf(cancelTarget) === 'posted'
                ? <>{cancelMode === 'reverse' ? 'This voucher will be' : 'This voucher is posted, so it is cancelled by'} <b>reversing</b> it: a reversing entry is posted and the original is kept and marked reversed. Nothing is deleted.</>
                : <>This draft voucher will be marked <b>cancelled</b>. It has not been posted, so no accounting entries change.</>}
            </p>
            <label className="text-xs font-bold uppercase tracking-wide text-[var(--text-4)] block mb-1" htmlFor="voucher-cancel-reason">Reason *</label>
            <textarea id="voucher-cancel-reason" className="erp-input w-full" rows={3} autoFocus value={cancelReason}
              onChange={e => setCancelReason(e.target.value)} placeholder={`Why is this voucher being ${cancelMode === 'reverse' ? 'reversed' : 'cancelled'}?`} />
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="secondary" onClick={() => setCancelTarget(null)} disabled={cancelling}>Keep voucher</Button>
              <Button variant="danger" icon={<XCircle size={13}/>} onClick={cancelVoucher}
                disabled={!cancelReason.trim() || cancelling}>{cancelling ? 'Working…' : cancelMode === 'reverse' ? 'Reverse voucher' : 'Cancel voucher'}</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Voucher detail modal */}
      <Modal open={!!detailTarget} onClose={closeDetail} size="lg"
        title={detail ? `${detail.voucher.voucher_type} — ${detail.voucher.voucher_no}` : detailTarget ? `Voucher — ${detailTarget.voucher_no}` : ''}>
        {!detail ? (
          <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-[var(--text-3)]">
            <Spinner /> Loading voucher…
          </div>
        ) : (
          <div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-4">
              {([
                ['Voucher No', detail.voucher.voucher_no],
                ['Type',       detail.voucher.voucher_type],
                ['Date',       formatDisplayDate(detail.voucher.voucher_date, dateMode)],
                ['Status',     <Badge status={statusOf(detail.voucher)}/>],
                ['Party',      detail.voucher.party_name || '—'],
                ['Narration',  detail.voucher.narration || '—'],
              ] as const).map(([label, value]) => (
                <div key={label} className="bg-[var(--surface-2)] rounded-lg p-3">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-4)] mb-1">{label}</div>
                  <div className="font-semibold text-sm break-words">{value}</div>
                </div>
              ))}
            </div>
            <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-4)] mb-2">Journal Lines</div>
            <div className="table-card">
              {/* .erp-table is 900px wide by default and .table-card clips: let this one fit, and scroll if amounts are very long */}
              <div className="overflow-x-auto">
              <table className="erp-table items-table" style={{ minWidth: 0 }}>
                <thead><tr><th>Account</th><th className="hidden sm:table-cell">Description</th><th className="td-right">Debit</th><th className="td-right">Credit</th></tr></thead>
                <tbody>
                  {detail.lines.map(l => (
                    <tr key={l.id}>
                      <td className="font-medium">
                        {l.account_name || l.account_id}
                        {l.description && <div className="sm:hidden text-xs font-normal text-[var(--text-3)] break-words">{l.description}</div>}
                      </td>
                      <td className="hidden sm:table-cell text-[var(--text-3)] break-words">{l.description || '—'}</td>
                      <td className="td-right text-red-600">{Number(l.debit) > 0 ? fmt(l.debit) : '—'}</td>
                      <td className="td-right text-green-700">{Number(l.credit) > 0 ? fmt(l.credit) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td className="text-right font-bold text-sm pr-3">TOTAL</td>
                    <td className="hidden sm:table-cell" />
                    <td className="td-right font-bold text-red-600">{fmt(sumSide(detail.lines, 'debit'))}</td>
                    <td className="td-right font-bold text-green-700">{fmt(sumSide(detail.lines, 'credit'))}</td>
                  </tr>
                </tfoot>
              </table>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Create voucher modal */}
      <Modal open={modal} onClose={() => setModal(false)} title="Create Voucher" size="xl">
        <VoucherForm onClose={() => { setModal(false); load() }} />
      </Modal>

      {/* Step 1 — password + mandatory reason, before any editing is allowed */}
      <VoucherEditPasswordDialog
        open={!!passwordTarget}
        voucherLabel={passwordTarget?.voucher_no}
        onCancel={() => setPasswordTarget(null)}
        onUnlock={(reason) => {
          if (passwordTarget) setEditTarget({ voucher: passwordTarget, reason })
          setPasswordTarget(null)
        }}
      />

      {/* Step 2 — unlocked edit form, pre-filled with the voucher's current values */}
      <Modal open={!!editTarget} onClose={() => setEditTarget(null)} title={editTarget ? `Edit Voucher — ${editTarget.voucher.voucher_no}` : ''} size="xl">
        {editTarget && (
          <VoucherForm
            editVoucher={editTarget.voucher}
            editReason={editTarget.reason}
            onClose={() => { setEditTarget(null); load() }}
          />
        )}
      </Modal>

      {/* Print preview for an existing voucher row */}
      <PrintPreviewModal
        data={printData}
        open={!!printData}
        onClose={() => setPrintData(null)}
      />
    </div>
  )
}

// ─── Voucher creation / edit form ───────────────────────────────────────────────
function VoucherForm({ onClose, editVoucher, editReason }: { onClose: () => void; editVoucher?: Voucher; editReason?: string }) {
  const { success, error } = useUIStore()
  const [accounts,  setAccounts]  = useState<Account[]>([])
  const [parties,   setParties]   = useState<Party[]>([])
  const [printData, setPrintData] = useState<PrintData | null>(null)
  const isEdit = !!editVoucher

  useEffect(() => {
    accountingAPI.accounts().then(r => setAccounts(r.data.data || [])).catch(() => {})
    partiesAPI.customers({ limit: 500 }).then(r => setParties(r.data.data || [])).catch(() => {})
  }, [])

  const { register, control, handleSubmit, watch, setValue, reset, formState: { isSubmitting } } = useForm({
    defaultValues: {
      voucher_type: editVoucher?.voucher_type || 'JOURNAL',
      voucher_date: editVoucher?.voucher_date?.split('T')[0] || new Date().toISOString().split('T')[0],
      party_id:     editVoucher?.party_id || '',
      narration:    editVoucher?.narration || '',
      lines: editVoucher?.lines?.length
        ? editVoucher.lines.map(l => ({ account_id: l.account_id, description: l.description || '', debit: l.debit || '', credit: l.credit || '' }))
        : [
            { account_id: '', description: '', debit: '', credit: '' },
            { account_id: '', description: '', debit: '', credit: '' },
          ],
    },
  })

  const { fields, append, remove } = useFieldArray({ control, name: 'lines' })
  const lines = watch('lines')

  const totalDr = lines.reduce((s, l) => s + (Number(l.debit)  || 0), 0)
  const totalCr = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0)
  const balanced = Math.abs(totalDr - totalCr) < 0.01

  const fyCheck = useFiscalYearCheck(watch('voucher_date'))   // server is authoritative; this blocks an invalid date early

  const onSubmit = handleSubmit(async (data) => {
    if (fyCheck.blocked) { error('Fiscal year', fyCheck.message || ''); return }
    const validLines = data.lines.filter(l => l.account_id && (Number(l.debit) > 0 || Number(l.credit) > 0))
    if (validLines.length < 2) { error('Need at least 2 lines'); return }
    if (!balanced) { error('Debits must equal credits'); return }
    const preparedLines = validLines.map(l => ({
      account_id: l.account_id,
      description: l.description,
      debit:  Number(l.debit)  || 0,
      credit: Number(l.credit) || 0,
    }))
    try {
      if (isEdit && editVoucher) {
        await accountingAPI.editVoucher(editVoucher.id, {
          reason:       editReason || '',
          voucher_date: data.voucher_date,
          party_id:     data.party_id || null,
          narration:    data.narration,
          lines:        preparedLines,
        })
        success('Voucher updated — journal entries recalculated')
        onClose()
        return
      }
      const res = await accountingAPI.createVoucher({
        voucher_type: data.voucher_type,
        voucher_date: data.voucher_date,
        party_id:     data.party_id || undefined,
        narration:    data.narration,
        lines:        preparedLines,
      })
      const saved = res?.data?.data ?? {}
      const dr    = data.lines.reduce((s: number, l: any) => s + (Number(l.debit) || 0), 0)
      setPrintData({
        voucherNo:   saved.voucher_no || `VCH-${Date.now()}`,
        type:        (data.voucher_type || 'JOURNAL') as any,
        date:        data.voucher_date || new Date().toISOString().split('T')[0],
        narration:   data.narration,
        partyName:   parties.find((p: any) => p.id === data.party_id)?.name,
        netTotal:    dr,
      })
      success('Voucher created')
    } catch (e: any) { error('Failed', e.message) }
  })

  return (
    <>
      <div className="form-grid mb-4">
        <div>
          <label className="text-[11px] font-semibold text-[var(--text-3)] uppercase tracking-wide block mb-1.5">Type</label>
          <select className="erp-input" disabled={isEdit} title={isEdit ? 'Voucher type cannot be changed when editing' : undefined} {...register('voucher_type')}>
            {VOUCHER_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </div>
        <div>
          <label className="text-[11px] font-semibold text-[var(--text-3)] uppercase tracking-wide block mb-1.5">Date</label>
          <DateSystemInput
            className="erp-input"
            valueAD={watch('voucher_date')}
            onChangeAD={(ad) => setValue('voucher_date', ad)}
          />
          <FiscalYearHint check={fyCheck} />
        </div>
        <div>
          <label className="text-[11px] font-semibold text-[var(--text-3)] uppercase tracking-wide block mb-1.5">Party</label>
          <select className="erp-input" {...register('party_id')}>
            <option value="">— No party —</option>
            {parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div>
          <label className="text-[11px] font-semibold text-[var(--text-3)] uppercase tracking-wide block mb-1.5">Narration</label>
          <input className="erp-input" placeholder="Being…" {...register('narration')} />
        </div>
      </div>

      <div className="divider"/>
      <div className="flex items-center justify-between mb-2">
        <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-4)]">Journal Lines</div>
        <Button variant="secondary" size="sm" icon={<Plus size={12}/>}
          onClick={() => append({ account_id: '', description: '', debit: '', credit: '' })}>
          Add line
        </Button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
        <table className="erp-table items-table">
          <thead><tr><th style={{ minWidth: 200 }}>Account</th><th>Description</th><th style={{ width: 110 }} className="td-right">Debit</th><th style={{ width: 110 }} className="td-right">Credit</th><th style={{ width: 36 }}></th></tr></thead>
          <tbody>
            {fields.map((field, i) => (
              <tr key={field.id}>
                <td>
                  <select className="erp-input" style={{ fontSize: 12, padding: '5px 7px' }} {...register(`lines.${i}.account_id`)}>
                    <option value="">Select account…</option>
                    {accounts.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
                  </select>
                </td>
                <td>
                  <input className="erp-input" style={{ fontSize: 12, padding: '5px 7px' }}
                    placeholder="Description…" {...register(`lines.${i}.description`)} />
                </td>
                <td>
                  <input type="number" className="erp-input" style={{ fontSize: 12, padding: '5px 7px', textAlign: 'right' }}
                    placeholder="0.00" {...register(`lines.${i}.debit`)} />
                </td>
                <td>
                  <input type="number" className="erp-input" style={{ fontSize: 12, padding: '5px 7px', textAlign: 'right' }}
                    placeholder="0.00" {...register(`lines.${i}.credit`)} />
                </td>
                <td>
                  <button className="w-6 h-6 flex items-center justify-center text-[var(--text-4)] hover:text-red-500"
                    onClick={() => fields.length > 2 && remove(i)}>
                    <Trash2 size={13}/>
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2} className="text-right font-bold text-xs pr-3 text-[var(--text-3)]">TOTAL</td>
              <td className={`td-right font-bold font-mono ${!balanced ? 'text-red-500' : 'text-green-700'}`}>{fmt(totalDr)}</td>
              <td className={`td-right font-bold font-mono ${!balanced ? 'text-red-500' : 'text-green-700'}`}>{fmt(totalCr)}</td>
              <td/>
            </tr>
          </tfoot>
        </table>
      </div>

      {!balanced && totalDr > 0 && (
        <p className="text-xs text-red-500 mt-2">⚠ Debits ({fmt(totalDr)}) ≠ Credits ({fmt(totalCr)})</p>
      )}

      <div className="flex justify-end gap-2 mt-5 pt-4 border-t border-[var(--border)]">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={isSubmitting} disabled={fyCheck.blocked} onClick={onSubmit}>{isEdit ? 'Save Changes' : 'Create Voucher'}</Button>
      <PrintPreviewModal
        data={printData}
        open={!!printData}
        onClose={() => { setPrintData(null); onClose() }}
        onNextBill={() => { setPrintData(null); reset(); onClose() }}
      />
      </div>
    </>
  )
}

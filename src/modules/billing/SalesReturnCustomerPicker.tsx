/** Searchable customer picker for the Sales Return screens (existing /parties/customers search). */
import { useState, useEffect, useRef } from 'react'
import { Search, X } from 'lucide-react'
import { partiesAPI } from '@/services/api'

export interface CustomerOpt { id: string; name: string; phone?: string; code?: string }

export function CustomerPicker({ value, onChange }: { value: CustomerOpt | null; onChange: (c: CustomerOpt | null) => void }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<CustomerOpt[]>([])
  const [busy, setBusy] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    let live = true
    setBusy(true)
    const t = setTimeout(async () => {
      try {
        const r = await partiesAPI.customers({ search: q || undefined, limit: 20 })
        if (live) setRows((r.data?.data ?? []) as unknown as CustomerOpt[])
      } catch { if (live) setRows([]) } finally { if (live) setBusy(false) }
    }, 250)
    return () => { live = false; clearTimeout(t) }
  }, [q, open])
  useEffect(() => {
    const h = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h)
  }, [])
  if (value) {
    return (
      <div className="flex items-center justify-between gap-2 px-3 h-9 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-sm">
        <span className="truncate font-medium">{value.name}{value.phone ? <span className="text-[var(--text-4)] font-normal"> · {value.phone}</span> : null}</span>
        <button type="button" aria-label="Clear customer" onClick={() => onChange(null)} className="text-[var(--text-4)] hover:text-[var(--text)]"><X size={14} /></button>
      </div>
    )
  }
  return (
    <div ref={wrap} className="relative">
      <div className="relative">
        <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-4)]" />
        <input value={q} onChange={e => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)}
          placeholder="Search customer by name, phone or code…" aria-label="Search customer"
          className="w-full h-9 pl-8 pr-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm outline-none focus:border-brand" />
      </div>
      {open && (
        <div className="absolute z-30 mt-1 w-full max-h-64 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-lg">
          {busy && <div className="px-3 py-2 text-xs text-[var(--text-4)]">Searching…</div>}
          {!busy && rows.length === 0 && <div className="px-3 py-2 text-xs text-[var(--text-4)]">No customers found</div>}
          {rows.map(c => (
            <button key={c.id} type="button" onClick={() => { onChange(c); setOpen(false); setQ('') }}
              className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--surface-3)] flex justify-between gap-2">
              <span className="truncate">{c.name}</span><span className="text-xs text-[var(--text-4)]">{c.phone ?? c.code ?? ''}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

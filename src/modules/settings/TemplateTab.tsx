/**
 * TemplateTab.tsx
 *
 * Invoice template settings panel for SettingsPage.
 * Reads / writes useTemplateStore.
 * Shows a live preview of InvoiceTemplate on the right.
 */

import { useRef, useState, useLayoutEffect } from 'react'
import {
  Eye, RotateCcw, Download, Printer,
  ToggleLeft, ToggleRight, SlidersHorizontal,
} from 'lucide-react'
import useTemplateStore, { type TemplateConfig, type DocKind } from '@/store/templateStore'
import InvoicePaper, { tplSizeToPrintSize, resolvePrintData, salesPreviewCardWidth } from '@/components/print/InvoicePaper'
import { usePrintResponsive } from '@/components/print/usePrintResponsive'
import useAuthStore from '@/store/authStore'
import { usePrint } from '@/components/print/usePrint'
import { DOC_KINDS, DOC_PROFILES, LAYOUT_LABELS, layoutSupport, resolveDocTitle } from '@/components/print/documentProfile'
import { DEMO_BY_KIND, DEMO_SALE } from './demoPrintData'

/* ── Demo print data for live preview ──────────────────────────────────── */
// One realistic sample per document type (Sales / Purchase / Sales Return / Purchase Return), built by the same functions the
// real pages use — see demoPrintData.ts. DEMO_PRINT_DATA stays exported as the Sales sample.
export const DEMO_PRINT_DATA = DEMO_SALE
export { DEMO_BY_KIND }

/* ── Fit-to-width preview ──────────────────────────────────────────────────
 * The invoice is laid out at EXACTLY the width the Sales print modal gives it on this screen (salesPreviewCardWidth), so
 * columns wrap and align the same as on the Sales page, and is then scaled with a CSS transform to the width this pane
 * actually has (never scaled up). The transform sits above the invoice node, so printing — which clones only the invoice
 * element — is unaffected. `boxH` keeps the layout height in step with the scaled paper (transforms do not affect layout). */
const MIN_SCALE = 0.4
function useFitScale(naturalW: number) {
  const hostRef  = useRef<HTMLDivElement>(null)
  const paperRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  const [boxH, setBoxH]   = useState<number | null>(null)

  useLayoutEffect(() => {
    const host = hostRef.current, paper = paperRef.current
    if (!host || !paper || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const cs = getComputedStyle(host)
      const avail = host.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0')
      if (avail > 0) setScale(Math.max(MIN_SCALE, Math.min(1, avail / naturalW)))
      setBoxH(paper.offsetHeight)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(host); ro.observe(paper)
    return () => ro.disconnect()
  }, [naturalW])

  return { hostRef, paperRef, scale, boxH }
}

/* ── Toggle row ─────────────────────────────────────────────────────────── */
function ToggleRow({
  label, value, onChange, description,
}: {
  label: string; value: boolean; onChange: (v: boolean) => void; description?: string
}) {
  return (
    <div
      className="tpl-toggle-row"
      onClick={() => onChange(!value)}
      role="checkbox"
      aria-checked={value}
      tabIndex={0}
      onKeyDown={e => e.key === ' ' && onChange(!value)}
    >
      <div className="tpl-toggle-info">
        <span className="tpl-toggle-label">{label}</span>
        {description && <span className="tpl-toggle-desc">{description}</span>}
      </div>
      <div className={`tpl-toggle-icon ${value ? 'tpl-toggle-icon--on' : ''}`}>
        {value
          ? <ToggleRight size={22} />
          : <ToggleLeft size={22}  />
        }
      </div>
    </div>
  )
}

/* ── Section header ─────────────────────────────────────────────────────── */
function SectionHead({ children }: { children: React.ReactNode }) {
  return (
    <div className="tpl-section-head">{children}</div>
  )
}

/* ── Main component ─────────────────────────────────────────────────────── */
export default function TemplateTab() {
  const { activeTemplate: tpl, setTemplate, resetTemplate } = useTemplateStore()
  const printRef = useRef<HTMLDivElement>(null)
  const { print } = usePrint()
  // Narrow layouts show ONE pane at a time (Settings | Preview); wide layouts show both and ignore this.
  const [view, setView] = useState<'settings' | 'preview'>('settings')
  const company = useAuthStore(s => s.company)
  const { width: viewportW, isMobile } = usePrintResponsive()
  // Which document the live preview (and Test Print) shows. The template settings are shared by all four; this only picks the sample.
  const [previewKind, setPreviewKind] = useState<DocKind>('SALE')
  const demo = DEMO_BY_KIND[previewKind]
  const printSize = tplSizeToPrintSize(tpl.paperSize)
  const naturalW  = Math.round(salesPreviewCardWidth(printSize, viewportW))
  const { hostRef, paperRef, scale, boxH } = useFitScale(naturalW)
  // Same data shape + company merge the print modal applies on the Sales page
  const previewData = resolvePrintData(demo, company)

  function set<K extends keyof TemplateConfig>(key: K, val: TemplateConfig[K]) {
    setTemplate({ [key]: val })
  }

  /** Sets ONE document's title; the other documents' titles are left exactly as they were. */
  function setDocTitle(kind: DocKind, value: string) {
    setTemplate({ docTitles: { ...(tpl.docTitles || {}), [kind]: value } })
  }

  function handleTestPrint() {
    if (!printRef.current) return
    print(printRef, {
      size:      printSize,
      copies:    tpl.copies || 1,
      voucherNo: demo.voucherNo,
      type:      demo.type,
      date:      demo.date,
      amount:    demo.netTotal,
      marginMM:  tpl.marginMM,
      duplicateLabel: tpl.duplicateLabel,
    })
  }

  return (
    <div className="tpl-host" data-view={view}>
    <div className="tpl-layout">

      {/* ── Left panel: controls ─────────────────────────────────────── */}
      <div className="tpl-controls">

        {/* Toolbar */}
        <div className="tpl-toolbar">
          <h2 className="tpl-heading">Invoice Template</h2>
          <div className="tpl-toolbar-actions" style={{ display: 'flex', gap: 8 }}>
            <button className="tpl-btn tpl-btn--ghost" onClick={resetTemplate} title="Reset to defaults">
              <RotateCcw size={13} /> Reset
            </button>
            <button className="tpl-btn tpl-btn--primary" onClick={handleTestPrint}>
              <Printer size={13} /> Test Print
            </button>
          </div>
        </div>

        {/* Only visible when the layout is stacked (see globals.css, .tpl-host container query) */}
        <div className="tpl-tabs" role="tablist" aria-label="Template editor view">
          <button type="button" role="tab" aria-selected={view === 'settings'}
            className={`tpl-tab ${view === 'settings' ? 'tpl-tab--active' : ''}`} onClick={() => setView('settings')}>
            <SlidersHorizontal size={14} /> Settings
          </button>
          <button type="button" role="tab" aria-selected={view === 'preview'}
            className={`tpl-tab ${view === 'preview' ? 'tpl-tab--active' : ''}`} onClick={() => setView('preview')}>
            <Eye size={14} /> Preview
          </button>
        </div>

        <div className="tpl-scroll">

          {/* ── Header section ─────────────────────────────────────────── */}
          <SectionHead>Company Header</SectionHead>
          <div className="tpl-group">
            <ToggleRow label="Company Logo"    value={tpl.showLogo}        onChange={v => set('showLogo', v)} description="Shown when the company has a logo" />
            <ToggleRow label="Company Name"    value={tpl.showCompanyName} onChange={v => set('showCompanyName', v)} />
            <ToggleRow label="Address"         value={tpl.showAddress}     onChange={v => set('showAddress', v)} />
            <ToggleRow label="Phone Number"    value={tpl.showPhone}       onChange={v => set('showPhone', v)} />
            <ToggleRow label="PAN / VAT No"    value={tpl.showPAN}         onChange={v => set('showPAN', v)} />
          </div>

          {/* ── Document ───────────────────────────────────────────────── */}
          <SectionHead>Document</SectionHead>
          <div className="tpl-group">
            <div className="tpl-field">
              <label className="tpl-label">Document Titles</label>
              {DOC_KINDS.map(k => (
                <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <span className="tpl-hint" style={{ width: 112, flexShrink: 0, margin: 0 }}>{DOC_PROFILES[k].label}</span>
                  <input
                    className="erp-input"
                    aria-label={`${DOC_PROFILES[k].label} title`}
                    value={tpl.docTitles?.[k] ?? ''}
                    placeholder={DOC_PROFILES[k].defaultTitle}
                    onChange={e => setDocTitle(k, e.target.value)}
                  />
                </div>
              ))}
              <p className="tpl-hint">Each document keeps its own title: leave a field blank to use its default (shown in grey). Changing one never changes another.</p>
            </div>
            <ToggleRow label="Show Bikram Sambat Date" value={tpl.showDateBS} onChange={v => set('showDateBS', v)} description="Displays BS date alongside AD date" />
          </div>

          {/* ── Columns ────────────────────────────────────────────────── */}
          <SectionHead>Invoice Columns</SectionHead>
          <div className="tpl-group">
            <ToggleRow label="Batch Number"    value={tpl.showBatch}  onChange={v => set('showBatch', v)}  description="Show batch number column" />
            <ToggleRow label="Expiry Date"     value={tpl.showExpiry} onChange={v => set('showExpiry', v)} description="Show expiry date column" />
            <ToggleRow label="Bonus Column"    value={tpl.showBonus}  onChange={v => set('showBonus', v)}  description="Show free/bonus quantity column" />
            <ToggleRow label="CC % / Amount"   value={tpl.showCC}     onChange={v => set('showCC', v)}     description="Show credit charge columns" />
          </div>

          {/* ── Footer ─────────────────────────────────────────────────── */}
          <SectionHead>Footer</SectionHead>
          <div className="tpl-group">
            <ToggleRow label="Notes / Narration"  value={tpl.showNotes}     onChange={v => set('showNotes', v)} />
            <ToggleRow label="Signature Lines"    value={tpl.showSignature} onChange={v => set('showSignature', v)} description="Prepared By / Checked By / Authorised By" />
            <ToggleRow label="Thank You Message"  value={tpl.showThankYou}  onChange={v => set('showThankYou', v)} />
            {tpl.showThankYou && (
              <div className="tpl-field" style={{ marginTop: 4 }}>
                <label className="tpl-label">Thank You Text</label>
                <input
                  className="erp-input"
                  value={tpl.thankYouMessage}
                  onChange={e => set('thankYouMessage', e.target.value)}
                  placeholder="Thank you for your business!"
                />
              </div>
            )}
          </div>

          {/* ── Style ──────────────────────────────────────────────────── */}
          <SectionHead>Style</SectionHead>
          <div className="tpl-group">

            {/* Font size */}
            <div className="tpl-field">
              <label className="tpl-label">Font Size</label>
              <div className="tpl-radio-group">
                {(['small', 'medium', 'large'] as const).map(sz => (
                  <button
                    key={sz}
                    type="button"
                    className={`tpl-radio-btn ${tpl.fontSize === sz ? 'tpl-radio-btn--active' : ''}`}
                    onClick={() => set('fontSize', sz)}
                  >
                    {sz.charAt(0).toUpperCase() + sz.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            {/* Invoice layout */}
            <div className="tpl-field">
              <label className="tpl-label">Invoice Layout</label>
              <div className="tpl-radio-group">
                {(Object.keys(LAYOUT_LABELS) as (keyof typeof LAYOUT_LABELS)[]).map(v => {
                  const sup = layoutSupport(v, previewKind, printSize)
                  return (
                    <button
                      key={v}
                      type="button"
                      disabled={!sup.ok}
                      title={sup.ok ? undefined : sup.reason}
                      aria-disabled={!sup.ok}
                      style={sup.ok ? undefined : { opacity: 0.45, cursor: 'not-allowed' }}
                      className={`tpl-radio-btn ${(tpl.layout || 'standard') === v ? 'tpl-radio-btn--active' : ''}`}
                      onClick={() => set('layout', v)}
                    >
                      {LAYOUT_LABELS[v]}
                    </button>
                  )
                })}
              </div>
              {(() => {
                const chosen = layoutSupport(tpl.layout, previewKind, printSize)
                return !chosen.ok && <p className="tpl-hint" role="status" style={{ color: '#b45309' }}>{chosen.reason}</p>
              })()}
              <p className="tpl-hint">The chosen layout is used for Sales, Purchase, Sales Return and Purchase Return (headings, party and reference labels, columns and totals adapt to each document). Advanced layouts are A4 only — a layout that cannot be used is greyed out and the reason shown. Pharma, Distributor and Manufacturer keep their reference black styling; Primary Colour applies to the Standard and Commercial layouts.</p>
            </div>

            {/* Paper size */}
            <div className="tpl-field">
              <label className="tpl-label">Default Paper Size</label>
              <div className="tpl-radio-group">
                {([
                  { v: 'A4',     l: 'A4' },
                  { v: 'thermal',l: 'Thermal 80mm' },
                  { v: 'A5',     l: 'A5' },
                ] as const).map(({ v, l }) => (
                  <button
                    key={v}
                    type="button"
                    className={`tpl-radio-btn ${tpl.paperSize === v ? 'tpl-radio-btn--active' : ''}`}
                    onClick={() => set('paperSize', v)}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>

            {/* Accent colour */}
            <div className="tpl-field">
              <label className="tpl-label">Accent Colour</label>
              <div className="tpl-color-row">
                <input
                  type="color"
                  className="tpl-color-picker"
                  value={tpl.primaryColor}
                  onChange={e => set('primaryColor', e.target.value)}
                />
                <span className="tpl-color-val">{tpl.primaryColor}</span>
                <div className="tpl-color-presets">
                  {['#1d4ed8','#16a34a','#dc2626','#7c3aed','#0891b2','#d97706','#000000'].map(c => (
                    <button
                      key={c}
                      type="button"
                      className={`tpl-color-swatch ${tpl.primaryColor === c ? 'tpl-color-swatch--active' : ''}`}
                      style={{ background: c }}
                      onClick={() => set('primaryColor', c)}
                      title={c}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* ── Printing ───────────────────────────────────────────────── */}
          <SectionHead>Printing</SectionHead>
          <div className="tpl-group">
            <div className="tpl-field">
              <label className="tpl-label">Copies per Print</label>
              <input
                type="number" min={1} max={5}
                className="erp-input"
                value={tpl.copies}
                onChange={e => set('copies', Math.max(1, Math.min(5, Number(e.target.value) || 1)))}
              />
              <p className="tpl-hint">Copies after the first are watermarked with the duplicate label below.</p>
            </div>
            <div className="tpl-field">
              <label className="tpl-label">Duplicate Copy Label</label>
              <input
                className="erp-input"
                value={tpl.duplicateLabel}
                placeholder="DUPLICATE"
                onChange={e => set('duplicateLabel', e.target.value || 'DUPLICATE')}
              />
            </div>
            <div className="tpl-field">
              <label className="tpl-label">Page Margin (mm)</label>
              <input
                type="number" min={0} max={30}
                className="erp-input"
                value={tpl.marginMM}
                onChange={e => set('marginMM', Math.max(0, Math.min(30, Number(e.target.value) || 0)))}
              />
            </div>
            <div className="tpl-field">
              <label className="tpl-label">Invoice Footer Text</label>
              <textarea
                className="erp-input"
                rows={3}
                value={tpl.footerText}
                placeholder="e.g. Goods once sold will not be taken back"
                onChange={e => set('footerText', e.target.value)}
              />
              <p className="tpl-hint">Printed below the thank-you message, on every copy (one line per row — the Pharma layout prints each line in its terms block).</p>
            </div>
          </div>

        </div>{/* tpl-scroll */}
      </div>{/* tpl-controls */}

      {/* ── Right panel: live preview ────────────────────────────────── */}
      <div className="tpl-preview-panel">
        <div className="tpl-preview-header">
          <Eye size={14} className="text-brand" />
          Live Preview
          <span className="tpl-preview-badge">Updates instantly</span>
        </div>
        <div className="tpl-radio-group" role="tablist" aria-label="Preview document type" style={{ padding: '8px 12px 0', flexWrap: 'wrap' }}>
          {DOC_KINDS.map(k => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={previewKind === k}
              className={`tpl-radio-btn ${previewKind === k ? 'tpl-radio-btn--active' : ''}`}
              onClick={() => setPreviewKind(k)}
              title={`Preview a ${DOC_PROFILES[k].label} document (${resolveDocTitle(tpl, k)})`}
            >
              {DOC_PROFILES[k].label}
            </button>
          ))}
        </div>
        <div className="tpl-preview-scroll" ref={hostRef}>
          <div className="tpl-preview-sizer"
            style={{ width: naturalW * scale, height: boxH != null ? boxH * scale : undefined }}>
            <div className="tpl-preview-paper" ref={paperRef} style={{ width: naturalW, transform: `scale(${scale})` }}>
              <InvoicePaper ref={printRef} data={previewData} size={printSize} tpl={tpl} isMobile={isMobile} width={naturalW} />
            </div>
          </div>
        </div>
      </div>

    </div>
    </div>
  )
}

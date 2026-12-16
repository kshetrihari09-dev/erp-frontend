import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { STORAGE_KEYS } from '@/constants'

/** The four transaction documents that share the printing pipeline. */
export type DocKind = 'SALE' | 'PURCHASE' | 'SALE_RETURN' | 'PURCHASE_RETURN'
export type TemplateLayout = 'standard' | 'pharma' | 'boxed' | 'soldto' | 'commercial'

export interface TemplateConfig {
  // Header
  showLogo:        boolean
  showCompanyName: boolean
  showAddress:     boolean
  showPhone:       boolean
  showPAN:         boolean
  // Document
  /** Per-document title overrides (Settings → Printing → Document Titles). A missing / blank entry means "use that
   *  document's own default" (TAX INVOICE, PURCHASE BILL, SALES RETURN NOTE, PURCHASE RETURN NOTE) — one document's
   *  title never affects another. Replaces the old single global `docTitle`, which overrode every document type. */
  docTitles:       Partial<Record<DocKind, string>>
  showDateBS:      boolean
  // Columns
  showBatch:       boolean
  showExpiry:      boolean
  showBonus:       boolean
  showCC:          boolean
  // Footer
  showNotes:       boolean
  showSignature:   boolean
  showThankYou:    boolean
  thankYouMessage: string 
  // Style
  /** Which invoice layout prints: 'standard' (original) or one of the advanced A4 layouts. Which layouts a given
   *  document / paper size can use is decided in components/print/documentProfile.ts (layoutSupport). */
  layout:          TemplateLayout
  fontSize:        'small' | 'medium' | 'large'
  primaryColor:    string
  paperSize:       'A4' | 'thermal' | 'A5'
  // Printing (Settings → Printing)
  copies:          number          // how many copies usePrint() prints per click
  marginMM:        number          // page margin in millimeters
  footerText:      string          // small print line at the very bottom (separate from thankYouMessage)
  duplicateLabel:  string          // label shown on copies after the first (was hardcoded 'DUPLICATE')
}

export const DEFAULT_TPL: TemplateConfig = {
  showLogo:        true,
  showCompanyName: true,
  showAddress:     true,
  showPhone:       true,
  showPAN:         true,
  docTitles:       {},
  showDateBS:      true,
  showBatch:       true,
  showExpiry:      true,
  showBonus:       true,
  showCC:          true,
  showNotes:       true,
  showSignature:   true,
  showThankYou:    true,
  thankYouMessage: 'Thank you for your business!',
  layout:          'standard',
  fontSize:        'medium',
  primaryColor:    '#1d4ed8',
  paperSize:       'A4',
  copies:          1,
  marginMM:        10,
  footerText:      '',
  duplicateLabel:  'DUPLICATE',
}

const DOC_KINDS: DocKind[] = ['SALE', 'PURCHASE', 'SALE_RETURN', 'PURCHASE_RETURN']

/**
 * Upgrades a persisted template saved before per-document titles existed. The old single `docTitle` was applied to every
 * document: its default value 'INVOICE' (and blank) meant "no custom title", so it is dropped — each document then prints
 * its own default. A genuinely customised old title is kept for Sales only (where it was most visibly used) rather than
 * leaking onto purchases and returns.
 */
export function migrateTemplate(saved: any): Partial<TemplateConfig> {
  if (!saved || typeof saved !== 'object') return {}
  const { docTitle, ...rest } = saved
  const titles: Partial<Record<DocKind, string>> = {}
  if (rest.docTitles && typeof rest.docTitles === 'object') {
    for (const k of DOC_KINDS) {
      const v = rest.docTitles[k]
      if (typeof v === 'string' && v.trim()) titles[k] = v
    }
  } else if (typeof docTitle === 'string' && docTitle.trim() && docTitle.trim().toUpperCase() !== 'INVOICE') {
    titles.SALE = docTitle.trim()
  }
  return { ...rest, docTitles: titles }
}

interface TemplateState {
  activeTemplate: TemplateConfig
  setTemplate: (t: Partial<TemplateConfig>) => void
  resetTemplate: () => void
}

const useTemplateStore = create<TemplateState>()(
  persist(
    (set) => ({
      activeTemplate: DEFAULT_TPL,
      setTemplate: (t) =>
        set((s) => ({ activeTemplate: { ...s.activeTemplate, ...t } })),
      resetTemplate: () => set({ activeTemplate: DEFAULT_TPL }),
    }),
    {
      name: STORAGE_KEYS.TEMPLATE,
      merge: (persisted, current) => ({
        ...current,
        ...(persisted as Partial<TemplateState>),
        activeTemplate: { ...current.activeTemplate, ...migrateTemplate((persisted as any)?.activeTemplate) },
      }),
    }
  )
)

export default useTemplateStore

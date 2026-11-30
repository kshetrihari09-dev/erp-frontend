/**
 * PrintLabelLine — the tiny "ORIGINAL" / "COPY OF ORIGINAL - n" text at the top-right INSIDE an invoice layout.
 * Each layout renders it as the first line of its own root, so it is part of the invoice itself (inside the
 * commercial layout's border, and in the node that print / PDF clone). Renders nothing when there is no label,
 * so documents without one are byte-for-byte unchanged. `data-print-label` lets usePrint number each physical copy.
 */
import type { CSSProperties } from 'react'

export const printLabelStyle = (isA4: boolean): CSSProperties => ({
  textAlign: 'right', margin: isA4 ? '0 0 2px' : '0 0 1px', color: '#000', fontFamily: "'Segoe UI', Arial, sans-serif",
  fontWeight: 700, letterSpacing: '0.4px', fontSize: isA4 ? '9px' : '8px', lineHeight: 1.3, textTransform: 'uppercase',
})

export default function PrintLabelLine({ label, isA4 = true, style }: { label?: string; isA4?: boolean; style?: CSSProperties }) {
  if (!label) return null
  return <div data-print-label style={{ ...printLabelStyle(isA4), ...style }}>{label}</div>
}

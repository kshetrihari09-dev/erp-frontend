import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// jsdom has no layout/painting, so this pins the wiring: the card carries the class and the scoped rule exists.
describe('Trial Balance date-range popup stacking', () => {
  const css = readFileSync(resolve(__dirname, '../../../styles/globals.css'), 'utf8')
  const tsx = readFileSync(resolve(__dirname, './TrialBalTab.tsx'), 'utf8')

  it('lifts only the Trial Balance filter card while the popup is open', () => {
    expect(tsx).toContain('className="acc-tb-filter-card"')
    expect(css).toMatch(/\.acc-tb-filter-card:has\(\.dr-pop\)\s*\{\s*position:\s*relative;\s*z-index:\s*10;/)
    expect(css).toMatch(/^\.dr-pop \{ position: absolute; z-index: var\(--z-dropdown\);/m)   // shared popup unchanged
  })
})

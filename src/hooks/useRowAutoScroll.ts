/**
 * useRowAutoScroll — keeps the row the user just picked inside the invoice items container (Sales page, desktop/laptop only).
 *
 * WHEN IT SCROLLS  — only on an explicit selection, never on any other change to `rows`:
 *   • a row gets a product it did not have (picked from search, the Product History window, a batch/product dropdown,
 *     or a barcode scan that adds a new row at the bottom);
 *   • a scan re-selects a product that is already on the invoice (the page flashes that row: `flashRowId`).
 *   Editing Qty / Rate / Bonus / C.C %, deleting a row, or typing in the blank row change `rows` but not the product,
 *   so they never scroll anything.
 *
 * HOW  — only the items container scrolls (container.scrollTo; never scrollIntoView, which would also drag the browser
 *   window and every ancestor along). It scrolls just far enough to show the whole row, smoothly, and not at all when
 *   the row is already fully visible, so a user's own scrolling is never fought. The sticky header is accounted for.
 *   The new row is revealed together with the blank "next item" row below it whenever both fit.
 *
 * WHERE  — enabled only at the application's desktop/laptop layout: ≥ 1200px, the point where the Sales "genuine tablet
 *   layout" (768–1199px, see globals.css) ends. Phones (≤767px) and tablets keep exactly their old behaviour. The
 *   breakpoint is tracked with matchMedia, so resizing a window across it switches the feature on/off live.
 *
 * ASYNC / DYNAMIC ROWS — the scroll is applied after the commit that rendered the row (layout effect + one animation
 *   frame). If the row's element is not in the DOM yet, a MutationObserver waits (≤ 1.5 s) for it. Observer, timer and
 *   frame are released on every new selection and on unmount. No React state is set here, so it never re-renders anything.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

/** First width of the desktop/laptop layout; narrower is the tablet (768–1199px) or phone (≤767px) layout. */
export const DESKTOP_MIN_WIDTH_PX = 1200

/** Live `(min-width: 1200px)`. False where matchMedia is unavailable (nothing is ever auto-scrolled there). */
export function useIsDesktopLayout(minWidth: number = DESKTOP_MIN_WIDTH_PX): boolean {
  const query = `(min-width: ${minWidth}px)`
  const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches
  const [matches, setMatches] = useState(read)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia(query)
    const onChange = () => setMatches(mql.matches)
    onChange()
    if (mql.addEventListener) mql.addEventListener('change', onChange); else mql.addListener(onChange)
    return () => { if (mql.removeEventListener) mql.removeEventListener('change', onChange); else mql.removeListener(onChange) }
  }, [query])
  return matches
}

/**
 * Scrolls `container` (and only it) so `row` is fully visible below its sticky header. If `extendTo` (the next row)
 * also fits together with `row`, it is revealed too. Returns true when a scroll was started, false when the row was
 * already fully visible or the container has nothing to scroll.
 */
export function revealRowInContainer(
  container: HTMLElement, row: HTMLElement,
  opts: { padding?: number; extendTo?: HTMLElement | null; behavior?: ScrollBehavior } = {},
): boolean {
  if (container.scrollHeight <= container.clientHeight + 1) return false
  const pad = opts.padding ?? 4
  const c = container.getBoundingClientRect()
  const headerH = container.querySelector('thead')?.getBoundingClientRect().height ?? 0     // sticky: covers the top of the viewport
  const viewTop = c.top + container.clientTop + headerH
  const viewBottom = c.top + container.clientTop + container.clientHeight                    // excludes a horizontal scrollbar
  const r = row.getBoundingClientRect()
  const top = r.top
  let bottom = r.bottom
  if (opts.extendTo) {
    const e = opts.extendTo.getBoundingClientRect()
    if (e.bottom - r.top <= viewBottom - viewTop - pad) bottom = e.bottom
  }
  let delta = 0
  if (top < viewTop - 0.5) delta = top - viewTop - pad                                       // hidden above (or under the header)
  else if (bottom > viewBottom + 0.5) delta = bottom - viewBottom + pad                      // hidden below
  if (delta === 0) return false
  container.scrollTo({ top: Math.max(0, container.scrollTop + delta), behavior: opts.behavior ?? 'smooth' })
  return true
}

interface RowLike { _id: number; product_id: string }

export function useRowAutoScroll(opts: {
  enabled: boolean
  containerRef: RefObject<HTMLElement>
  rows: RowLike[]
  flashRowId?: number
}) {
  const { enabled, containerRef, rows, flashRowId } = opts
  const desktop = useIsDesktopLayout()
  const active = enabled && desktop

  const prev = useRef<{ products: Map<number, string>; flash?: number } | null>(null)
  const cancel = useRef<(() => void) | null>(null)

  // Runs after the commit that rendered `rows`, so the row element exists (or is about to — see waitForRow below).
  useLayoutEffect(() => {
    const products = new Map(rows.map(r => [r._id, r.product_id || '']))
    const before = prev.current
    prev.current = { products, flash: flashRowId }
    if (!active || !before) return                       // first render, or not a desktop layout: only remember the state

    let target: number | undefined
    for (const r of rows) if (r.product_id && before.products.get(r._id) !== r.product_id) target = r._id   // new / changed product
    if (flashRowId != null && flashRowId !== before.flash) target = flashRowId                            // existing product re-selected
    if (target == null) return

    cancel.current?.()                                   // a newer selection replaces any pending one — never two at once
    cancel.current = scheduleReveal(containerRef, target)
  }, [rows, flashRowId, active, containerRef])

  // Leaving the desktop layout, or unmounting: release anything still pending.
  useEffect(() => { if (!active) { cancel.current?.(); cancel.current = null } }, [active])
  useEffect(() => () => { cancel.current?.(); cancel.current = null }, [])
}

/** One animation frame after the commit, reveal the row — waiting for its element if it is not rendered yet. */
function scheduleReveal(containerRef: RefObject<HTMLElement>, rowId: number): () => void {
  let frame = 0, observer: MutationObserver | null = null, timer: ReturnType<typeof setTimeout> | null = null, done = false
  const stop = () => {
    done = true
    if (frame) cancelAnimationFrame(frame)
    observer?.disconnect(); observer = null
    if (timer) { clearTimeout(timer); timer = null }
  }
  const tryReveal = (): boolean => {
    const container = containerRef.current
    if (!container) return true                          // table unmounted: nothing left to do
    const row = container.querySelector<HTMLElement>(`tr[data-row-id="${rowId}"]`)
    if (!row) return false
    const next = row.nextElementSibling as HTMLElement | null
    revealRowInContainer(container, row, { extendTo: next && next.tagName === 'TR' ? next : null })
    return true
  }
  frame = requestAnimationFrame(() => {
    frame = 0
    if (done) return
    if (tryReveal()) { stop(); return }
    const container = containerRef.current
    if (!container) { stop(); return }
    observer = new MutationObserver(() => { if (!done && tryReveal()) stop() })     // row rendered a moment later (async loading)
    observer.observe(container, { childList: true, subtree: true })
    timer = setTimeout(stop, 1500)
  })
  return stop
}

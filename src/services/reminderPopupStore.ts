/**
 * reminderPopupStore.ts — the "once per weekend" memory behind the reminder popup.
 *
 * Rules (all in the USER'S LOCAL time zone — local Date getters, never UTC):
 *   • A reminder popup may only appear on Saturday or Sunday.
 *   • A given reminder may appear at most once per weekend. The weekend is identified by its Saturday's local date
 *     ("2026-12-05" covers Sat 12-05 and Sun 12-06); the next Saturday starts a new weekend and the slate is clean.
 *   • "Shown" is recorded the moment a popup is claimed for display — not when it is dismissed — so a refresh,
 *     a restart, navigating around, or a second browser tab can never show the same reminder again that weekend.
 *
 * Why this lives outside the component: the old dedupe set was React state/refs, which are wiped by every refresh,
 * logout/login and remount — while the backend keeps the notification unread until someone clicks it — so every
 * unread reminder came back, all at once, each time. Persistence has to outlive the component.
 *
 * Storage: localStorage, one small record per user+company (a few ids per weekend; older weekends are dropped the
 * moment a new one starts). If storage is unavailable (private mode / quota) an in-memory copy keeps the rules working
 * for the session. Claims go through the Web Locks API when the browser has it, so two tabs deciding at the same
 * instant cannot both win; without it the read-modify-write is still near-instant and tabs also listen for `storage`
 * events to drop what another tab already took.
 */

const KEY_PREFIX = 'zerthix:reminder-popups:v1:'
const LOCK_NAME = 'zerthix-reminder-popup-claim'

interface State { weekend: string; shown: Record<string, number> }

const memory = new Map<string, State>()          // fallback when localStorage is unavailable

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** True on local Saturday or Sunday. */
export function isWeekend(now: Date = new Date()): boolean {
  const day = now.getDay()
  return day === 6 || day === 0
}

/** Local date of the Saturday that starts this weekend ("YYYY-MM-DD"), or null on Monday–Friday. */
export function weekendKeyOf(now: Date = new Date()): string | null {
  const day = now.getDay()
  if (day === 6) return ymd(now)
  if (day === 0) return ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))   // Sunday → the Saturday before
  return null
}

function read(scope: string): State | null {
  try {
    const raw = localStorage.getItem(KEY_PREFIX + scope)
    if (raw) {
      const s = JSON.parse(raw)
      if (s && typeof s.weekend === 'string' && s.shown && typeof s.shown === 'object') return s as State
    }
    return null
  } catch {
    return memory.get(scope) ?? null
  }
}

function write(scope: string, state: State) {
  memory.set(scope, state)
  try { localStorage.setItem(KEY_PREFIX + scope, JSON.stringify(state)) } catch { /* memory copy keeps working */ }
}

/** Current weekend's record, started fresh when the stored one belongs to an earlier weekend. */
function stateFor(scope: string, weekend: string): State {
  const s = read(scope)
  return s && s.weekend === weekend ? s : { weekend, shown: {} }
}

/** Has this reminder already been shown during the current weekend? (false on weekdays: nothing is eligible then.) */
export function hasShownThisWeekend(scope: string, key: string, now: Date = new Date()): boolean {
  const wk = weekendKeyOf(now)
  if (!wk) return false
  return key in stateFor(scope, wk).shown
}

async function withLock<T>(fn: () => T): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? (navigator as any).locks : undefined
  if (locks?.request) return locks.request(LOCK_NAME, async () => fn())
  return fn()
}

/**
 * Claim the right to show this reminder now. Resolves true for exactly one caller per reminder per weekend
 * (across every tab of this browser); false on a weekday or when it was already shown this weekend.
 */
export function claimWeekendDisplay(scope: string, key: string, now: Date = new Date()): Promise<boolean> {
  const wk = weekendKeyOf(now)
  if (!wk) return Promise.resolve(false)
  return withLock(() => {
    const s = stateFor(scope, wk)
    if (key in s.shown) return false
    write(scope, { weekend: wk, shown: { ...s.shown, [key]: now.getTime() } })
    return true
  })
}

/** Give a claim back (the popup was claimed but the component went away before it could be displayed). */
export function releaseWeekendClaim(scope: string, key: string, now: Date = new Date()): Promise<void> {
  const wk = weekendKeyOf(now)
  if (!wk) return Promise.resolve()
  return withLock(() => {
    const s = stateFor(scope, wk)
    if (!(key in s.shown)) return
    const { [key]: _gone, ...rest } = s.shown
    write(scope, { weekend: wk, shown: rest })
  })
}

/** Calls `cb` when ANOTHER tab changes the record for this scope (the `storage` event never fires in the tab that wrote). */
export function onClaimsChanged(scope: string, cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const handler = (e: StorageEvent) => { if (e.key === KEY_PREFIX + scope || e.key === null) cb() }
  window.addEventListener('storage', handler)
  return () => window.removeEventListener('storage', handler)
}

/** Test helper: forget the in-memory fallback. */
export function __resetReminderPopupMemory() { memory.clear() }

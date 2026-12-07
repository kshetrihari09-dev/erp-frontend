import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import { weekendKeyOf, isWeekend, claimWeekendDisplay, releaseWeekendClaim, hasShownThisWeekend, __resetReminderPopupMemory } from './reminderPopupStore'

// All dates are built with LOCAL components on purpose: the rules are about the user's own Saturday and Sunday.
const SAT = new Date(2026, 11, 5, 10, 0)     // Sat 5 Dec 2026
const SUN = new Date(2026, 11, 6, 9, 0)      // Sun 6 Dec 2026
const MON = new Date(2026, 11, 7, 9, 0)
const NEXT_SAT = new Date(2026, 11, 12, 10, 0)

beforeEach(() => { localStorage.clear(); __resetReminderPopupMemory() })
afterEach(() => { vi.restoreAllMocks(); delete (navigator as any).locks })

describe('weekend definition (local time)', () => {
  test('Saturday and Sunday are the weekend; Monday–Friday are not', () => {
    expect(SAT.getDay()).toBe(6); expect(SUN.getDay()).toBe(0)
    expect(isWeekend(SAT)).toBe(true); expect(isWeekend(SUN)).toBe(true)
    for (const d of [7, 8, 9, 10, 11]) expect(isWeekend(new Date(2026, 11, d, 12))).toBe(false)     // Mon..Fri
    expect(weekendKeyOf(new Date(2026, 11, 4, 12))).toBeNull()                                       // Friday
  })

  test('both days of one weekend share the key of their Saturday; the next Saturday has a new key', () => {
    expect(weekendKeyOf(SAT)).toBe('2026-12-05'); expect(weekendKeyOf(SUN)).toBe('2026-12-05')
    expect(weekendKeyOf(NEXT_SAT)).toBe('2026-12-12')
  })

  test('boundaries are the local midnight: Fri 23:59 is not the weekend, Sat 00:00 and Sun 23:59 are, Mon 00:00 is not', () => {
    expect(isWeekend(new Date(2026, 11, 4, 23, 59, 59))).toBe(false)
    expect(isWeekend(new Date(2026, 11, 5, 0, 0, 0))).toBe(true)
    expect(isWeekend(new Date(2026, 11, 6, 23, 59, 59))).toBe(true)
    expect(isWeekend(new Date(2026, 11, 7, 0, 0, 0))).toBe(false)
  })

  test('a Sunday that falls in the next month or year still maps to the Saturday before it', () => {
    const sunJan = new Date(2027, 0, 3, 12); expect(sunJan.getDay()).toBe(0)
    expect(weekendKeyOf(sunJan)).toBe('2027-01-02')
    const satJan = new Date(2027, 0, 2, 12); expect(weekendKeyOf(satJan)).toBe('2027-01-02')
    const sunMar = new Date(2026, 2, 1, 12); expect(sunMar.getDay()).toBe(0); expect(weekendKeyOf(sunMar)).toBe('2026-02-28')
  })
})

describe('once per weekend', () => {
  test('the first claim wins, the same reminder cannot be claimed again that weekend (Saturday or Sunday)', async () => {
    expect(await claimWeekendDisplay('u:c', 'r1', SAT)).toBe(true)
    expect(await claimWeekendDisplay('u:c', 'r1', SAT)).toBe(false)
    expect(await claimWeekendDisplay('u:c', 'r1', SUN)).toBe(false)                 // reopened on Sunday: still no
    expect(hasShownThisWeekend('u:c', 'r1', SUN)).toBe(true)
  })

  test('different reminders are independent', async () => {
    expect(await claimWeekendDisplay('u:c', 'r1', SAT)).toBe(true)
    expect(await claimWeekendDisplay('u:c', 'r2', SAT)).toBe(true)
  })

  test('nothing can be claimed on a weekday', async () => {
    expect(await claimWeekendDisplay('u:c', 'r1', MON)).toBe(false)
    expect(hasShownThisWeekend('u:c', 'r1', MON)).toBe(false)
    expect(await claimWeekendDisplay('u:c', 'r1', SAT)).toBe(true)                  // and the failed attempt left no trace
  })

  test('the next weekend starts clean: the same reminder is eligible once more, then blocked again', async () => {
    await claimWeekendDisplay('u:c', 'r1', SAT)
    expect(hasShownThisWeekend('u:c', 'r1', NEXT_SAT)).toBe(false)
    expect(await claimWeekendDisplay('u:c', 'r1', NEXT_SAT)).toBe(true)
    expect(await claimWeekendDisplay('u:c', 'r1', NEXT_SAT)).toBe(false)
    expect(JSON.parse(localStorage.getItem('zerthix:reminder-popups:v1:u:c')!).shown).toEqual({ r1: NEXT_SAT.getTime() })   // old weekend dropped
  })

  test('survives a refresh / restart (the record is in localStorage, not in memory)', async () => {
    await claimWeekendDisplay('u:c', 'r1', SAT)
    __resetReminderPopupMemory()                                                    // a fresh page load has no in-memory state
    expect(await claimWeekendDisplay('u:c', 'r1', SUN)).toBe(false)
  })

  test('each user/company has its own record', async () => {
    await claimWeekendDisplay('u1:c1', 'r1', SAT)
    expect(await claimWeekendDisplay('u2:c1', 'r1', SAT)).toBe(true)
    expect(await claimWeekendDisplay('u1:c2', 'r1', SAT)).toBe(true)
  })

  test('a corrupted record is ignored, not fatal', async () => {
    localStorage.setItem('zerthix:reminder-popups:v1:u:c', '{not json')
    expect(await claimWeekendDisplay('u:c', 'r1', SAT)).toBe(true)
    expect(await claimWeekendDisplay('u:c', 'r1', SAT)).toBe(false)
  })

  test('localStorage unavailable: the rule still holds for the session', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    expect(await claimWeekendDisplay('u:c', 'r1', SAT)).toBe(true)
    expect(await claimWeekendDisplay('u:c', 'r1', SAT)).toBe(false)
  })

  test('releasing a claim makes the reminder claimable again (popup never got to show)', async () => {
    await claimWeekendDisplay('u:c', 'r1', SAT)
    await releaseWeekendClaim('u:c', 'r1', SAT)
    expect(await claimWeekendDisplay('u:c', 'r1', SAT)).toBe(true)
  })

  test('many simultaneous claims for one reminder → exactly one winner', async () => {
    const r = await Promise.all(Array.from({ length: 8 }, () => claimWeekendDisplay('u:c', 'r1', SAT)))
    expect(r.filter(Boolean)).toHaveLength(1)
  })

  test('two tabs through the Web Locks API (serialised) → exactly one winner', async () => {
    let chain: Promise<unknown> = Promise.resolve()
    ;(navigator as any).locks = { request: (_n: string, fn: () => Promise<unknown>) => { const p = chain.then(() => fn()); chain = p.catch(() => {}); return p } }
    const r = await Promise.all([claimWeekendDisplay('u:c', 'r1', SAT), claimWeekendDisplay('u:c', 'r1', SAT), claimWeekendDisplay('u:c', 'r2', SAT)])
    expect(r).toEqual([true, false, true])
  })
})

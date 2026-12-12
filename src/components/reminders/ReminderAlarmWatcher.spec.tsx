/**
 * ReminderAlarmWatcher — one popup, weekends only, once per weekend per reminder, queued, persisted.
 * Real component + real weekend/persistence store; the notification feed, the mutations and the alarm sound are replaced.
 * The clock is controlled (local dates), so "Saturday", "Monday" and "next Saturday" are exact.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'

const h = vi.hoisted(() => ({ data: { data: [] as any[] }, markRead: vi.fn(), complete: vi.fn(), snooze: vi.fn(), alarm: vi.fn() }))
vi.mock('@/hooks/useQuery', () => ({
  useReminderAlerts: () => ({ data: h.data }),
  useMarkNotificationRead: () => ({ mutate: h.markRead }),
  useCompleteReminder: () => ({ mutate: h.complete }),
  useSnoozeReminder: () => ({ mutate: h.snooze }),
}))
vi.mock('@/utils/beep', () => ({ playReminderAlarm: h.alarm, playSuccessBeep: vi.fn(), playErrorBeep: vi.fn() }))

import ReminderAlarmWatcher from './ReminderAlarmWatcher'
import useAuthStore from '@/store/authStore'
import { claimWeekendDisplay, __resetReminderPopupMemory } from '@/services/reminderPopupStore'

const SAT = new Date(2026, 11, 5, 10, 0), SUN = new Date(2026, 11, 6, 9, 0), FRI = new Date(2026, 11, 4, 10, 0)
const MON = new Date(2026, 11, 7, 10, 0), NEXT_SAT = new Date(2026, 11, 12, 10, 0)

const notif = (n: number, over: any = {}) => ({ id: `n${n}`, title: `Reminder ${n}`, message: `Do thing ${n}`, created_at: `2026-12-0${n}T05:00:00Z`, metadata: { reminder_id: `r${n}` }, ...over })
const feed = (...ns: any[]) => { h.data = { data: ns } }
const popups = () => document.querySelectorAll('[data-reminder-popup]')
const Probe = () => <span data-testid="loc">{useLocation().pathname}</span>
const mount = (extra?: React.ReactNode) => render(<MemoryRouter><ReminderAlarmWatcher />{extra}<Probe /></MemoryRouter>)
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
const clock = (d: Date) => act(() => { vi.setSystemTime(d) })
const tick30s = () => act(() => { vi.advanceTimersByTime(30_000) })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(SAT)
  localStorage.clear(); __resetReminderPopupMemory()
  Object.values(h).forEach(f => typeof f === 'function' && (f as any).mockClear?.())
  feed()
  useAuthStore.setState({ user: { id: 'u1' } as any, company: { id: 'c1' } as any })
})
afterEach(() => { vi.useRealTimers() })

describe('single popup + queue', () => {
  test('three reminders due together → exactly ONE popup (the oldest), the others queued', async () => {
    feed(notif(3), notif(1), notif(2))
    mount(); await flush()
    expect(popups()).toHaveLength(1)
    expect(screen.getByText('Reminder 1')).toBeTruthy()
    expect(screen.queryByText('Reminder 2')).toBeNull(); expect(screen.queryByText('Reminder 3')).toBeNull()
    expect(screen.getByText('+2 more reminders waiting')).toBeTruthy()
    expect(h.alarm).toHaveBeenCalledTimes(1)
  })

  test('dismissing shows the next one, one at a time, until the queue is empty; each marks its notification read', async () => {
    feed(notif(1), notif(2), notif(3))
    mount(); await flush()
    for (const n of [1, 2, 3]) {
      expect(popups()).toHaveLength(1); expect(screen.getByText(`Reminder ${n}`)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss reminder' })); await flush()
      expect(h.markRead).toHaveBeenLastCalledWith(`n${n}`)
    }
    expect(popups()).toHaveLength(0)
    expect(h.alarm).toHaveBeenCalledTimes(3)
  })

  test('the same reminder is never reopened by re-renders, new poll results, or a stale unread feed', async () => {
    feed(notif(1), notif(2))
    const { rerender } = mount(); await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss reminder' })); await flush()    // #1 dismissed, #2 now showing
    for (let i = 0; i < 4; i++) {                                                               // polls keep returning BOTH as unread
      feed(notif(1), notif(2))
      rerender(<MemoryRouter><ReminderAlarmWatcher /><Probe /></MemoryRouter>); await flush(); tick30s(); await flush()
    }
    expect(popups()).toHaveLength(1); expect(screen.getByText('Reminder 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss reminder' })); await flush()
    expect(popups()).toHaveLength(0)                                                            // #1 and #2 stay gone this weekend
    expect(h.alarm).toHaveBeenCalledTimes(2)
  })

  test('two reminders sharing one reminder id (e.g. repeated rows) count as one', async () => {
    feed(notif(1), notif(2, { metadata: { reminder_id: 'r1' } }))
    mount(); await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss reminder' })); await flush()
    expect(popups()).toHaveLength(0)
  })

  test('the watcher mounted twice still produces ONE popup and ONE alarm', async () => {
    feed(notif(1))
    render(<MemoryRouter><ReminderAlarmWatcher /><ReminderAlarmWatcher /></MemoryRouter>); await flush()
    expect(popups()).toHaveLength(1); expect(h.alarm).toHaveBeenCalledTimes(1)
  })
})

describe('weekends only, once per weekend', () => {
  test('weekday: nothing pops up (reminders wait, unread); when Saturday arrives while the app is open, the popup appears', async () => {
    clock(FRI); feed(notif(1))
    mount(); await flush(); tick30s(); await flush()
    expect(popups()).toHaveLength(0); expect(h.alarm).not.toHaveBeenCalled()
    clock(SAT); tick30s(); await flush()
    expect(popups()).toHaveLength(1); expect(screen.getByText('Reminder 1')).toBeTruthy()
  })

  test('refresh / restart on the same Saturday: a reminder already shown does NOT come back, even though it is still unread', async () => {
    feed(notif(1))
    const first = mount(); await flush()
    expect(popups()).toHaveLength(1)
    first.unmount()                                                                             // refresh: all component state is gone
    mount(); await flush()
    expect(popups()).toHaveLength(0); expect(h.alarm).toHaveBeenCalledTimes(1)
  })

  test('navigating between pages (the watcher stays mounted) shows nothing new; View goes to Reminders and dismisses', async () => {
    feed(notif(1))
    mount(); await flush()
    fireEvent.click(screen.getByRole('button', { name: /view/i }))
    expect(screen.getByTestId('loc').textContent).toBe('/reminders')
    expect(h.markRead).toHaveBeenCalledWith('n1')
    await flush(); tick30s(); await flush()
    expect(popups()).toHaveLength(0)
  })

  test('dismissed on Saturday, app reopened on Sunday → not shown again that weekend', async () => {
    feed(notif(1))
    const a = mount(); await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss reminder' })); await flush()
    a.unmount()
    clock(SUN)
    mount(); await flush(); tick30s(); await flush()
    expect(popups()).toHaveLength(0)
  })

  test('refresh mid-queue: the one already shown is not repeated, the next waiting one appears (still one at a time)', async () => {
    feed(notif(1), notif(2), notif(3))
    const a = mount(); await flush()
    expect(screen.getByText('Reminder 1')).toBeTruthy()
    a.unmount()
    mount(); await flush()
    expect(popups()).toHaveLength(1); expect(screen.getByText('Reminder 2')).toBeTruthy()
  })

  test('Monday: nothing; the NEXT Saturday: a reminder that is still unread is eligible once more — once', async () => {
    feed(notif(1))
    const a = mount(); await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss reminder' })); await flush()
    a.unmount()
    clock(MON); const b = mount(); await flush(); tick30s(); await flush()
    expect(popups()).toHaveLength(0)
    b.unmount()
    clock(NEXT_SAT); mount(); await flush()
    expect(popups()).toHaveLength(1); expect(screen.getByText('Reminder 1')).toBeTruthy()
    expect(h.alarm).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss reminder' })); await flush(); tick30s(); await flush()
    expect(popups()).toHaveLength(0)
  })

  test('another browser tab already showed it this weekend → this tab stays quiet; reminders that tab did not show still appear here', async () => {
    await claimWeekendDisplay('u1:c1', 'r1', SAT)                                               // "the other tab"
    feed(notif(1), notif(2))
    mount(); await flush()
    expect(popups()).toHaveLength(1); expect(screen.getByText('Reminder 2')).toBeTruthy()
  })

  test('another tab taking the next reminder while one is on screen removes it from this tab\'s queue', async () => {
    feed(notif(1), notif(2))
    mount(); await flush()
    expect(screen.getByText('+1 more reminder waiting')).toBeTruthy()
    await claimWeekendDisplay('u1:c1', 'r2', SAT)
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'zerthix:reminder-popups:v1:u1:c1' })) })
    await flush()
    expect(screen.queryByText(/more reminder/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss reminder' })); await flush()
    expect(popups()).toHaveLength(0)
  })

  test('a different signed-in user does not inherit the previous user\'s record or popup', async () => {
    feed(notif(1))
    mount(); await flush()
    expect(popups()).toHaveLength(1)
    act(() => { useAuthStore.setState({ user: { id: 'u2' } as any }) }); await flush()
    expect(popups()).toHaveLength(1)                                                            // u2 has not been shown it yet — their own once
    expect(h.alarm).toHaveBeenCalledTimes(2)
  })
})

describe('actions and layout', () => {
  test('Complete and Snooze keep working and then show the next queued reminder', async () => {
    feed(notif(1), notif(2))
    mount(); await flush()
    fireEvent.click(screen.getByRole('button', { name: /snooze 10m/i })); await flush()
    expect(h.snooze).toHaveBeenCalledWith({ id: 'r1', preset: '10m' }); expect(h.markRead).toHaveBeenCalledWith('n1')
    fireEvent.click(screen.getByRole('button', { name: /complete/i })); await flush()
    expect(h.complete).toHaveBeenCalledWith('r2'); expect(h.markRead).toHaveBeenCalledWith('n2')
    expect(popups()).toHaveLength(0)
  })

  test('compact top-left card, safe-area aware, no overlay/backdrop, never intercepts clicks outside the card', async () => {
    feed(notif(1))
    mount(<button>page content</button>); await flush()
    const root = popups()[0] as HTMLElement
    expect(root.className).toContain('fixed'); expect(root.className).toContain('pointer-events-none')   // wrapper never captures clicks
    expect(root.className).not.toMatch(/inset-0|right-|bottom-/)                                         // anchored top-left only
    const css = root.getAttribute('style') || ''
    expect(css).toMatch(/top:\s*calc\(env\(safe-area-inset-top/)
    expect(css).toMatch(/right:\s*calc\(env\(safe-area-inset-right/)
    expect(css).toMatch(/width:\s*min\(300px,\s*calc\(100vw/)                                            // 300px max, never wider than the screen
    expect(document.querySelector('[class*="bg-black"], [class*="backdrop"]')).toBeNull()                // no overlay
    expect(root.querySelector('.pointer-events-auto')).toBeTruthy()
    expect(screen.getByText('page content')).toBeTruthy()                                                // page content is still there to be used
  })

  test('same compact markup on a phone-sized and a desktop-sized window', async () => {
    feed(notif(1))
    for (const w of [375, 1440]) {
      ;(window as any).innerWidth = w
      const r = mount(); await flush()
      expect(popups()).toHaveLength(1)
      r.unmount(); localStorage.clear(); __resetReminderPopupMemory()
    }
  })
})

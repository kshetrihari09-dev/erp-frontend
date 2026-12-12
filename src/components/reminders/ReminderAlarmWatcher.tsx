/**
 * ReminderAlarmWatcher.tsx — the actual "alarm rings" behavior (spec
 * section 10) that was missing: everything built so far only recorded a
 * notification row and showed reminders in a passive dashboard. This is
 * what makes a due reminder actually interrupt you while you're using
 * the app, anywhere in it.
 *
 * Mounted once, globally, in AppLayout.tsx (next to ToastContainer) — not
 * per-page — so it fires no matter which screen you're on, matching how
 * OfflineStatusIndicator is also a single always-mounted overlay.
 *
 * Source of truth: the existing generic notification feed
 * (routes/notifications.js), filtered to category='reminder' + unread.
 * services/reminderScheduler.js's processDueReminders() already writes
 * exactly one such row the moment a reminder's due time arrives — this
 * component doesn't recompute "is it due", it just surfaces what the
 * backend already decided, via the single shared poller (useReminderAlerts → services/reminderAlertPoller.ts, 60s default).
 *
 * Popup policy (weekend, single, persisted):
 *   • Popups appear ONLY on Saturday and Sunday (the user's local time zone); on other days eligible reminders simply
 *     wait, still unread, and the Reminders page / bell show them as always.
 *   • ONE popup is visible at a time; any others wait in a queue and appear one after another as each is dismissed.
 *   • Each reminder is shown at most ONCE per weekend. That is recorded in localStorage the moment the popup is
 *     claimed (services/reminderPopupStore.ts), so a refresh, an app restart, navigation, a re-render or a second
 *     browser tab cannot show it again; the next Saturday starts a clean slate.
 *   • Only one watcher instance renders at all, even if the component were mounted twice by mistake.
 *
 * Known limitation (browser policy, not fixable from here): the alarm
 * SOUND only plays once the user has interacted with the page at least
 * once this session (a click, a keypress — anywhere). The visual popup
 * always appears regardless; only the very first alarm in a totally
 * fresh, untouched tab might be silent. See utils/beep.ts's docblock.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bell, Check, AlarmClock, X, ExternalLink } from 'lucide-react'
import { playReminderAlarm } from '@/utils/beep'
import { PATHS } from '@/constants'
import { Z } from '@/styles/zIndex'
import useAuthStore from '@/store/authStore'
import { useReminderAlerts, useMarkNotificationRead, useCompleteReminder, useSnoozeReminder } from '@/hooks/useQuery'
import { claimWeekendDisplay, releaseWeekendClaim, hasShownThisWeekend, isWeekend, onClaimsChanged } from '@/services/reminderPopupStore'

interface AlertNotif {
  id: string
  title: string
  message: string
  created_at: string
  metadata?: { reminder_id?: string; reminder_type?: string; invoice_id?: string | null }
}

/** What "the same reminder" means for the once-per-weekend rule: the reminder itself, else the notification row. */
const reminderKey = (n: AlertNotif) => n.metadata?.reminder_id || n.id

/* ── Single-instance guard ────────────────────────────────────────────────
 * Only the first mounted watcher is "primary" and may render or claim anything. A second copy (a layout mounted twice,
 * a future page that includes it again) stays inert instead of producing a duplicate popup. */
const instances: symbol[] = []
const instanceListeners = new Set<() => void>()
const emitInstances = () => instanceListeners.forEach(l => l())
function usePrimaryInstance(): boolean {
  const id = useRef<symbol>(Symbol('reminder-alarm-watcher')).current
  useEffect(() => {
    instances.push(id); emitInstances()
    return () => { const i = instances.indexOf(id); if (i >= 0) instances.splice(i, 1); emitInstances() }
  }, [id])
  return useSyncExternalStore(
    cb => { instanceListeners.add(cb); return () => { instanceListeners.delete(cb) } },
    () => instances[0] === id,
    () => false,
  )
}

const clamp = (lines: number): React.CSSProperties =>
  ({ display: '-webkit-box', WebkitLineClamp: lines, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' })

export default function ReminderAlarmWatcher() {
  const navigate = useNavigate()
  const isPrimary = usePrimaryInstance()
  const userId    = useAuthStore(s => s.user?.id)
  const companyId = useAuthStore(s => s.company?.id)
  const scope = userId ? `${userId}:${companyId ?? ''}` : null

  const { data } = useReminderAlerts()
  const markRead  = useMarkNotificationRead()
  const complete  = useCompleteReminder()
  const snooze    = useSnoozeReminder()

  const [current, setCurrent] = useState<AlertNotif | null>(null)   // the ONE popup on screen
  const [now, setNow] = useState(() => new Date())                   // re-evaluated so a weekend that starts mid-session is noticed
  const [rev, setRev] = useState(0)                                  // bumped when another tab changes what has been shown
  const claiming = useRef(false)
  const mounted  = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  // A different user / company must never inherit the previous one's popup.
  useEffect(() => { setCurrent(null) }, [scope])

  // One timer + one tab-visibility listener for the whole watcher (the shared poller feeds `data`; this only re-checks the clock).
  useEffect(() => {
    if (!isPrimary) return
    const tick = () => setNow(new Date())
    const timer = setInterval(tick, 60_000)
    const onVisible = () => { if (document.visibilityState === 'visible') tick() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [isPrimary])

  // Another tab showed a reminder → drop it from this tab's queue.
  useEffect(() => (scope && isPrimary ? onClaimsChanged(scope, () => setRev(r => r + 1)) : undefined), [scope, isPrimary])

  // Eligible, not-yet-shown reminders, oldest first. Empty on weekdays: nothing pops up, nothing is lost.
  const queue = useMemo(() => {
    if (!scope || !isPrimary || !isWeekend(now)) return []
    return ((data?.data || []) as AlertNotif[])
      .filter(n => n.id !== current?.id && !hasShownThisWeekend(scope, reminderKey(n), now))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  }, [data, now, rev, scope, isPrimary, current])  // eslint-disable-line react-hooks/exhaustive-deps

  // Nothing on screen → claim the next one (recorded as shown BEFORE it is displayed) and show it.
  useEffect(() => {
    if (!scope || current || claiming.current || queue.length === 0) return
    const next = queue[0], key = reminderKey(next)
    claiming.current = true
    claimWeekendDisplay(scope, key, new Date())
      .then(async ok => {
        claiming.current = false
        if (!ok) { setNow(new Date()); setRev(r => r + 1); return }   // another tab took it, or the weekend just ended
        if (!mounted.current) { await releaseWeekendClaim(scope, key); return }   // gone before it could be shown: give it back
        setCurrent(next)
        playReminderAlarm()
      })
      .catch(() => { claiming.current = false })
  }, [queue, current, scope])

  function dismiss(id: string) {
    setCurrent(c => (c?.id === id ? null : c))     // the next queued reminder (if any) is claimed by the effect above
    markRead.mutate(id)
  }

  function handleComplete(n: AlertNotif) {
    if (n.metadata?.reminder_id) complete.mutate(n.metadata.reminder_id)
    dismiss(n.id)
  }

  function handleSnooze(n: AlertNotif) {
    if (n.metadata?.reminder_id) snooze.mutate({ id: n.metadata.reminder_id, preset: '10m' })
    dismiss(n.id)
  }

  function handleView(n: AlertNotif) {
    dismiss(n.id)
    navigate(PATHS.REMINDERS)
  }

  if (!isPrimary || !current) return null
  const n = current
  const waiting = queue.length

  // Compact card, top-left of the window, inside the safe area on notched phones. The wrapper ignores pointer events and only
  // the card takes them, so nothing else on the page is covered or blocked; there is no overlay or backdrop.
  return (
    <div
      data-reminder-popup
      className="fixed pointer-events-none"
      style={{
        top:  'calc(env(safe-area-inset-top, 0px) + 8px)',
        right: 'calc(env(safe-area-inset-right, 0px) + 8px)',
        width: 'min(300px, calc(100vw - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px) - 16px))',
        zIndex: Z.toast,
      }}
      role="alert" aria-live="assertive"
    >
      <div className="pointer-events-auto rounded-lg border border-amber-300 bg-[var(--surface)] shadow-lg p-2.5 animate-in fade-in slide-in-from-top-2">
        <div className="flex items-start gap-2">
          <span className="mt-0.5 flex-shrink-0 w-6 h-6 rounded-full bg-amber-100 text-amber-600 flex items-center justify-center">
            <Bell size={12} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-[var(--text)] leading-snug" style={clamp(2)}>{n.title}</div>
            {n.message && <div className="text-xs text-[var(--text-3)] mt-0.5 leading-snug" style={clamp(2)}>{n.message}</div>}
          </div>
          <button onClick={() => dismiss(n.id)} aria-label="Dismiss reminder" title="Dismiss"
                  className="flex-shrink-0 w-6 h-6 flex items-center justify-center rounded-md text-[var(--text-4)] hover:bg-[var(--surface-3)]">
            <X size={13} />
          </button>
        </div>
        <div className="flex gap-1.5 mt-2">
          <button onClick={() => handleView(n)} className="flex-1 flex items-center justify-center gap-1 h-7 rounded-md text-[11px] font-semibold border border-[var(--border)] text-[var(--text-2)] hover:bg-[var(--surface-2)]">
            <ExternalLink size={11} /> View
          </button>
          <button onClick={() => handleSnooze(n)} className="flex-1 flex items-center justify-center gap-1 h-7 rounded-md text-[11px] font-semibold border border-[var(--border)] text-[var(--text-2)] hover:bg-[var(--surface-2)]">
            <AlarmClock size={11} /> Snooze 10m
          </button>
          <button onClick={() => handleComplete(n)} className="flex-1 flex items-center justify-center gap-1 h-7 rounded-md text-[11px] font-semibold bg-green-600 text-white hover:bg-green-700">
            <Check size={11} /> Complete
          </button>
        </div>
        {waiting > 0 && <div className="mt-1.5 text-[11px] text-[var(--text-4)]" aria-live="polite">+{waiting} more reminder{waiting === 1 ? '' : 's'} waiting</div>}
      </div>
    </div>
  )
}

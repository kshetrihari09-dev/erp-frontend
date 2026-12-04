/**
 * modules/connect/ServerGate.tsx
 *
 * The App Start → "Saved Server?" branch for LAN-mode builds (config.lanMode):
 *   - No saved server  → ServerConnectScreen (find / scan / enter + pair)
 *   - Saved server     → probe it. Reachable → render the app. UNREACHABLE → the app STILL RENDERS (shell from the service-worker
 *                        cache): a slim "Server offline" bar shows which server is meant, the original server is re-probed
 *                        automatically, and the person can work in the offline workspace (offline sign-in, cached catalogue,
 *                        queued transactions) until it returns.
 *
 * Previously an unreachable saved server replaced the whole app with a blocking "Server unavailable" card, so a LAN outage
 * made even already-cached offline billing unreachable.
 *
 * Never silently connects anywhere else (no auto-discovery switch): "Find another server" / "Change server" are explicit buttons
 * in the bar. Only the SAVED server is ever probed, so company identity and data isolation are preserved; pending transactions
 * stay in that company's IndexedDB until that same server answers.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ServerOff, RefreshCw, Search, LogOut } from 'lucide-react'
import { config } from '@/config/env'
import { getSavedServer, clearSavedServer, type SavedServer } from '@/config/serverConnection'
import { probeServerUrl } from '@/services/discovery'
import ServerConnectScreen from './ServerConnectScreen'

export type ServerStatus = 'checking' | 'ok' | 'unreachable' | 'none'

export interface ServerGateState {
  status: ServerStatus
  saved: SavedServer | null
  /** true when the saved LAN server is not answering (the app is running from cache) */
  serverOffline: boolean
  retry: () => void
}
const ServerGateContext = createContext<ServerGateState>({ status: 'ok', saved: null, serverOffline: false, retry: () => {} })
/** Lets the login screen / status UI know the saved server is down (to offer the offline workspace). */
export const useServerGate = () => useContext(ServerGateContext)

/** How often the ORIGINAL saved server is re-probed while it is down. */
export const RECONNECT_INTERVAL_MS = 10_000

export default function ServerGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<ServerStatus>(config.lanMode ? 'checking' : 'ok')
  const [saved, setSaved] = useState<SavedServer | null>(null)
  const [forceConnect, setForceConnect] = useState(false)
  const probing = useRef(false)

  const testSaved = useCallback(async () => {
    if (probing.current) return
    probing.current = true
    try {
      const server = getSavedServer()
      setSaved(server)
      if (!server) { setStatus('none'); return }
      const found = await probeServerUrl(server.baseUrl)        // only the SAVED server — never another one
      setStatus(found ? 'ok' : 'unreachable')
    } finally { probing.current = false }
  }, [])

  useEffect(() => { if (config.lanMode) void testSaved() }, [testSaved])

  // Automatic reconnect to the original saved server while it is down.
  useEffect(() => {
    if (!config.lanMode || status !== 'unreachable') return
    const t = setInterval(() => { void testSaved() }, RECONNECT_INTERVAL_MS)
    const onOnline = () => { void testSaved() }
    window.addEventListener('online', onOnline)
    return () => { clearInterval(t); window.removeEventListener('online', onOnline) }
  }, [status, testSaved])

  const ctx = useMemo<ServerGateState>(() => ({ status, saved, serverOffline: status === 'unreachable', retry: () => { void testSaved() } }), [status, saved, testSaved])

  if (!config.lanMode) return <>{children}</>

  if (forceConnect || status === 'none') {
    return <ServerConnectScreen onConnected={() => { setForceConnect(false); void testSaved() }} />
  }

  if (status === 'checking') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--surface-2)]">
        <div className="flex items-center gap-2 text-sm text-[var(--text-3)]">
          <RefreshCw size={16} className="animate-spin" /> Connecting to {saved?.name || 'server'}…
        </div>
      </div>
    )
  }

  return (
    <ServerGateContext.Provider value={ctx}>
      {status === 'unreachable' && (
        <div role="status" data-testid="server-offline-bar" style={{
          position: 'sticky', top: 0, zIndex: 9999, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
          padding: '6px 12px', background: '#fef3c7', color: '#92400e', borderBottom: '1px solid #fcd34d', fontSize: 12,
        }}>
          <ServerOff size={14} />
          <span>
            <b>Server offline</b> — {saved?.name}{saved ? ` (${safeHost(saved.baseUrl)})` : ''}. Working from saved data; transactions are kept safely and
            will upload automatically when this server is back.
          </span>
          <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
            <button type="button" onClick={() => void testSaved()} style={barBtn}><RefreshCw size={12} /> Retry now</button>
            <button type="button" onClick={() => setForceConnect(true)} style={barBtn}><Search size={12} /> Find another server</button>
            <button type="button" onClick={() => { if (window.confirm('Change server? Offline data stays on this device, but you will connect to a different server.')) { clearSavedServer(); setForceConnect(true) } }} style={barBtn}><LogOut size={12} /> Change server</button>
          </span>
        </div>
      )}
      {children}
    </ServerGateContext.Provider>
  )
}

const barBtn: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 6, border: '1px solid #d97706', background: 'transparent', color: '#92400e', cursor: 'pointer', fontSize: 12 }
function safeHost(url: string) { try { return new URL(url).host } catch { return url } }

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'

const m = vi.hoisted(() => ({ saved: { baseUrl: 'http://192.168.1.10:5000/api/v1', name: 'Pharmacy Server' } as any, reachable: false, probes: [] as string[] }))
vi.mock('@/config/env', () => ({ config: { lanMode: true, apiBaseUrl: 'http://localhost:5000/api/v1' } }))
vi.mock('@/config/serverConnection', () => ({ getSavedServer: () => m.saved, clearSavedServer: vi.fn() }))
vi.mock('@/services/discovery', () => ({ probeServerUrl: async (u: string) => { m.probes.push(u); return m.reachable ? { ok: true } : null } }))
vi.mock('./ServerConnectScreen', () => ({ default: () => <div>CONNECT SCREEN</div> }))

import ServerGate, { useServerGate, RECONNECT_INTERVAL_MS } from './ServerGate'
const Probe = () => { const g = useServerGate(); return <div>app-shell serverOffline={String(g.serverOffline)}</div> }

describe('ServerGate (LAN mode)', () => {
  beforeEach(() => { vi.useFakeTimers(); m.reachable = false; m.probes = []; m.saved = { baseUrl: 'http://192.168.1.10:5000/api/v1', name: 'Pharmacy Server' } })
  afterEach(() => vi.useRealTimers())

  it('renders the app even when the saved server is down, with a Server Offline bar (no blocking card)', async () => {
    render(<ServerGate><Probe /></ServerGate>)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(screen.getByText(/app-shell serverOffline=true/)).toBeTruthy()
    expect(screen.getByTestId('server-offline-bar').textContent).toMatch(/Server offline.*Pharmacy Server.*192\.168\.1\.10:5000/)
  })

  it('automatically reconnects to the SAME saved server and clears the bar; never probes another address', async () => {
    render(<ServerGate><Probe /></ServerGate>)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    m.reachable = true
    await act(async () => { await vi.advanceTimersByTimeAsync(RECONNECT_INTERVAL_MS + 50) })
    expect(screen.queryByTestId('server-offline-bar')).toBeNull(); expect(screen.getByText(/serverOffline=false/)).toBeTruthy()
    expect(new Set(m.probes)).toEqual(new Set(['http://192.168.1.10:5000/api/v1']))
  })

  it('no saved server → the connect screen (unchanged first-run behaviour)', async () => {
    m.saved = null
    render(<ServerGate><Probe /></ServerGate>)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(screen.getByText('CONNECT SCREEN')).toBeTruthy()
  })

  it('"Find another server" is an explicit user action', async () => {
    render(<ServerGate><Probe /></ServerGate>)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    fireEvent.click(screen.getByText(/Find another server/))
    expect(screen.getByText('CONNECT SCREEN')).toBeTruthy()
  })
})

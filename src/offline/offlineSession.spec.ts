import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, vi } from 'vitest'

async function load(enabled: boolean) {
  vi.resetModules(); vi.unstubAllEnvs()
  if (enabled) vi.stubEnv('VITE_OFFLINE_LOGIN', 'true')
  return import('./offlineSession')
}
const user: any = { id: 'u1', name: 'Ram', email: 'ram@x.com', role: 'admin', company_id: 'c1', permissions: ['sales.create', 'sales.view', 'users.manage', 'settings.edit', 'accounting.post', 'purchases.create', 'products.view'] }
const company: any = { id: 'c1', name: 'Acme' }
const rawRecords = async () => {
  const { openDB } = await import('idb'); const db = await openDB('zerthix-offline-accounts', 1)
  try { return await db.getAll('accounts') } finally { db.close() }
}

describe('offline sign-in (opt-in, device-local)', () => {
  beforeEach(async () => { const { deleteDB } = await import('idb'); await deleteDB('zerthix-offline-accounts') })

  it('is OFF unless the build enables it: nothing is stored, sign-in is refused', async () => {
    const s = await load(false)
    expect(await s.rememberForOffline({ email: 'ram@x.com', password: 'pw-123456', user, company })).toBe(false)
    expect((await s.offlineLogin('ram@x.com', 'pw-123456'))).toEqual({ ok: false, reason: 'disabled' })
  })

  it('stores only a salted verifier + profile — never the password or any token', async () => {
    const s = await load(true)
    await s.rememberForOffline({ email: 'Ram@X.com', password: 'S3cret-pass', user: { ...user, token: 'JWT.SHOULD.NOT.APPEAR' } as any, company })
    const dump = JSON.stringify(await rawRecords())
    expect(dump).not.toContain('S3cret-pass'); expect(dump).not.toMatch(/"(token|refreshToken|refresh_token|password)"\s*:\s*"[^"]/)
    const [r] = await rawRecords()
    expect(r.verifier).toBeTruthy(); expect(r.salt).toBeTruthy(); expect(r.iterations).toBeGreaterThanOrEqual(100_000)
  })

  it('correct password unlocks with permissions cut to the offline-safe set (no users / settings / accounting)', async () => {
    const s = await load(true)
    await s.rememberForOffline({ email: 'ram@x.com', password: 'S3cret-pass', user, company })
    const r = await s.offlineLogin('RAM@x.com ', 'S3cret-pass')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.company.id).toBe('c1'); expect(r.user.permissions!.sort()).toEqual(['products.view', 'purchases.create', 'sales.create', 'sales.view'])
    }
  })

  it('wrong password / unknown account are refused; 5 wrong attempts lock for 5 minutes (persisted) even for the right password', async () => {
    const s = await load(true)
    await s.rememberForOffline({ email: 'ram@x.com', password: 'S3cret-pass', user, company })
    expect(await s.offlineLogin('nobody@x.com', 'x')).toMatchObject({ ok: false, reason: 'no_account' })
    const t0 = 1_700_000_000_000
    for (let i = 1; i <= 4; i++) expect(await s.offlineLogin('ram@x.com', 'nope', t0)).toMatchObject({ ok: false, reason: 'bad_password', attemptsLeft: 5 - i })
    expect(await s.offlineLogin('ram@x.com', 'nope', t0)).toMatchObject({ ok: false, reason: 'locked' })
    expect(await s.offlineLogin('ram@x.com', 'S3cret-pass', t0 + 1000)).toMatchObject({ ok: false, reason: 'locked' })
    const s2 = await load(true)                                              // "page reload": the lock survives
    expect(await s2.offlineLogin('ram@x.com', 'S3cret-pass', t0 + 2000)).toMatchObject({ ok: false, reason: 'locked' })
    expect((await s2.offlineLogin('ram@x.com', 'S3cret-pass', t0 + s2.LOCK_MS + 1)).ok).toBe(true)
  })

  it('expires 7 days after the last ONLINE verification', async () => {
    const s = await load(true)
    await s.rememberForOffline({ email: 'ram@x.com', password: 'S3cret-pass', user, company })
    expect(await s.offlineLogin('ram@x.com', 'S3cret-pass', Date.now() + s.OFFLINE_SESSION_MAX_AGE_MS + 60_000)).toMatchObject({ ok: false, reason: 'expired' })
  })

  it('forgetOfflineAccount removes access', async () => {
    const s = await load(true)
    await s.rememberForOffline({ email: 'ram@x.com', password: 'S3cret-pass', user, company })
    expect(await s.hasOfflineAccount('ram@x.com')).toBe(true)
    await s.forgetOfflineAccount('ram@x.com')
    expect(await s.hasOfflineAccount('ram@x.com')).toBe(false)
  })
})

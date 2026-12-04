/**
 * offline/offlineSession.ts — OPT-IN, device-local sign-in for the offline workspace.
 *
 * Why this exists: store/authStore.ts keeps the session in memory only (by policy), so after a reload with no connection there
 * is no way back into the app — cached catalogue and queued transactions are unreachable. This adds a deliberately narrow way in.
 *
 * Security model (read before changing):
 *  • OFF by default. Enabled per build with VITE_OFFLINE_LOGIN=true AND per user/device by an explicit opt-in checkbox at an
 *    ONLINE sign-in. Without both, nothing below is ever written and the original "always sign in again" policy is unchanged.
 *  • What is stored: a salted PBKDF2-SHA-256 VERIFIER of the account password (never the password), plus a snapshot of the
 *    user/company profile the server returned. NEVER an access token, refresh token or role password — an offline session has
 *    no token and can therefore never call the server; uploading queued transactions requires a fresh online sign-in.
 *  • This is LOCAL authorization only. It proves "someone who knew this account's password at the last online sign-in is at this
 *    device"; it does not prove the account is still active, still has this role, or that the password is unchanged on the server.
 *    Anything sensitive (users, settings, accounting, approvals, returns, cancellations) is excluded: the session's permission
 *    list is the INTERSECTION of the last server-issued permissions and OFFLINE_ALLOWED_PERMISSIONS, so the existing permission
 *    gate hides everything else, and the server re-checks every request anyway once online.
 *  • Expires 7 days after the last online verification; brute force is throttled (5 wrong attempts → 5-minute lock, persisted so
 *    a page reload does not reset it).
 *  • Company isolation: records are keyed by (email, company_id); the unlocked session is bound to that one company's
 *    IndexedDB (zerthix-offline-<companyId>) and cannot switch company offline.
 */
import { openDB, type DBSchema } from 'idb'
import type { User, Company } from '@/types'

export const OFFLINE_LOGIN_ENABLED = import.meta.env.VITE_OFFLINE_LOGIN === 'true'
export const OFFLINE_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_FAILED_ATTEMPTS = 5
export const LOCK_MS = 5 * 60 * 1000
const PBKDF2_ITERATIONS = 210_000

/** The only permissions an offline session can ever hold: counter billing + read access to what billing needs. */
export const OFFLINE_ALLOWED_PERMISSIONS = [
  'sales.view', 'sales.create', 'sales.print',
  'purchases.view', 'purchases.create',
  'products.view', 'stock.view', 'parties.view',
] as const

interface AccountRecord {
  key: string                // `${email}|${company_id}`
  email: string
  company_id: string
  salt: string; iterations: number; verifier: string
  user: User; company: Company
  verified_at: number        // last ONLINE verification (expiry is measured from here)
  failed_attempts: number
  locked_until: number
}
interface AccountsDB extends DBSchema { accounts: { key: string; value: AccountRecord; indexes: { email: string } } }

const open = () => openDB<AccountsDB>('zerthix-offline-accounts', 1, {
  upgrade(db) { db.createObjectStore('accounts', { keyPath: 'key' }).createIndex('email', 'email') },
})
/** Opens the small accounts DB for ONE operation and always closes it (a lingering connection would block a later upgrade / delete). */
async function withDb<T>(fn: (db: Awaited<ReturnType<typeof open>>) => Promise<T>): Promise<T> {
  const db = await open()
  try { return await fn(db) } finally { db.close() }
}

const norm = (email: string) => email.trim().toLowerCase()
const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer)))
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0))
const subtle = () => { const c = (globalThis as any).crypto; if (!c?.subtle) throw new Error('Secure offline sign-in is not available in this browser'); return c.subtle as SubtleCrypto }

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await subtle().importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, key, 256)
  return b64(bits)
}
function safeEqual(a: string, b: string): boolean {      // constant-time-ish compare
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

/** The user object an offline session runs with: server profile, permissions cut down to the offline-safe set. */
export function restrictedUser(user: User): User {
  const allowed = new Set<string>(OFFLINE_ALLOWED_PERMISSIONS)
  return { ...user, permissions: (user.permissions || []).filter(p => allowed.has(p)) }
}

/** Drops anything credential-like from a profile before it is stored (defence in depth: today's server payload has none, but a
 *  future field named token / password / secret / otp / hash must never end up in IndexedDB). Recursive. */
export function stripSecrets<T>(v: T): T {
  if (Array.isArray(v)) return v.map(stripSecrets) as unknown as T
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>)
      .filter(([k]) => !/token|password|secret|otp|hash|credential/i.test(k))
      .map(([k, x]) => [k, stripSecrets(x)])) as T
  }
  return v
}

/** Call after a SUCCESSFUL ONLINE sign-in, only when the person ticked the opt-in. No-op unless the build enables the feature. */
export async function rememberForOffline(p: { email: string; password: string; user: User; company: Company }): Promise<boolean> {
  if (!OFFLINE_LOGIN_ENABLED) return false
  const email = norm(p.email)
  const salt = (globalThis as any).crypto.getRandomValues(new Uint8Array(16)) as Uint8Array
  const rec: AccountRecord = {
    key: `${email}|${p.company.id}`, email, company_id: p.company.id,
    salt: b64(salt), iterations: PBKDF2_ITERATIONS, verifier: await derive(p.password, salt, PBKDF2_ITERATIONS),
    user: stripSecrets(p.user), company: stripSecrets(p.company), verified_at: Date.now(), failed_attempts: 0, locked_until: 0,
  }
  await withDb(db => db.put('accounts', rec))
  return true
}

export type OfflineLoginResult =
  | { ok: true; user: User; company: Company }
  | { ok: false; reason: 'disabled' | 'no_account' | 'bad_password' | 'expired' | 'locked'; retryAfterMs?: number; attemptsLeft?: number }

/** Verify an email + password against the device-local verifier. Never contacts the server. */
export async function offlineLogin(emailIn: string, password: string, now = Date.now()): Promise<OfflineLoginResult> {
  if (!OFFLINE_LOGIN_ENABLED) return { ok: false, reason: 'disabled' }
  return withDb(db => offlineLoginIn(db, emailIn, password, now))
}

async function offlineLoginIn(db: Awaited<ReturnType<typeof open>>, emailIn: string, password: string, now: number): Promise<OfflineLoginResult> {
  const recs = await db.getAllFromIndex('accounts', 'email', norm(emailIn))
  if (recs.length === 0) return { ok: false, reason: 'no_account' }
  // one device may hold the same email for several companies: the password decides which record opens
  for (const rec of recs) {
    if (rec.locked_until > now) return { ok: false, reason: 'locked', retryAfterMs: rec.locked_until - now }
  }
  for (const rec of recs) {
    const ok = safeEqual(await derive(password, unb64(rec.salt), rec.iterations), rec.verifier)
    if (!ok) continue
    if (now - rec.verified_at > OFFLINE_SESSION_MAX_AGE_MS) return { ok: false, reason: 'expired' }
    await db.put('accounts', { ...rec, failed_attempts: 0, locked_until: 0 })
    return { ok: true, user: restrictedUser(rec.user), company: rec.company }
  }
  // wrong password: count against every record of this email (the attacker does not choose the company)
  let attemptsLeft = MAX_FAILED_ATTEMPTS
  for (const rec of recs) {
    const failed = rec.failed_attempts + 1
    attemptsLeft = Math.min(attemptsLeft, MAX_FAILED_ATTEMPTS - failed)
    await db.put('accounts', { ...rec, failed_attempts: failed, locked_until: failed >= MAX_FAILED_ATTEMPTS ? now + LOCK_MS : 0 })
  }
  return attemptsLeft <= 0 ? { ok: false, reason: 'locked', retryAfterMs: LOCK_MS } : { ok: false, reason: 'bad_password', attemptsLeft }
}

export async function hasOfflineAccount(email: string): Promise<boolean> {
  if (!OFFLINE_LOGIN_ENABLED || !email) return false
  try { return (await withDb(db => db.getAllFromIndex('accounts', 'email', norm(email)))).length > 0 } catch { return false }
}

/** Remove this device's offline access for an account. Deliberately does NOT touch queued transactions — those belong to the
 *  company database and must survive logout / company switch until they have synced or the person discards them. */
export async function forgetOfflineAccount(email: string, companyId?: string): Promise<void> {
  await withDb(async db => {
    for (const r of await db.getAllFromIndex('accounts', 'email', norm(email))) if (!companyId || r.company_id === companyId) await db.delete('accounts', r.key)
  })
}

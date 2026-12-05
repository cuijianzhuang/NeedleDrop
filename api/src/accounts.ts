// User accounts (ACCOUNTS.md, batch 1): email-code login, multi-identity
// accounts, HMAC user sessions. Batch 1 ships the email provider only;
// GitHub user login (batch 2) plugs into the same identities table.
//
// Storage is D1 (users / user_identities / email_codes / favorites).
// Tables are created lazily (CREATE TABLE IF NOT EXISTS) so a deploy
// needs no manual migration; api/schema.sql carries the same DDL for
// fresh installs.

export interface AccountsEnv {
  DB: D1Database
  SESSION_SECRET: string
}

export interface AccountUser {
  id: string
  displayName: string
  createdAt: number
}

export interface UserIdentity {
  provider: string
  providerUid: string
  label: string
}

const USER_SESSION_TTL_SECONDS = 30 * 24 * 3600
const CODE_TTL_MS = 10 * 60_000
const CODE_MAX_ATTEMPTS = 5
const CODE_RESEND_SECONDS = 60
const CODE_PER_EMAIL_PER_HOUR = 5
const CODE_PER_IP_PER_HOUR = 20

// ------------------------------------------------------------ tables

let tablesEnsured = false

export async function ensureAccountTables(db: D1Database): Promise<void> {
  if (tablesEnsured) return
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL DEFAULT 0
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS user_identities (
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      provider_uid TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      PRIMARY KEY (provider, provider_uid)
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS email_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      ip TEXT NOT NULL DEFAULT '',
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS email_code_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL,
      ip TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS favorites (
      user_id TEXT NOT NULL,
      ref TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      artist TEXT NOT NULL DEFAULT '',
      cover TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, ref)
    )`),
  ])
  tablesEnsured = true
}

// ------------------------------------------------------------ crypto helpers

const encoder = new TextEncoder()

function base64urlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64urlDecode(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function hmacSha256(key: string, data: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(data)))
}

// ------------------------------------------------------------ validation

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase()
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email) && email.length <= 254
}

/** Display names follow the guest-nickname rules, plus room safety. */
export function validateDisplayName(raw: string): { ok: true; name: string } | { ok: false; error: string } {
  const name = raw.trim().replace(/\s+/g, ' ')
  if (!name) return { ok: false, error: '昵称不能为空' }
  if ([...name].length > 24) return { ok: false, error: '昵称最多 24 个字' }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return { ok: false, error: '昵称含不可用字符' }
  return { ok: true, name }
}

// ------------------------------------------------------------ user sessions

export async function mintUserSession(secret: string, userId: string, now = Date.now()): Promise<string> {
  const payload = base64urlEncode(
    encoder.encode(
      JSON.stringify({ uid: userId, exp: Math.floor(now / 1000) + USER_SESSION_TTL_SECONDS }),
    ),
  )
  const signature = base64urlEncode(await hmacSha256(secret, payload))
  return `${payload}.${signature}`
}

export async function verifyUserSession(
  secret: string,
  token: string,
  now = Date.now(),
): Promise<string | null> {
  const [payload, signature] = (token || '').split('.')
  if (!payload || !signature) return null
  const expected = base64urlEncode(await hmacSha256(secret, payload))
  if (expected !== signature) return null
  try {
    const data = JSON.parse(new TextDecoder().decode(base64urlDecode(payload))) as {
      uid?: string
      exp?: number
    }
    if (!data.uid || !data.exp || data.exp <= Math.floor(now / 1000)) return null
    return data.uid
  } catch {
    return null
  }
}

export const USER_SESSION_COOKIE = 'nd_user'
export const USER_SESSION_MAX_AGE = USER_SESSION_TTL_SECONDS

// ------------------------------------------------------------ mail (Resend)

export interface MailConfig {
  apiKey: string
  from: string
  apiBase: string
}

export async function getMailConfig(db: D1Database): Promise<MailConfig | null> {
  const rows = await db
    .prepare("SELECT key, value FROM site_config WHERE key IN ('mail:resend_api_key', 'mail:from', 'mail:api_base')")
    .all<{ key: string; value: string }>()
  const map = new Map(rows.results.map((r) => [r.key, r.value]))
  const apiKey = (map.get('mail:resend_api_key') || '').trim()
  const from = (map.get('mail:from') || '').trim()
  if (!apiKey || !from) return null
  return { apiKey, from, apiBase: (map.get('mail:api_base') || 'https://api.resend.com').replace(/\/$/, '') }
}

export async function sendLoginCode(cfg: MailConfig, to: string, code: string): Promise<boolean> {
  try {
    const res = await fetch(`${cfg.apiBase}/emails`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: cfg.from,
        to: [to],
        subject: 'NeedleDrop 登录验证码',
        text: `你的 NeedleDrop 登录验证码是 ${code}（10 分钟内有效）。\n如果不是你本人操作，忽略这封邮件即可。`,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    return res.ok
  } catch {
    return false
  }
}

// ------------------------------------------------------------ users

async function uniquifyDisplayName(db: D1Database, base: string): Promise<string> {
  const valid = validateDisplayName(base)
  const stem = valid.ok ? valid.name : '用户'
  let candidate = stem
  for (let n = 2; ; n++) {
    const clash = await db
      .prepare('SELECT id FROM users WHERE LOWER(display_name) = LOWER(?)')
      .bind(candidate)
      .first<{ id: string }>()
    if (!clash) return candidate
    candidate = `${stem}${n}`
  }
}

export interface FavoriteSong {
  ref: string
  title: string
  artist: string
  cover: string
  createdAt: number
}

export async function listFavorites(db: D1Database, userId: string): Promise<FavoriteSong[]> {
  await ensureAccountTables(db)
  const rows = await db
    .prepare(
      `SELECT ref, title, artist, cover, created_at FROM favorites
        WHERE user_id = ? ORDER BY created_at DESC LIMIT 500`,
    )
    .bind(userId)
    .all<{ ref: string; title: string; artist: string; cover: string; created_at: number }>()
  return (rows.results ?? []).map((r) => ({
    ref: r.ref,
    title: r.title,
    artist: r.artist,
    cover: r.cover,
    createdAt: r.created_at,
  }))
}

export async function addFavorite(
  db: D1Database,
  userId: string,
  song: { ref: string; title: string; artist: string; cover: string },
  now: number,
): Promise<void> {
  await ensureAccountTables(db)
  await db
    .prepare(
      `INSERT INTO favorites (user_id, ref, title, artist, cover, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, ref) DO UPDATE SET
         title = excluded.title, artist = excluded.artist, cover = excluded.cover`,
    )
    .bind(userId, song.ref, song.title, song.artist, song.cover, now)
    .run()
}

export async function removeFavorite(db: D1Database, userId: string, ref: string): Promise<void> {
  await ensureAccountTables(db)
  await db.prepare(`DELETE FROM favorites WHERE user_id = ? AND ref = ?`).bind(userId, ref).run()
}

export async function getUser(db: D1Database, id: string): Promise<AccountUser | null> {
  const row = await db
    .prepare('SELECT id, display_name, created_at FROM users WHERE id = ?')
    .bind(id)
    .first<{ id: string; display_name: string; created_at: number }>()
  return row ? { id: row.id, displayName: row.display_name, createdAt: row.created_at } : null
}

export async function listIdentities(db: D1Database, userId: string): Promise<UserIdentity[]> {
  const { results } = await db
    .prepare('SELECT provider, provider_uid, label FROM user_identities WHERE user_id = ? ORDER BY created_at')
    .bind(userId)
    .all<{ provider: string; provider_uid: string; label: string }>()
  return results.map((r) => ({ provider: r.provider, providerUid: r.provider_uid, label: r.label }))
}

/** Find the user behind an identity, or create user + identity. */
export async function findOrCreateByIdentity(
  db: D1Database,
  provider: string,
  providerUid: string,
  label: string,
  suggestedName: string,
  now: number,
): Promise<AccountUser> {
  const existing = await db
    .prepare('SELECT user_id FROM user_identities WHERE provider = ? AND provider_uid = ?')
    .bind(provider, providerUid)
    .first<{ user_id: string }>()
  if (existing) {
    await db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(now, existing.user_id).run()
    const user = await getUser(db, existing.user_id)
    if (user) return user
  }
  const id = crypto.randomUUID()
  const displayName = await uniquifyDisplayName(db, suggestedName)
  await db.batch([
    db.prepare('INSERT INTO users (id, display_name, created_at, last_login_at) VALUES (?, ?, ?, ?)').bind(id, displayName, now, now),
    db.prepare('INSERT INTO user_identities (user_id, provider, provider_uid, label, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, provider, providerUid, label, now),
  ])
  return { id, displayName, createdAt: now }
}

export type RenameResult = { ok: true; user: AccountUser } | { ok: false; error: string }

export async function renameUser(db: D1Database, userId: string, rawName: string): Promise<RenameResult> {
  const valid = validateDisplayName(rawName)
  if (!valid.ok) return valid
  const clash = await db
    .prepare('SELECT id FROM users WHERE LOWER(display_name) = LOWER(?) AND id != ?')
    .bind(valid.name, userId)
    .first<{ id: string }>()
  if (clash) return { ok: false, error: '该昵称已被注册，换一个试试' }
  await db.prepare('UPDATE users SET display_name = ? WHERE id = ?').bind(valid.name, userId).run()
  const user = await getUser(db, userId)
  return user ? { ok: true, user } : { ok: false, error: '账户不存在' }
}

// ------------------------------------------------------------ email codes

export function generateLoginCode(): string {
  const buf = new Uint32Array(1)
  crypto.getRandomValues(buf)
  return String(buf[0] % 1_000_000).padStart(6, '0')
}

export async function hashLoginCode(email: string, code: string): Promise<string> {
  return sha256Hex(`nd-login:${normalizeEmail(email)}:${code}`)
}

export type RequestCodeResult =
  | { ok: true }
  | { ok: false; error: 'mail_not_configured' | 'rate_limited' | 'mail_send_failed' }

export async function requestEmailCode(
  env: AccountsEnv,
  rawEmail: string,
  ip: string,
  now = Date.now(),
): Promise<RequestCodeResult> {
  await ensureAccountTables(env.DB)
  const email = normalizeEmail(rawEmail)
  const cfg = await getMailConfig(env.DB)
  if (!cfg) return { ok: false, error: 'mail_not_configured' }
  // Rate limits read the append-only request log, NOT email_codes:
  // a successful verify deletes the code rows, and limits measured
  // on them would reset with it.
  const hourAgo = now - 3600_000
  const last = await env.DB
    .prepare('SELECT created_at FROM email_code_requests WHERE email = ? ORDER BY id DESC LIMIT 1')
    .bind(email)
    .first<{ created_at: number }>()
  if (last && now - last.created_at < CODE_RESEND_SECONDS * 1000) {
    return { ok: false, error: 'rate_limited' }
  }
  const perEmail = await env.DB
    .prepare('SELECT COUNT(*) AS n FROM email_code_requests WHERE email = ? AND created_at > ?')
    .bind(email, hourAgo)
    .first<{ n: number }>()
  if ((perEmail?.n ?? 0) >= CODE_PER_EMAIL_PER_HOUR) return { ok: false, error: 'rate_limited' }
  if (ip) {
    const perIp = await env.DB
      .prepare('SELECT COUNT(*) AS n FROM email_code_requests WHERE ip = ? AND created_at > ?')
      .bind(ip, hourAgo)
      .first<{ n: number }>()
    if ((perIp?.n ?? 0) >= CODE_PER_IP_PER_HOUR) return { ok: false, error: 'rate_limited' }
  }
  const logged = await env.DB
    .prepare('INSERT INTO email_code_requests (email, ip, created_at) VALUES (?, ?, ?)')
    .bind(email, ip, now)
    .run()
  const code = generateLoginCode()
  const codeHash = await hashLoginCode(email, code)
  const inserted = await env.DB
    .prepare('INSERT INTO email_codes (email, code_hash, ip, attempts, expires_at, created_at) VALUES (?, ?, ?, 0, ?, ?)')
    .bind(email, codeHash, ip, now + CODE_TTL_MS, now)
    .run()
  const sent = await sendLoginCode(cfg, email, code)
  if (!sent) {
    // Roll both rows back so a broken mail channel doesn't eat the
    // sender's rate-limit budget.
    await env.DB.batch([
      env.DB.prepare('DELETE FROM email_codes WHERE id = ?').bind(inserted.meta.last_row_id),
      env.DB.prepare('DELETE FROM email_code_requests WHERE id = ?').bind(logged.meta.last_row_id),
    ])
    return { ok: false, error: 'mail_send_failed' }
  }
  return { ok: true }
}

export type VerifyCodeResult =
  | { ok: true; user: AccountUser }
  | { ok: false; error: 'code_invalid' | 'code_expired' | 'too_many_attempts' }

export async function verifyEmailCode(
  env: AccountsEnv,
  rawEmail: string,
  code: string,
  now = Date.now(),
): Promise<VerifyCodeResult> {
  await ensureAccountTables(env.DB)
  const email = normalizeEmail(rawEmail)
  const row = await env.DB
    .prepare('SELECT id, code_hash, attempts, expires_at FROM email_codes WHERE email = ? ORDER BY id DESC LIMIT 1')
    .bind(email)
    .first<{ id: number; code_hash: string; attempts: number; expires_at: number }>()
  if (!row) return { ok: false, error: 'code_invalid' }
  if (row.expires_at <= now) {
    await env.DB.prepare('DELETE FROM email_codes WHERE id = ?').bind(row.id).run()
    return { ok: false, error: 'code_expired' }
  }
  if (row.attempts >= CODE_MAX_ATTEMPTS) return { ok: false, error: 'too_many_attempts' }
  const expected = await hashLoginCode(email, code.trim())
  if (expected !== row.code_hash) {
    await env.DB
      .prepare('UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?')
      .bind(row.id)
      .run()
    return { ok: false, error: 'code_invalid' }
  }
  await env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(email).run()
  const suggested = email.split('@')[0] || '用户'
  const user = await findOrCreateByIdentity(env.DB, 'email', email, email, suggested, now)
  return { ok: true, user }
}

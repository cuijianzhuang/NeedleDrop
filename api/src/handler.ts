import {
  neteaseAccount,
  neteaseAlbum,
  neteaseLyric,
  neteasePersonalFm,
  neteasePlaylist,
  neteaseQrCheck,
  neteaseQrKey,
  neteaseSearch,
  neteaseSongUrl, neteaseSongCover } from './netease'
import { fetchUmamiStats, type UmamiConfig } from './stats'
import { createRoom, roomInfo, closeRoom, roomStub } from './together'
import {
  ensureAccountTables,
  getMailConfig,
  getUser,
  isValidEmail,
  addFavorite,
  listFavorites,
  listIdentities,
  removeFavorite,
  mintUserSession,
  normalizeEmail,
  renameUser,
  requestEmailCode,
  verifyEmailCode,
  verifyUserSession,
  USER_SESSION_COOKIE,
  USER_SESSION_MAX_AGE,
  type AccountUser,
} from './accounts'
import {
  isMetingServer,
  metingDurationSeconds,
  metingLyric,
  metingProxyFetch,
  metingSongUrl,
  metingTracks,
  MetingError,
  type MetingConfig,
  type MetingServer,
  type MetingTrack,
} from './meting'

// NeedleDrop backend — part of the single Worker deployment (the
// Worker also serves the frontend from static assets; see index.ts).
//
// Public reads serve the published snapshots from R2; the frontend falls
// back to its bundled files whenever the API or a snapshot is missing,
// so the public site never depends on the backend being up.
//
// Admin (A2): single-admin password + TOTP auth (ADMIN.md §4 option A).
// The password hash and TOTP secret live in D1 (site_config rows under
// the `admin:` prefix, never exposed through the config snapshot); the
// first-run setup is gated by the ADMIN_SETUP_TOKEN secret. Sessions
// are HMAC-signed tokens in an HttpOnly cookie, signed with the
// SESSION_SECRET secret. Both are Worker secrets.

export interface Env {
  DB: D1Database
  MEDIA: R2Bucket
  /** Listen Together rooms (one Durable Object per room). */
  TOGETHER_ROOMS: DurableObjectNamespace
  SESSION_SECRET: string
  ADMIN_SETUP_TOKEN: string
  /** Optional QR-login relay on the owner's VPS (see relay/). When
   *  both are set, QR key/check calls delegate there — sessions
   *  minted from Cloudflare egress get risk-blocked by NetEase at
   *  confirm time; a normal VPS session confirms fine. */
  QR_RELAY_URL?: string
  QR_RELAY_SECRET?: string
}

const LIBRARY_SNAPSHOT_KEY = 'snapshots/library.json'
const CONFIG_SNAPSHOT_KEY = 'snapshots/config.json'
const SESSION_COOKIE = 'nd_session'
const SESSION_TTL_SECONDS = 7 * 24 * 3600
const LOGIN_MAX_FAILS = 5
const LOGIN_WINDOW_MINUTES = 10
const KEEP_VERSIONS = 10

// ---------------------------------------------------------------- utils

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') || '*'
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  }
}

function json(request: Request, body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      // API answers depend on the session cookie and are frequently
      // state-changing; no cache (browser, service worker or edge)
      // may hold on to them.
      'Cache-Control': 'no-store',
      ...corsHeaders(request),
      ...extra,
    },
  })
}

async function audit(env: Env, action: string, detail = ''): Promise<void> {
  try {
    await env.DB.prepare('INSERT INTO audit_log (action, detail) VALUES (?, ?)')
      .bind(action, detail.slice(0, 500))
      .run()
  } catch {
    // Auditing must never break the request it describes.
  }
}

// ------------------------------------------------------- crypto helpers

const encoder = new TextEncoder()

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function base64urlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64urlDecode(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

async function hmacSha256(key: string, data: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(data)))
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100_000, hash: 'SHA-256' }, key, 256)
  return `pbkdf2$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(bits))}`
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 3 || parts[0] !== 'pbkdf2') return false
  const salt = new Uint8Array(parts[1].match(/.{2}/g)!.map((h) => parseInt(h, 16)))
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100_000, hash: 'SHA-256' }, key, 256)
  return bytesToHex(new Uint8Array(bits)) === parts[2]
}

// ------------------------------------------------------------ TOTP


// ---------------------------------------------------------- sessions

async function issueSession(env: Env): Promise<string> {
  const payload = base64urlEncode(encoder.encode(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS })))
  const signature = base64urlEncode(await hmacSha256(env.SESSION_SECRET, payload))
  return `${payload}.${signature}`
}

async function hasValidSession(request: Request, env: Env): Promise<boolean> {
  const cookie = request.headers.get('Cookie') || ''
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`))
  if (!match) return false
  const [payload, signature] = match[1].split('.')
  if (!payload || !signature) return false
  const expected = base64urlEncode(await hmacSha256(env.SESSION_SECRET, payload))
  if (expected !== signature) return false
  try {
    const data = JSON.parse(new TextDecoder().decode(base64urlDecode(payload))) as { exp: number }
    return data.exp > Math.floor(Date.now() / 1000)
  } catch {
    return false
  }
}

function sessionCookieHeader(token: string, maxAge: number): string {
  // Same-origin (Pages Functions), so a first-party Lax cookie works.
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
}

// ------------------------------------------------------ config access

async function getConfigValue(env: Env, key: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT value FROM site_config WHERE key = ?').bind(key).first<{ value: string }>()
  return row?.value ?? null
}

async function setConfigValue(env: Env, key: string, value: string): Promise<void> {
  await env.DB.prepare('INSERT OR REPLACE INTO site_config (key, value) VALUES (?, ?)').bind(key, value).run()
}

/** Public site config = site_config rows without the admin: prefix. */
async function readPublicConfig(env: Env): Promise<Record<string, string>> {
  const { results } = await env.DB.prepare(
    "SELECT key, value FROM site_config WHERE key NOT LIKE 'admin:%' AND key NOT LIKE 'netease:%' AND key NOT LIKE 'meting:%' AND key NOT LIKE 'umami:%' AND key NOT LIKE 'github:%' AND key NOT LIKE 'mail:%'",
  ).all<{ key: string; value: string }>()
  const config: Record<string, string> = {}
  for (const row of results) config[row.key] = row.value
  return config
}

// ----------------------------------------------------- github login

const GITHUB_STATE_COOKIE = 'nd_gh_state'

interface GithubConfig {
  clientId: string
  clientSecret: string
  adminLogin: string
}

/** GitHub OAuth app credentials + the one allowed account, stored
 *  as server-side secrets (never published, never sent down). */
async function getGithubConfig(env: Env): Promise<GithubConfig | null> {
  const clientId = ((await getConfigValue(env, 'github:client_id')) || '').trim()
  const clientSecret = ((await getConfigValue(env, 'github:client_secret')) || '').trim()
  const adminLogin = ((await getConfigValue(env, 'github:admin_login')) || '').trim()
  if (!clientId || !clientSecret || !adminLogin) return null
  return { clientId, clientSecret, adminLogin }
}

interface PendingGithubState {
  s: string
  t: number
}
const GITHUB_STATE_TTL_MS = 600_000
const GITHUB_STATE_SLOTS = 5

/** Pending OAuth states, kept as a small list rather than a single
 *  slot: with one slot, re-clicking the login button, a second tab,
 *  or a stale authorize page left open from an earlier attempt all
 *  rotated the slot and the in-flight callback failed its check
 *  (seen live in the audit log). Up to five flows may be in flight;
 *  each state is single-use and dies with GitHub's own 10-minute
 *  code lifetime. */
async function readGithubStates(env: Env): Promise<PendingGithubState[]> {
  try {
    const list = JSON.parse(((await getConfigValue(env, 'github:oauth_states')) || '[]')) as PendingGithubState[]
    return Array.isArray(list)
      ? list.filter((x) => x && typeof x.s === 'string' && typeof x.t === 'number')
      : []
  } catch {
    return []
  }
}

async function writeGithubStates(env: Env, list: PendingGithubState[]): Promise<void> {
  await setConfigValue(env, 'github:oauth_states', JSON.stringify(list.slice(-GITHUB_STATE_SLOTS)))
}

/** The allowlist check: exactly one GitHub account may sign in
 *  (logins are case-insensitive on GitHub). */
export function githubLoginAllowed(configured: string, actual: string): boolean {
  const want = configured.trim().toLowerCase()
  return want !== '' && want === actual.trim().toLowerCase()
}

function githubStateCookie(state: string, maxAge: number): string {
  return `${GITHUB_STATE_COOKIE}=${state}; Path=/api/admin/github; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
}

async function handleGithubLogin(request: Request, env: Env): Promise<Response> {
  const cfg = await getGithubConfig(env)
  if (!cfg) {
    return new Response('github login is not configured', {
      status: 404,
      // Don't let a "not configured" answer stick around once the
      // owner fills the credentials in.
      headers: { 'Cache-Control': 'no-store' },
    })
  }
  const state = bytesToHex(crypto.getRandomValues(new Uint8Array(16)))
  // The state lives server-side: a cookie-only check proved fragile
  // in the wild — browsers can drop the cookie across the cross-site
  // round trip and the login then bounces. The cookie is still set
  // as a second factor.
  const now = Date.now()
  const pending = (await readGithubStates(env)).filter((x) => now - x.t < GITHUB_STATE_TTL_MS)
  pending.push({ s: state, t: now })
  await writeGithubStates(env, pending)
  await setConfigValue(env, 'github:oauth_state', '')
  const authorize = new URL('https://github.com/login/oauth/authorize')
  authorize.searchParams.set('client_id', cfg.clientId)
  authorize.searchParams.set('redirect_uri', `${new URL(request.url).origin}/api/admin/github/callback`)
  authorize.searchParams.set('scope', 'read:user')
  authorize.searchParams.set('state', state)
  const headers = new Headers({ Location: authorize.toString() })
  // A redirect that carries a one-time state must never be cached:
  // a replayed copy sends the browser back to GitHub with a state
  // the server has already rotated away.
  headers.set('Cache-Control', 'no-store')
  headers.append('Set-Cookie', githubStateCookie(state, 600))
  return new Response(null, { status: 302, headers })
}

async function handleGithubCallback(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const fail = async (reason: string, detail = ''): Promise<Response> => {
    await audit(env, 'admin.login_github_failed', detail || reason)
    const headers = new Headers({ Location: `/admin?gh_error=${encodeURIComponent(reason)}` })
    // Keep the failure out of every cache. A stored copy would be
    // replayed while the query string still matched, so the user got
    // bounced to the same stale error (or to '/' once the cached
    // body was a redirect) on every retry.
    headers.set('Cache-Control', 'no-store')
    headers.append('Set-Cookie', githubStateCookie('', 0))
    return new Response(null, { status: 302, headers })
  }
  const cfg = await getGithubConfig(env)
  if (!cfg) return fail('not_configured')
  const code = url.searchParams.get('code') || ''
  const state = url.searchParams.get('state') || ''
  const cookie = request.headers.get('Cookie') || ''
  const stateCookie = cookie.match(new RegExp(`(?:^|;\\s*)${GITHUB_STATE_COOKIE}=([^;]+)`))?.[1] || ''
  const now = Date.now()
  const pending = await readGithubStates(env)
  const hit = state ? pending.find((x) => x.s === state) : undefined
  const cookieMatch = !!state && state === stateCookie
  if (!code || !state || (!hit && !cookieMatch)) {
    const why = !state ? 'state:missing' : pending.length ? 'state:mismatch' : 'state:empty'
    return fail('state', why)
  }
  if (hit && now - hit.t >= GITHUB_STATE_TTL_MS) return fail('state', 'state:expired')
  // One-time use: a replayed callback must not mint a second session.
  if (hit) {
    await writeGithubStates(env, pending.filter((x) => x.s !== state && now - x.t < GITHUB_STATE_TTL_MS))
  }
  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: `${url.origin}/api/admin/github/callback`,
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)
  // GitHub answers credential problems with a 401 JSON body and an
  // expired/reused code with a 200 body carrying `error` — parse
  // either way and keep the code: 'token' alone cannot tell a wrong
  // secret from a stale code.
  const tokenBody = tokenRes
    ? ((await tokenRes.json().catch(() => null)) as { access_token?: string; error?: string } | null)
    : null
  if (!tokenBody?.access_token) {
    const ghError = tokenBody?.error || `http_${tokenRes?.status ?? 0}`
    return fail(`token:${ghError}`, ghError)
  }
  const userRes = await fetch('https://api.github.com/user', {
    headers: {
      authorization: `Bearer ${tokenBody.access_token}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'NeedleDrop',
    },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)
  const user = userRes?.ok ? ((await userRes.json().catch(() => null)) as { login?: string } | null) : null
  const login = user?.login || ''
  if (!login || !githubLoginAllowed(cfg.adminLogin, login)) return fail('not_allowed', login || 'unknown')
  await audit(env, 'admin.login_github', login)
  const headers = new Headers({ Location: '/admin' })
  // This response sets the session cookie: caching it would hand the
  // session to whoever the cache is served to next.
  headers.set('Cache-Control', 'no-store')
  headers.append('Set-Cookie', sessionCookieHeader(await issueSession(env), SESSION_TTL_SECONDS))
  headers.append('Set-Cookie', githubStateCookie('', 0))
  return new Response(null, { status: 302, headers })
}

// ---------------------------------------------------- snapshot build

function isAbsoluteRef(ref: string): boolean {
  // Source refs also pass through untouched: netease:<songId>
  // resolves via the native adapter, and the Meting sources
  // (tencent: / kugou: / qishui:) via /api/source/song-url —
  // all at play time, since the URLs are signed and short-lived.
  return (
    /^(https?:)?\/\//i.test(ref) ||
    ref.startsWith('/') ||
    ref.startsWith('data:') ||
    /^(netease|tencent|kugou|qishui):/.test(ref)
  )
}

/** Compose the library JSON in exactly the bundled file's shape, so the
 *  frontend cannot tell a published snapshot from the static file. */
async function buildLibrarySnapshot(env: Env): Promise<unknown> {
  const { results: albums } = await env.DB.prepare(
    'SELECT * FROM albums ORDER BY sort, id',
  ).all<Record<string, unknown>>()
  const out = []
  for (const album of albums) {
    const { results: tracks } = await env.DB.prepare(
      'SELECT * FROM tracks WHERE album_id = ? ORDER BY track_no, id',
    )
      .bind(album.id)
      .all<Record<string, unknown>>()
    const folder = String(album.folder || '')
    const artist = String(album.artist || '')
    const coverImage = String(album.cover_key || '')
    // Media refs are composed as ${R2_PUBLIC_URL}/<artist>/<folder>/<file>
    // — the layout the bundled library and the media bucket both use.
    // Composing from folder alone (the original bug) dropped the artist
    // segment and broke every published cover and song.
    const compose = (file: string) =>
      isAbsoluteRef(file)
        ? file
        : `\${R2_PUBLIC_URL}/${[artist, folder, file].filter(Boolean).join('/')}`
    out.push({
      id: String(album.id),
      folder,
      artist,
      title: String(album.title || ''),
      year: String(album.year || ''),
      coverImage,
      coverSrc: compose(coverImage),
      tracks: tracks.length,
      songs: tracks.map((track) => {
        const file = String(track.file_key || '')
        return {
          file,
          title: String(track.title || ''),
          track: Number(track.track_no) || 0,
          src: compose(file),
        }
      }),
    })
  }
  return { albums: out }
}

async function publishSnapshots(env: Env, note: string): Promise<number> {
  const library = await buildLibrarySnapshot(env)
  const config = await readPublicConfig(env)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const libraryKey = `snapshots/library-${stamp}.json`
  const configKey = `snapshots/config-${stamp}.json`
  const libraryJson = JSON.stringify(library)
  const configJson = JSON.stringify(config)
  const meta = { httpMetadata: { contentType: 'application/json' } }
  await env.MEDIA.put(libraryKey, libraryJson, meta)
  await env.MEDIA.put(configKey, configJson, meta)
  await env.MEDIA.put(LIBRARY_SNAPSHOT_KEY, libraryJson, meta)
  await env.MEDIA.put(CONFIG_SNAPSHOT_KEY, configJson, meta)
  const row = await env.DB.prepare('INSERT INTO publish_versions (note, snapshot_key) VALUES (?, ?) RETURNING id')
    .bind(note, libraryKey)
    .first<{ id: number }>()
  // Prune version files beyond the newest KEEP_VERSIONS.
  const { results: versions } = await env.DB.prepare(
    'SELECT id, snapshot_key FROM publish_versions ORDER BY id DESC',
  ).all<{ id: number; snapshot_key: string }>()
  for (const old of versions.slice(KEEP_VERSIONS)) {
    await env.MEDIA.delete(old.snapshot_key)
    await env.MEDIA.delete(old.snapshot_key.replace('library-', 'config-'))
    await env.DB.prepare('DELETE FROM publish_versions WHERE id = ?').bind(old.id).run()
  }
  return row?.id ?? 0
}

export interface PublishState {
  published: boolean
  albumChanges: number
  configChanges: number
  totalChanges: number
  lastVersion: { id: number; note: string; created_at: string } | null
}

/** Draft-vs-published diff, powering the console's publish status
 *  bar: the frontend only ever serves the published snapshots, so
 *  "did my edit go live?" needs this explicit answer. Albums are
 *  compared per id through the same builder publish uses; config
 *  per public key. */
export async function computePublishState(env: Env): Promise<PublishState> {
  const draftLibrary = (await buildLibrarySnapshot(env)) as { albums?: Record<string, unknown>[] }
  const draftConfig = await readPublicConfig(env)
  const libObj = await env.MEDIA.get(LIBRARY_SNAPSHOT_KEY)
  const pubLibrary = libObj
    ? (((await libObj.json().catch(() => null)) as { albums?: Record<string, unknown>[] } | null) ?? null)
    : null
  const cfgObj = await env.MEDIA.get(CONFIG_SNAPSHOT_KEY)
  const pubConfig = cfgObj
    ? (((await cfgObj.json().catch(() => null)) as Record<string, string> | null) ?? null)
    : null

  const byId = (albums: Record<string, unknown>[] = []) =>
    new Map(albums.map((a) => [String(a.id), JSON.stringify(a)]))
  const draftAlbums = byId(draftLibrary.albums)
  const pubAlbums = byId(pubLibrary?.albums)
  let albumChanges = 0
  for (const [id, json] of draftAlbums) if (pubAlbums.get(id) !== json) albumChanges++
  for (const id of pubAlbums.keys()) if (!draftAlbums.has(id)) albumChanges++

  const keys = new Set([...Object.keys(draftConfig), ...Object.keys(pubConfig ?? {})])
  let configChanges = 0
  for (const k of keys) if (draftConfig[k] !== pubConfig?.[k]) configChanges++

  const lastVersion = await env.DB.prepare(
    'SELECT id, note, created_at FROM publish_versions ORDER BY id DESC LIMIT 1',
  ).first<{ id: number; note: string; created_at: string }>().catch(() => null)

  return {
    published: !!pubLibrary,
    albumChanges,
    configChanges,
    totalChanges: albumChanges + configChanges,
    lastVersion: lastVersion ?? null,
  }
}

// --------------------------------------------------------- snapshots

async function serveSnapshot(request: Request, env: Env, key: string): Promise<Response> {
  const object = await env.MEDIA.get(key)
  if (!object) return json(request, { error: 'snapshot not published yet' }, 404)
  return new Response(object.body, {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=60, s-maxage=300',
      ETag: object.httpEtag,
      ...corsHeaders(request),
    },
  })
}

async function serveMedia(request: Request, env: Env, key: string): Promise<Response> {
  const object = await env.MEDIA.get(key)
  if (!object) return json(request, { error: 'not found' }, 404)
  return new Response(object.body, {
    headers: {
      'Content-Type': object.httpMetadata?.contentType || 'application/octet-stream',
      'Cache-Control': 'public, max-age=86400',
      ...corsHeaders(request),
    },
  })
}

// ------------------------------------------------------------ admin

async function handleSetup(request: Request, env: Env): Promise<Response> {
  if (await getConfigValue(env, 'admin:password_hash')) {
    return json(request, { error: 'already set up' }, 409)
  }
  const body = (await request.json().catch(() => ({}))) as { setupToken?: string; password?: string }
  if (!env.ADMIN_SETUP_TOKEN || body.setupToken !== env.ADMIN_SETUP_TOKEN) {
    return json(request, { error: 'invalid setup token' }, 403)
  }
  if (!body.password || body.password.length < 10) {
    return json(request, { error: 'password must be at least 10 characters' }, 400)
  }
  await setConfigValue(env, 'admin:password_hash', await hashPassword(body.password))
  await audit(env, 'admin.setup')
  return json(request, { ok: true })
}

async function handleLogin(request: Request, env: Env): Promise<Response> {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
  const windowStart = new Date(Date.now() - LOGIN_WINDOW_MINUTES * 60_000).toISOString().replace('T', ' ').slice(0, 19)
  const fails = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND ts > ?')
    .bind(ip, windowStart)
    .first<{ n: number }>()
  if ((fails?.n ?? 0) >= LOGIN_MAX_FAILS) {
    return json(request, { error: 'too many failed attempts, try again later' }, 429)
  }
  // Password-only login (the owner asked to drop the TOTP second
  // factor); the per-IP rate limit above stays as the brute-force guard.
  const body = (await request.json().catch(() => ({}))) as { password?: string }
  const hash = await getConfigValue(env, 'admin:password_hash')
  const ok = !!hash && !!body.password && (await verifyPassword(body.password, hash))
  if (!ok) {
    await env.DB.prepare('INSERT INTO login_attempts (ip) VALUES (?)').bind(ip).run()
    await audit(env, 'admin.login_failed', ip)
    return json(request, { error: 'invalid password' }, 401)
  }
  await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run()
  await audit(env, 'admin.login', ip)
  const token = await issueSession(env)
  return json(request, { ok: true }, 200, { 'Set-Cookie': sessionCookieHeader(token, SESSION_TTL_SECONDS) })
}

async function readDraft(env: Env): Promise<unknown> {
  // Two flat queries, grouped in memory — the previous per-album
  // track query made the admin's first paint wait on N+1 D1
  // round trips (one per album).
  const { results: albums } = await env.DB.prepare('SELECT * FROM albums ORDER BY sort, id').all<Record<string, unknown>>()
  const { results: tracks } = await env.DB.prepare('SELECT * FROM tracks ORDER BY track_no, id').all<Record<string, unknown>>()
  const byAlbum = new Map<string, Record<string, unknown>[]>()
  for (const track of tracks) {
    const list = byAlbum.get(track.album_id as string) ?? []
    list.push(track)
    byAlbum.set(track.album_id as string, list)
  }
  const out = albums.map((album) => ({ ...album, tracks: byAlbum.get(album.id as string) ?? [] }))
  return { albums: out, config: await readPublicConfig(env) }
}

async function handleAdmin(request: Request, env: Env, path: string): Promise<Response> {
  const url = new URL(request.url)
  // Public admin endpoints (setup + login + status).
  if (path === '/api/admin/setup' && request.method === 'POST') return handleSetup(request, env)
  if (path === '/api/admin/login' && request.method === 'POST') return handleLogin(request, env)
  if (path === '/api/admin/github/login' && request.method === 'GET') return handleGithubLogin(request, env)
  if (path === '/api/admin/github/callback' && request.method === 'GET') return handleGithubCallback(request, env)
  if (path === '/api/admin/status' && request.method === 'GET') {
    return json(request, {
      setupDone: !!(await getConfigValue(env, 'admin:password_hash')),
      authed: await hasValidSession(request, env),
      github: !!(await getGithubConfig(env)),
    })
  }

  // Everything else needs a session.
  if (!(await hasValidSession(request, env))) {
    return json(request, { error: 'unauthorized' }, 401)
  }

  if (path === '/api/admin/logout' && request.method === 'POST') {
    return json(request, { ok: true }, 200, { 'Set-Cookie': sessionCookieHeader('', 0) })
  }
  if (path === '/api/admin/together/rooms' && request.method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT code, name, owner_name, member_count, current_title, created_at, last_active_at
         FROM together_rooms WHERE closed_at IS NULL
        ORDER BY last_active_at DESC LIMIT 100`,
    ).all()
    return json(request, { rooms: results })
  }
  const togetherClose = path.match(/^\/api\/admin\/together\/rooms\/([A-Z0-9]+)\/close$/)
  if (togetherClose && request.method === 'POST') {
    await closeRoom(env, togetherClose[1])
    await audit(env, 'together.room_close', togetherClose[1])
    return json(request, { ok: true })
  }
  if (path === '/api/admin/netease/qr-key' && request.method === 'GET') {
    if (env.QR_RELAY_URL && env.QR_RELAY_SECRET) {
      try {
        const relay = await fetch(`${env.QR_RELAY_URL.replace(/\/+$/, '')}/qr/key`, {
          method: 'POST',
          headers: { 'x-relay-secret': env.QR_RELAY_SECRET },
          signal: AbortSignal.timeout(20000),
        })
        const data = (await relay.json()) as { key?: string; qrUrl?: string }
        if (relay.ok && data.key) {
          // The relay holds the session server-side; the client-side
          // session chain is unused in this mode.
          return json(request, { key: data.key, session: '', qrUrl: data.qrUrl })
        }
      } catch {
        // fall through to the built-in flow
      }
    }
    try {
      const { key, session } = await neteaseQrKey()
      return json(request, { key, session, qrUrl: `https://music.163.com/login?codekey=${key}` })
    } catch {
      return json(request, { error: 'netease qr key failed' }, 502)
    }
  }
  if (path === '/api/admin/netease/qr-check' && request.method === 'GET') {
    const key = url.searchParams.get('key') || ''
    const session = url.searchParams.get('session') || ''
    if (!key) return json(request, { error: 'key required' }, 400)
    if (env.QR_RELAY_URL && env.QR_RELAY_SECRET) {
      try {
        const relay = await fetch(
          `${env.QR_RELAY_URL.replace(/\/+$/, '')}/qr/check?key=${encodeURIComponent(key)}`,
          {
            headers: { 'x-relay-secret': env.QR_RELAY_SECRET },
            signal: AbortSignal.timeout(20000),
          },
        )
        const data = (await relay.json()) as { status?: number; cookie?: string }
        if (relay.ok && data.status === 803 && data.cookie) {
          await addNeteaseAccount(env, data.cookie, '')
          await audit(env, 'netease.login')
          const account = await neteaseAccount(data.cookie)
          return json(request, { status: 803, account })
        }
        if (relay.ok && typeof data.status === 'number') {
          return json(request, { status: data.status, session: '' })
        }
      } catch {
        // fall through to the built-in flow
      }
    }
    const result = await neteaseQrCheck(key, session)
    if (result.status === 803 && result.cookie) {
      await addNeteaseAccount(env, result.cookie, '')
      await audit(env, 'netease.login')
      const account = await neteaseAccount(result.cookie)
      // The authenticated session is stored server-side only; the
      // client just learns the login succeeded.
      return json(request, { status: 803, account })
    }
    return json(request, { status: result.status, session: result.session })
  }
  if (path === '/api/admin/netease/account' && request.method === 'GET') {
    const accounts = await readNeteaseAccounts(env)
    const account = accounts.length ? await neteaseAccount(accounts[0].cookie) : null
    return json(request, { account })
  }
  if (path === '/api/admin/netease/accounts' && request.method === 'GET') {
    // List the pool (never the cookies), refreshing each
    // profile so a lapsed login shows as invalid.
    const accounts = await readNeteaseAccounts(env)
    const out = []
    let changed = false
    for (const a of accounts) {
      const profile = await neteaseAccount(a.cookie).catch(() => null)
      if (
        profile &&
        (profile.nickname !== a.nickname || profile.avatar !== a.avatar || profile.vipType !== a.vipType)
      ) {
        a.nickname = profile.nickname
        a.avatar = profile.avatar
        a.vipType = profile.vipType
        changed = true
      }
      out.push(publicNeteaseAccount(a, !!profile))
    }
    if (changed) await writeNeteaseAccounts(env, accounts)
    return json(request, { accounts: out })
  }
  if (path === '/api/admin/netease/accounts' && request.method === 'POST') {
    const body = (await request.json().catch(() => null)) as { cookie?: string; label?: string } | null
    const cookie = (body?.cookie || '').trim()
    if (!cookie || !cookie.includes('MUSIC_U')) {
      return json(request, { error: 'cookie 里没有 MUSIC_U，可能复制不完整' }, 400)
    }
    const profile = await neteaseAccount(cookie)
    if (!profile) {
      return json(request, { error: 'cookie 无效或已过期，重新登录网易云后再复制' }, 400)
    }
    const entry = await addNeteaseAccount(env, cookie, (body?.label || '').trim())
    await audit(env, 'netease.account_add')
    return json(request, { account: publicNeteaseAccount(entry, true) })
  }
  const neAccountMatch = path.match(/^\/api\/admin\/netease\/accounts\/(.+)$/)
  if (neAccountMatch && request.method === 'DELETE') {
    const id = decodeURIComponent(neAccountMatch[1])
    const accounts = await readNeteaseAccounts(env)
    const next = accounts.filter((a) => a.id !== id)
    if (next.length !== accounts.length) {
      await writeNeteaseAccounts(env, next)
      await audit(env, 'netease.account_remove')
    }
    return json(request, { ok: true })
  }
  if (neAccountMatch && request.method === 'POST' && neAccountMatch[1].endsWith('/primary')) {
    const id = decodeURIComponent(neAccountMatch[1].slice(0, -'/primary'.length))
    const accounts = await readNeteaseAccounts(env)
    const idx = accounts.findIndex((a) => a.id === id)
    if (idx > 0) {
      const [entry] = accounts.splice(idx, 1)
      accounts.unshift(entry)
      await writeNeteaseAccounts(env, accounts)
      await audit(env, 'netease.account_primary')
    }
    return json(request, { ok: true })
  }
  if (path === '/api/admin/netease/cookie' && request.method === 'POST') {
    const body = (await request.json().catch(() => null)) as { cookie?: string } | null
    const cookie = (body?.cookie || '').trim()
    if (!cookie || !cookie.includes('MUSIC_U')) {
      return json(request, { error: 'cookie 里没有 MUSIC_U，可能复制不完整' }, 400)
    }
    const account = await neteaseAccount(cookie)
    if (!account) {
      return json(request, { error: 'cookie 无效或已过期，重新登录网易云后再复制' }, 400)
    }
    await addNeteaseAccount(env, cookie, '')
    await audit(env, 'netease.login_cookie')
    return json(request, { account })
  }
  if (path === '/api/admin/netease/logout' && request.method === 'POST') {
    await writeNeteaseAccounts(env, [])
    await audit(env, 'netease.logout')
    return json(request, { ok: true })
  }
  if (path === '/api/admin/umami' && request.method === 'GET') {
    return json(request, {
      hasApiKey: !!((await getConfigValue(env, 'umami:api_key')) || '').trim(),
      hasLogin: !!(
        ((await getConfigValue(env, 'umami:username')) || '').trim() &&
        ((await getConfigValue(env, 'umami:password')) || '').trim()
      ),
    })
  }
  if (path === '/api/admin/umami' && request.method === 'POST') {
    const body = (await request.json().catch(() => null)) as {
      apiKey?: string
      username?: string
      password?: string
    } | null
    if (body?.apiKey?.trim()) await setConfigValue(env, 'umami:api_key', body.apiKey.trim())
    if (body?.username?.trim()) await setConfigValue(env, 'umami:username', body.username.trim())
    if (body?.password?.trim()) await setConfigValue(env, 'umami:password', body.password.trim())
    statsCache = null
    await audit(env, 'umami.config')
    return json(request, { ok: true })
  }
  if (path === '/api/admin/umami/test' && request.method === 'POST') {
    const cfg = await getUmamiConfig(env)
    if (!cfg) return json(request, { error: '先填 Umami 脚本地址 + 站点 ID，并保存账号密码或 API Key' }, 400)
    try {
      return json(request, { ok: true, stats: await fetchUmamiStats(cfg) })
    } catch (e) {
      return json(request, { error: e instanceof Error ? e.message : 'umami request failed' }, 502)
    }
  }
  if (path === '/api/admin/github' && request.method === 'GET') {
    const cfg = await getGithubConfig(env)
    return json(request, {
      hasClientId: !!((await getConfigValue(env, 'github:client_id')) || '').trim(),
      hasClientSecret: !!((await getConfigValue(env, 'github:client_secret')) || '').trim(),
      adminLogin: ((await getConfigValue(env, 'github:admin_login')) || '').trim(),
      configured: !!cfg,
    })
  }
  if (path === '/api/admin/github' && request.method === 'POST') {
    const body = (await request.json().catch(() => null)) as {
      clientId?: string
      clientSecret?: string
      adminLogin?: string
    } | null
    if (body?.clientId?.trim()) await setConfigValue(env, 'github:client_id', body.clientId.trim())
    if (body?.clientSecret?.trim()) await setConfigValue(env, 'github:client_secret', body.clientSecret.trim())
    if (body?.adminLogin?.trim()) await setConfigValue(env, 'github:admin_login', body.adminLogin.trim().replace(/^@/, ''))
    await audit(env, 'github.config')
    return json(request, { ok: true })
  }
  if (path === '/api/admin/meting' && request.method === 'GET') {
    return json(request, {
      url: (await getConfigValue(env, 'metingApiUrl')) || '',
      hasToken: !!((await getConfigValue(env, 'meting:token')) || '').trim(),
    })
  }
  if (path === '/api/admin/meting' && request.method === 'POST') {
    const body = (await request.json().catch(() => null)) as { url?: string; token?: string } | null
    if (body && 'url' in body) await setConfigValue(env, 'metingApiUrl', (body.url || '').trim())
    if (body && 'token' in body) await setConfigValue(env, 'meting:token', (body.token || '').trim())
    await audit(env, 'meting.config')
    return json(request, { ok: true })
  }
  if (path === '/api/admin/mail' && request.method === 'GET') {
    const cfg = await getMailConfig(env.DB)
    const { results } = await env.DB.prepare(
      "SELECT key, value FROM site_config WHERE key IN ('mail:from', 'mail:api_base')",
    ).all<{ key: string; value: string }>()
    const map = new Map(results.map((r) => [r.key, r.value]))
    return json(request, {
      from: map.get('mail:from') || '',
      apiBase: map.get('mail:api_base') || '',
      configured: !!cfg,
    })
  }
  if (path === '/api/admin/mail' && request.method === 'POST') {
    const body = (await request.json().catch(() => null)) as {
      apiKey?: string
      from?: string
      apiBase?: string
    } | null
    if (body && 'apiKey' in body) await setConfigValue(env, 'mail:resend_api_key', (body.apiKey || '').trim())
    if (body && 'from' in body) await setConfigValue(env, 'mail:from', (body.from || '').trim())
    if (body && 'apiBase' in body) await setConfigValue(env, 'mail:api_base', (body.apiBase || '').trim())
    await audit(env, 'mail.config')
    return json(request, { ok: true })
  }
  if (path === '/api/admin/meting/test' && request.method === 'POST') {
    const cfg = await getMetingConfig(env)
    if (!cfg) return json(request, { error: '先填写 Meting-API 地址和 Token' }, 400)
    const servers = []
    for (const server of ['netease', 'tencent', 'qishui', 'kugou'] as const) {
      try {
        const tracks = await metingTracks(cfg, server, 'search', '周杰伦')
        servers.push({ server, ok: true, count: tracks.length })
      } catch (error) {
        servers.push({
          server,
          ok: false,
          code: error instanceof MetingError ? error.code : 'FAILED',
          error: error instanceof Error ? error.message : 'failed',
        })
      }
    }
    return json(request, { servers })
  }
  if (path === '/api/admin/draft' && request.method === 'GET') {
    return json(request, await readDraft(env))
  }

  const albumSyncMatch = path.match(/^\/api\/admin\/albums\/(.+)\/sync$/)
  if (albumSyncMatch && request.method === 'POST') {
    const albumId = decodeURIComponent(albumSyncMatch[1])
    try {
      const result = await syncSourceAlbum(env, albumId)
      if (result.changed) await audit(env, 'album.sync', albumId)
      return json(request, { ok: true, ...result })
    } catch (error) {
      return json(request, { error: error instanceof Error ? error.message : 'sync failed' }, 400)
    }
  }
  if (path === '/api/admin/sync-sources' && request.method === 'POST') {
    const summary = await syncAllSourceAlbums(env)
    if (summary.changed > 0) await audit(env, 'album.sync_all', `changed=${summary.changed}`)
    return json(request, { ok: true, ...summary })
  }
  const albumMatch = path.match(/^\/api\/admin\/albums\/(.+)$/)
  if (albumMatch && request.method === 'PUT') {
    const id = decodeURIComponent(albumMatch[1])
    const body = (await request.json()) as {
      artist?: string; title?: string; year?: string; genre?: string
      folder?: string; cover_key?: string; sort?: number
      tracks?: { id?: string; title?: string; file_key?: string; track_no?: number }[]
    }
    await env.DB.prepare(
      `INSERT INTO albums (id, artist, title, year, genre, folder, cover_key, sort, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET artist=excluded.artist, title=excluded.title,
         year=excluded.year, genre=excluded.genre, folder=excluded.folder,
         cover_key=excluded.cover_key, sort=excluded.sort, updated_at=datetime('now')`,
    )
      .bind(id, body.artist ?? '', body.title ?? '', body.year ?? '', body.genre ?? '', body.folder ?? '', body.cover_key ?? '', body.sort ?? 0)
      .run()
    if (Array.isArray(body.tracks)) {
      await env.DB.prepare('DELETE FROM tracks WHERE album_id = ?').bind(id).run()
      for (const [index, track] of body.tracks.entries()) {
        await env.DB.prepare('INSERT INTO tracks (id, album_id, title, file_key, track_no) VALUES (?, ?, ?, ?, ?)')
          .bind(track.id || `${id}:${index + 1}`, id, track.title ?? '', track.file_key ?? '', track.track_no ?? index + 1)
          .run()
      }
    }
    await audit(env, 'admin.album_save', id)
    return json(request, { ok: true })
  }
  if (albumMatch && request.method === 'DELETE') {
    const id = decodeURIComponent(albumMatch[1])
    await env.DB.prepare('DELETE FROM tracks WHERE album_id = ?').bind(id).run()
    await env.DB.prepare('DELETE FROM albums WHERE id = ?').bind(id).run()
    await audit(env, 'admin.album_delete', id)
    return json(request, { ok: true })
  }

  if (path === '/api/admin/config' && request.method === 'PUT') {
    const body = (await request.json()) as Record<string, string>
    for (const [key, value] of Object.entries(body)) {
      if (key.startsWith('admin:')) continue // credentials are not editable here
      await setConfigValue(env, key, String(value ?? ''))
    }
    await audit(env, 'admin.config_save', Object.keys(body).join(','))
    return json(request, { ok: true })
  }

  if (path === '/api/admin/upload' && request.method === 'POST') {
    const form = await request.formData()
    const file = form.get('file')
    if (!(file instanceof File)) return json(request, { error: 'file field required' }, 400)
    const safeName = file.name.replace(/[^\w.\-]+/g, '_')
    const key = `uploads/${Date.now()}-${safeName}`
    await env.MEDIA.put(key, file.stream(), {
      httpMetadata: { contentType: file.type || 'application/octet-stream' },
    })
    await audit(env, 'admin.upload', key)
    const url = new URL(request.url)
    return json(request, { key, url: `${url.origin}/media/${key}` })
  }

  if (path === '/api/admin/publish-state' && request.method === 'GET') {
    return json(request, await computePublishState(env))
  }

  if (path === '/api/admin/publish' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { note?: string }
    const versionId = await publishSnapshots(env, body.note ?? '')
    await audit(env, 'admin.publish', `v${versionId} ${body.note ?? ''}`)
    return json(request, { ok: true, versionId })
  }

  if (path === '/api/admin/versions' && request.method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT id, note, snapshot_key, created_at FROM publish_versions ORDER BY id DESC',
    ).all()
    return json(request, { versions: results })
  }

  if (path === '/api/admin/rollback' && request.method === 'POST') {
    const body = (await request.json()) as { versionId?: number }
    const row = await env.DB.prepare('SELECT snapshot_key FROM publish_versions WHERE id = ?')
      .bind(body.versionId ?? 0)
      .first<{ snapshot_key: string }>()
    if (!row) return json(request, { error: 'version not found' }, 404)
    const library = await env.MEDIA.get(row.snapshot_key)
    const config = await env.MEDIA.get(row.snapshot_key.replace('library-', 'config-'))
    if (!library || !config) return json(request, { error: 'snapshot files missing' }, 410)
    const meta = { httpMetadata: { contentType: 'application/json' } }
    await env.MEDIA.put(LIBRARY_SNAPSHOT_KEY, await library.text(), meta)
    await env.MEDIA.put(CONFIG_SNAPSHOT_KEY, await config.text(), meta)
    await audit(env, 'admin.rollback', `v${body.versionId}`)
    return json(request, { ok: true })
  }

  if (path === '/api/admin/audit' && request.method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT id, ts, action, detail FROM audit_log ORDER BY id DESC LIMIT 100',
    ).all()
    return json(request, { entries: results })
  }

  return json(request, { error: 'not found' }, 404)
}

// ------------------------------------------------------------- netease

// ------------------------------------------------- netease accounts

/** One stored NetEase login. The site keeps a POOL of accounts
 *  ('netease:accounts', a JSON array in site_config): song-URL
 *  resolution tries them in order, so a track one account
 *  cannot play (VIP tier, region, rate limit) falls through
 *  to the next. The legacy single 'netease:cookie' key
 *  migrates into the pool on first read and is kept in sync
 *  with the primary account for the other readers (search,
 *  playlist/album fetch). Cookies never leave the server. */
interface NeteaseAccountEntry {
  id: string
  label: string
  cookie: string
  nickname: string
  avatar: string
  vipType: number
  addedAt: number
}

function musicUOf(cookie: string): string {
  return cookie.match(/(?:^|;\s*)MUSIC_U=([^;]+)/)?.[1] ?? ''
}

async function readNeteaseAccounts(env: Env): Promise<NeteaseAccountEntry[]> {
  const raw = await getConfigValue(env, 'netease:accounts')
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (a): a is NeteaseAccountEntry => !!a && typeof a.cookie === 'string' && !!a.cookie,
        )
      }
    } catch {
      // fall through to the legacy key
    }
  }
  const legacy = (await getConfigValue(env, 'netease:cookie')) || ''
  if (!legacy) return []
  const entry: NeteaseAccountEntry = {
    id: 'legacy',
    label: '账号 1',
    cookie: legacy,
    nickname: '',
    avatar: '',
    vipType: 0,
    addedAt: Date.now(),
  }
  await writeNeteaseAccounts(env, [entry])
  return [entry]
}

async function writeNeteaseAccounts(env: Env, accounts: NeteaseAccountEntry[]): Promise<void> {
  await setConfigValue(env, 'netease:accounts', JSON.stringify(accounts))
  await setConfigValue(env, 'netease:cookie', accounts[0]?.cookie ?? '')
}

/** Add a login to the pool, or refresh the entry that already
 *  holds the same MUSIC_U. Returns the stored entry. */
async function addNeteaseAccount(env: Env, cookie: string, label: string): Promise<NeteaseAccountEntry> {
  const profile = await neteaseAccount(cookie)
  const accounts = await readNeteaseAccounts(env)
  const mu = musicUOf(cookie)
  const existing = mu ? accounts.find((a) => musicUOf(a.cookie) === mu) : undefined
  const entry: NeteaseAccountEntry = {
    id: existing?.id ?? crypto.randomUUID(),
    label: label || profile?.nickname || existing?.label || `账号 ${accounts.length + 1}`,
    cookie,
    nickname: profile?.nickname ?? existing?.nickname ?? '',
    avatar: profile?.avatar ?? existing?.avatar ?? '',
    vipType: profile?.vipType ?? existing?.vipType ?? 0,
    addedAt: existing?.addedAt ?? Date.now(),
  }
  const next = existing ? accounts.map((a) => (a.id === entry.id ? entry : a)) : [...accounts, entry]
  await writeNeteaseAccounts(env, next)
  return entry
}

function publicNeteaseAccount(a: NeteaseAccountEntry, valid: boolean) {
  return { id: a.id, label: a.label, nickname: a.nickname, avatar: a.avatar, vipType: a.vipType, valid }
}

async function handleNetease(request: Request, env: Env, path: string, url: URL): Promise<Response> {
  const config = await readPublicConfig(env)
  if (config.neteaseEnabled === 'false') return json(request, { error: 'netease disabled' }, 404)
  const accounts = await readNeteaseAccounts(env)
  const cookie = accounts[0]?.cookie ?? ''
  try {
    if (path === '/api/netease/search') {
      const keywords = url.searchParams.get('keywords') || ''
      if (!keywords) return json(request, { error: 'keywords required' }, 400)
      const type = Number(url.searchParams.get('type') || 1) as 1 | 10 | 1000
      const limit = Math.min(Number(url.searchParams.get('limit') || 30), 60)
      const offset = Number(url.searchParams.get('offset') || 0)
      return json(request, await neteaseSearch(keywords, type === 10 || type === 1000 ? type : 1, limit, offset, cookie))
    }
    if (path === '/api/netease/song-url') {
      const id = Number(url.searchParams.get('id') || 0)
      if (!id) return json(request, { error: 'id required' }, 400)
      // The song's own cover rides along (fetched in parallel),
      // so playlist playback can show per-song artwork.
      const coverPromise = neteaseSongCover(id, cookie).catch(() => null)
      // Multi-account failover: try each stored login in
      // order, then anonymously — the first playable URL wins.
      let songUrl: string | null = null
      for (const a of accounts) {
        try {
          songUrl = await neteaseSongUrl(id, a.cookie)
        } catch {
          songUrl = null
        }
        if (songUrl) break
      }
      if (!songUrl) {
        try {
          songUrl = await neteaseSongUrl(id, '')
        } catch {
          songUrl = null
        }
      }
      return json(request, { url: songUrl, cover: await coverPromise })
    }
    if (path === '/api/netease/fm') {
      return json(request, await neteasePersonalFm(cookie))
    }
    if (path === '/api/netease/lyric') {
      const id = Number(url.searchParams.get('id') || 0)
      if (!id) return json(request, { error: 'id required' }, 400)
      return json(request, await neteaseLyric(id))
    }
    if (path === '/api/netease/playlist') {
      const id = Number(url.searchParams.get('id') || 0)
      if (!id) return json(request, { error: 'id required' }, 400)
      return json(request, await neteasePlaylist(id, cookie))
    }
    if (path === '/api/netease/album') {
      const id = Number(url.searchParams.get('id') || 0)
      if (!id) return json(request, { error: 'id required' }, 400)
      return json(request, await neteaseAlbum(id, cookie))
    }
  } catch {
    return json(request, { error: 'netease request failed' }, 502)
  }
  return json(request, { error: 'not found' }, 404)
}

// ------------------------------------------------------------- meting

/** The configured Meting-API service (multi-source front for
 *  QQ / Qishui / Kugou / NetEase), or null when unconfigured.
 *  The URL is a plain config value; the API Token lives under
 *  'meting:token' and is never published. */
/** Umami connection for the footer-stats adapter. The returned
 *  baseUrl is the DATA API base (path prefix included): a
 *  self-hosted instance serves it at <origin>/api, but Umami Cloud
 *  serves the script from cloud.umami.is while its data API lives
 *  at https://api.umami.is/v1. Credentials are secret site_config
 *  keys, never published. */
async function getUmamiConfig(env: Env): Promise<UmamiConfig | null> {
  const src = ((await getConfigValue(env, 'umamiSrc')) || '').trim()
  const websiteId = ((await getConfigValue(env, 'umamiWebsiteId')) || '').trim()
  if (!src || !websiteId) return null
  let baseUrl = ''
  try {
    const origin = new URL(src).origin
    baseUrl = origin === 'https://cloud.umami.is' ? 'https://api.umami.is/v1' : `${origin}/api`
  } catch {
    return null
  }
  const apiKey = ((await getConfigValue(env, 'umami:api_key')) || '').trim()
  const username = ((await getConfigValue(env, 'umami:username')) || '').trim()
  const password = ((await getConfigValue(env, 'umami:password')) || '').trim()
  if (!apiKey && !(username && password)) return null
  return { baseUrl, websiteId, apiKey, username, password }
}

// One fetch per isolate per ~55s is plenty: the footer itself
// refreshes once a minute, and Umami should not be hammered.
let statsCache: { at: number; body: FooterStatsShape } | null = null
type FooterStatsShape = { totalVisitors: number; todayVisitors: number; activeUsers: number }

async function handleStats(request: Request, env: Env): Promise<Response> {
  const cfg = await getUmamiConfig(env)
  if (!cfg) return json(request, { error: 'umami not configured' }, 503)
  if (statsCache && Date.now() - statsCache.at < 55_000) return json(request, statsCache.body)
  try {
    const body = await fetchUmamiStats(cfg)
    statsCache = { at: Date.now(), body }
    return json(request, body)
  } catch {
    return json(request, { error: 'umami stats failed' }, 502)
  }
}

async function getMetingConfig(env: Env): Promise<MetingConfig | null> {
  const baseUrl = ((await getConfigValue(env, 'metingApiUrl')) || '').trim()
  const token = ((await getConfigValue(env, 'meting:token')) || '').trim()
  if (!baseUrl || !token) return null
  return { baseUrl, token }
}

function metingSongShape(server: string, track: MetingTrack) {
  return {
    id: String(track.id),
    name: track.title || track.name || '',
    artists: track.author || track.artist || '',
    album: '',
    cover: track.pic,
    duration: metingDurationSeconds(server as never, track.duration),
  }
}

async function handleSource(request: Request, env: Env, path: string, url: URL): Promise<Response> {
  const cfg = await getMetingConfig(env)
  if (!cfg) return json(request, { error: 'meting not configured' }, 404)
  const server = url.searchParams.get('server') || ''
  // The qishui audio proxy is server-agnostic (it carries its
  // own play token); everything else needs a valid server.
  if (path === '/api/source/audio') {
    const raw = url.searchParams.get('u') || ''
    let target: URL | null = null
    try {
      target = new URL(raw)
    } catch {
      target = null
    }
    const base = new URL(cfg.baseUrl)
    if (!target || target.origin !== base.origin || !target.pathname.endsWith('/audio/qishui')) {
      return json(request, { error: 'audio url not on the meting service' }, 400)
    }
    const upstream = await metingProxyFetch(cfg, target, request.headers.get('Range'))
    const headers = new Headers()
    for (const name of ['Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges']) {
      const value = upstream.headers.get(name)
      if (value) headers.set(name, value)
    }
    return new Response(upstream.body, { status: upstream.status, headers })
  }
  if (!isMetingServer(server)) return json(request, { error: 'unknown server' }, 400)
  try {
    if (path === '/api/source/search') {
      const keywords = url.searchParams.get('keywords') || ''
      if (!keywords) return json(request, { error: 'keywords required' }, 400)
      const kind = url.searchParams.get('type') || 'songs'
      if (kind === 'playlists') {
        const tracks = await metingTracks(cfg, server, 'search_playlist', keywords)
        return json(request, {
          playlists: tracks.map((track) => ({
            id: String(track.id),
            name: track.title,
            artist: track.author,
            cover: track.pic,
            year: '',
            trackCount: 0,
          })),
        })
      }
      const tracks = await metingTracks(cfg, server, 'search', keywords)
      return json(request, { songs: tracks.map((track) => metingSongShape(server, track)) })
    }
    if (path === '/api/source/song-url') {
      const id = url.searchParams.get('id') || ''
      if (!id) return json(request, { error: 'id required' }, 400)
      const result = await metingSongUrl(cfg, server, id)
      if (!result) return json(request, { url: null })
      // Qishui URLs point back at the Meting service and need
      // signed headers a browser cannot send — route those
      // through the local audio proxy instead.
      let songUrl = result.url
      try {
        if (new URL(songUrl).origin === new URL(cfg.baseUrl).origin) {
          songUrl = `/api/source/audio?u=${encodeURIComponent(songUrl)}`
        }
      } catch {
        // not a URL — pass through untouched
      }
      let cover: string | null = null
      try {
        const tracks = await metingTracks(cfg, server, 'song', id)
        cover = tracks[0]?.pic ?? null
      } catch {
        cover = null
      }
      return json(request, { url: songUrl, cover })
    }
    if (path === '/api/source/lyric') {
      const id = url.searchParams.get('id') || ''
      if (!id) return json(request, { error: 'id required' }, 400)
      return json(request, { lyric: await metingLyric(cfg, server, id), tlyric: '' })
    }
    if (path === '/api/source/playlist') {
      const id = url.searchParams.get('id') || ''
      if (!id) return json(request, { error: 'id required' }, 400)
      const tracks = await metingTracks(cfg, server, 'playlist', id)
      const songs = tracks.map((track) => metingSongShape(server, track))
      return json(request, {
        id,
        kind: 'playlist',
        name: '',
        artist: '',
        cover: songs[0]?.cover ?? '',
        year: '',
        trackCount: songs.length,
        songs,
      })
    }
  } catch (error) {
    if (error instanceof MetingError) {
      return json(request, { error: error.message, code: error.code }, error.status >= 500 ? 502 : error.status)
    }
    return json(request, { error: 'meting request failed' }, 502)
  }
  return json(request, { error: 'not found' }, 404)
}

// ------------------------------------------------------------- source sync

/** Online-source albums carry their origin in the album id:
 *  netease-album-<id> / netease-playlist-<id> (native adapter)
 *  and <server>-playlist-<id> for the Meting sources. Anything
 *  else is a local album and never syncs. */
type SourceAlbumRef =
  | { via: 'netease'; kind: 'album' | 'playlist'; sourceId: string }
  | { via: 'meting'; server: MetingServer; sourceId: string }

function sourceAlbumRef(albumId: string): SourceAlbumRef | null {
  const ne = albumId.match(/^netease-(album|playlist)-(\d+)$/)
  if (ne) return { via: 'netease', kind: ne[1] as 'album' | 'playlist', sourceId: ne[2] }
  const me = albumId.match(/^(tencent|qishui|kugou)-playlist-(.+)$/)
  if (me) return { via: 'meting', server: me[1] as MetingServer, sourceId: me[2] }
  return null
}

interface SourceSong {
  ref: string
  title: string
  duration: number
}

async function fetchSourceSongs(
  env: Env,
  albumId: string,
): Promise<{ cover: string; songs: SourceSong[] } | null> {
  const ref = sourceAlbumRef(albumId)
  if (!ref) return null
  if (ref.via === 'netease') {
    const accounts = await readNeteaseAccounts(env)
    const cookie = accounts[0]?.cookie ?? ''
    const collection =
      ref.kind === 'album'
        ? await neteaseAlbum(Number(ref.sourceId), cookie)
        : await neteasePlaylist(Number(ref.sourceId), cookie)
    return {
      cover: collection.cover,
      songs: collection.songs.map((s) => ({
        ref: `netease:${s.id}`,
        title: s.name,
        duration: s.duration,
      })),
    }
  }
  const cfg = await getMetingConfig(env)
  if (!cfg) return null
  const tracks = await metingTracks(cfg, ref.server, 'playlist', ref.sourceId)
  return {
    cover: tracks[0]?.pic ?? '',
    songs: tracks.map((track) => ({
      ref: `${ref.server}:${String(track.id)}`,
      title: track.title || track.name || '',
      duration: metingDurationSeconds(ref.server, track.duration),
    })),
  }
}

/** Re-fetch one source album and rewrite its draft tracks when
 *  the upstream list (order included) or the cover changed.
 *  The draft's title/artist are the owner's curation and are
 *  NOT overwritten. */
async function syncSourceAlbum(
  env: Env,
  albumId: string,
): Promise<{ changed: boolean; before: number; after: number }> {
  const album = await env.DB.prepare('SELECT id, cover_key FROM albums WHERE id = ?')
    .bind(albumId)
    .first<{ id: string; cover_key: string }>()
  if (!album) throw new Error('album not found')
  const { results: existing } = await env.DB.prepare(
    'SELECT file_key FROM tracks WHERE album_id = ? ORDER BY track_no, id',
  )
    .bind(albumId)
    .all<{ file_key: string }>()
  const fetched = await fetchSourceSongs(env, albumId)
  if (!fetched) throw new Error('not a syncable source album')
  const before = existing.length
  const after = fetched.songs.length
  const sameList = before === after && existing.every((row, i) => row.file_key === fetched.songs[i].ref)
  const sameCover = !fetched.cover || fetched.cover === album.cover_key
  if (sameList && sameCover) return { changed: false, before, after }
  const statements = [
    env.DB.prepare('DELETE FROM tracks WHERE album_id = ?').bind(albumId),
    ...fetched.songs.map((song, i) =>
      env.DB.prepare(
        'INSERT INTO tracks (id, album_id, title, file_key, track_no, duration) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(
        `${albumId}-t${song.ref.slice(song.ref.indexOf(':') + 1)}`,
        albumId,
        song.title,
        song.ref,
        i + 1,
        song.duration || null,
      ),
    ),
  ]
  if (!sameCover) {
    statements.push(
      env.DB.prepare('UPDATE albums SET cover_key = ? WHERE id = ?').bind(fetched.cover, albumId),
    )
  }
  await env.DB.batch(statements)
  return { changed: true, before, after }
}

async function syncAllSourceAlbums(
  env: Env,
): Promise<{ checked: number; changed: number; failed: number }> {
  const { results: albums } = await env.DB.prepare('SELECT id FROM albums ORDER BY sort, id').all<{
    id: string
  }>()
  let checked = 0
  let changed = 0
  let failed = 0
  for (const album of albums) {
    if (!sourceAlbumRef(album.id)) continue
    checked++
    try {
      const result = await syncSourceAlbum(env, album.id)
      if (result.changed) changed++
    } catch {
      failed++
    }
  }
  return { checked, changed, failed }
}

/** Daily cron entry: refresh every source album in the draft
 *  and, when anything actually changed, publish a new snapshot
 *  so the site stays current on its own. Gated by the
 *  sourceAutoSync config value (on unless explicitly 'false'). */
export async function runScheduledSync(env: Env): Promise<void> {
  const flag = (await getConfigValue(env, 'sourceAutoSync')) || ''
  if (flag === 'false') return
  const summary = await syncAllSourceAlbums(env)
  if (summary.changed > 0) {
    await publishSnapshots(env, `自动同步 ${summary.changed} 张专辑`)
  }
  if (summary.checked > 0) {
    await audit(
      env,
      'album.auto_sync',
      `checked=${summary.checked} changed=${summary.changed} failed=${summary.failed}`,
    )
  }
}

// ------------------------------------------------------------- router

/** Single entry point for the backend routes, called by the Worker
 *  entry (index.ts) for /api/* and /media/* requests. Everything is
 *  same-origin with the site, so sessions are first-party cookies. */
export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname

  if (request.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders(request) })
  }

  if (path === '/api/health') return json(request, { ok: true, service: 'needledrop-api' })
  if (path === '/api/library' && request.method === 'GET') return serveSnapshot(request, env, LIBRARY_SNAPSHOT_KEY)
  if (path === '/api/config' && request.method === 'GET') return serveSnapshot(request, env, CONFIG_SNAPSHOT_KEY)
  if (path.startsWith('/media/') && request.method === 'GET') {
    return serveMedia(request, env, decodeURIComponent(path.slice('/media/'.length)))
  }
  if (path.startsWith('/api/netease/') && request.method === 'GET') {
    return handleNetease(request, env, path, url)
  }
  if (path.startsWith('/api/source/') && request.method === 'GET') {
    return handleSource(request, env, path, url)
  }
  if (path === '/api/stats' && request.method === 'GET') {
    return handleStats(request, env)
  }
  if (path.startsWith('/api/together/')) {
    return handleTogether(request, env, path)
  }
  if (path.startsWith('/api/auth/')) return handleAuth(request, env, path)
  if (path.startsWith('/api/admin/')) return handleAdmin(request, env, path)

  return json(request, { error: 'not found' }, 404)
}


// ------------------------------------------------------ user accounts

function userCookieHeader(token: string, maxAge: number): string {
  return `${USER_SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
}

async function currentUser(request: Request, env: Env): Promise<AccountUser | null> {
  const cookie = request.headers.get('Cookie') || ''
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${USER_SESSION_COOKIE}=([^;]+)`))
  if (!match) return null
  const userId = await verifyUserSession(env.SESSION_SECRET, match[1])
  if (!userId) return null
  await ensureAccountTables(env.DB)
  return getUser(env.DB, userId)
}

async function userPayload(env: Env, user: AccountUser) {
  const identities = await listIdentities(env.DB, user.id)
  return {
    id: user.id,
    displayName: user.displayName,
    providers: identities.map((i) => i.provider),
  }
}

async function handleAuth(request: Request, env: Env, path: string): Promise<Response> {
  const ip = request.headers.get('CF-Connecting-IP') || ''
  if (path === '/api/auth/methods' && request.method === 'GET') {
    await ensureAccountTables(env.DB)
    return json(request, { email: !!(await getMailConfig(env.DB)), github: false })
  }
  if (path === '/api/auth/email/request' && request.method === 'POST') {
    const body = (await request.json().catch(() => null)) as { email?: string } | null
    const email = normalizeEmail(String(body?.email ?? ''))
    if (!isValidEmail(email)) return json(request, { error: 'invalid_email' }, 400)
    const result = await requestEmailCode(env, email, ip)
    if (!result.ok) {
      const status = result.error === 'mail_not_configured' ? 503 : result.error === 'rate_limited' ? 429 : 502
      return json(request, { error: result.error }, status)
    }
    return json(request, { ok: true })
  }
  if (path === '/api/auth/email/verify' && request.method === 'POST') {
    const body = (await request.json().catch(() => null)) as { email?: string; code?: string } | null
    const email = normalizeEmail(String(body?.email ?? ''))
    const code = String(body?.code ?? '')
    if (!isValidEmail(email) || !/^\d{6}$/.test(code)) {
      return json(request, { error: 'code_invalid' }, 400)
    }
    const result = await verifyEmailCode(env, email, code)
    if (!result.ok) return json(request, { error: result.error }, 401)
    const token = await mintUserSession(env.SESSION_SECRET, result.user.id)
    return json(
      request,
      { user: await userPayload(env, result.user) },
      200,
      { 'Set-Cookie': userCookieHeader(token, USER_SESSION_MAX_AGE) },
    )
  }
  if (path === '/api/auth/me' && request.method === 'GET') {
    const user = await currentUser(request, env)
    return json(request, { user: user ? await userPayload(env, user) : null })
  }
  if (path === '/api/auth/me' && request.method === 'PATCH') {
    const user = await currentUser(request, env)
    if (!user) return json(request, { error: 'unauthorized' }, 401)
    const body = (await request.json().catch(() => null)) as { displayName?: string } | null
    const result = await renameUser(env.DB, user.id, String(body?.displayName ?? ''))
    if (!result.ok) return json(request, { error: result.error }, 400)
    return json(request, { user: await userPayload(env, result.user) })
  }
  if (path === '/api/auth/favorites' && request.method === 'GET') {
    const user = await currentUser(request, env)
    if (!user) return json(request, { error: 'unauthorized' }, 401)
    return json(request, { favorites: await listFavorites(env.DB, user.id) })
  }
  if (path === '/api/auth/favorites' && request.method === 'POST') {
    const user = await currentUser(request, env)
    if (!user) return json(request, { error: 'unauthorized' }, 401)
    const body = (await request.json().catch(() => null)) as {
      ref?: string
      title?: string
      artist?: string
      cover?: string
    } | null
    const ref = String(body?.ref ?? '').slice(0, 200)
    if (!ref) return json(request, { error: 'missing ref' }, 400)
    await addFavorite(
      env.DB,
      user.id,
      {
        ref,
        title: String(body?.title ?? '').slice(0, 120),
        artist: String(body?.artist ?? '').slice(0, 80),
        cover: String(body?.cover ?? '').slice(0, 500),
      },
      Date.now(),
    )
    return json(request, { favorites: await listFavorites(env.DB, user.id) })
  }
  if (path === '/api/auth/favorites' && request.method === 'DELETE') {
    const user = await currentUser(request, env)
    if (!user) return json(request, { error: 'unauthorized' }, 401)
    const ref = new URL(request.url).searchParams.get('ref') ?? ''
    if (ref) await removeFavorite(env.DB, user.id, ref)
    return json(request, { favorites: await listFavorites(env.DB, user.id) })
  }
  if (path === '/api/auth/logout' && request.method === 'POST') {
    return json(request, { ok: true }, 200, { 'Set-Cookie': userCookieHeader('', 0) })
  }
  return json(request, { error: 'not found' }, 404)
}

// ------------------------------------------------------ listen together

async function togetherEnabled(env: Env): Promise<boolean> {
  return (await getConfigValue(env, 'togetherEnabled')) !== 'false'
}

async function handleTogether(request: Request, env: Env, path: string): Promise<Response> {
  if (path === '/api/together/rooms' && request.method === 'POST') {
    if (!(await togetherEnabled(env))) return json(request, { error: 'disabled' }, 403)
    const body = (await request.json().catch(() => null)) as {
      name?: string
      password?: string
      guestId?: string
      hostName?: string
      persistent?: boolean
    } | null
    const guestId = String(body?.guestId ?? '').slice(0, 64)
    const hostName = String(body?.hostName ?? '访客').trim().slice(0, 24) || '访客'
    if (!guestId) return json(request, { error: 'missing guestId' }, 400)
    const name =
      String(body?.name ?? '').trim().slice(0, 40) || `${hostName}的房间`
    const created = await createRoom(env, {
      name,
      ownerId: guestId,
      ownerName: hostName,
      password: body?.password ? String(body.password).slice(0, 64) : undefined,
      persistent: !!body?.persistent,
    })
    if ('error' in created) return json(request, { error: created.error }, 500)
    await audit(env, 'together.room_create', created.code)
    return json(request, { code: created.code })
  }

  if (path === '/api/together/hot' && request.method === 'GET') {
    if (!(await togetherEnabled(env))) return json(request, { error: 'disabled' }, 403)
    try {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS together_hot_global (
           ref TEXT PRIMARY KEY,
           title TEXT NOT NULL DEFAULT '',
           artist TEXT NOT NULL DEFAULT '',
           cover TEXT NOT NULL DEFAULT '',
           count INTEGER NOT NULL DEFAULT 0,
           last_at INTEGER NOT NULL DEFAULT 0
         )`,
      ).run()
      const rows = await env.DB.prepare(
        `SELECT ref, title, artist, cover, count FROM together_hot_global
          ORDER BY count DESC, last_at DESC LIMIT 30`,
      ).all<{ ref: string; title: string; artist: string; cover: string; count: number }>()
      return json(request, { songs: rows.results ?? [] })
    } catch {
      return json(request, { songs: [] })
    }
  }

  const roomMatch = path.match(/^\/api\/together\/rooms\/([A-Z0-9]+)(\/ws)?$/)
  if (roomMatch) {
    const code = roomMatch[1]
    if (roomMatch[2] === '/ws' && request.method === 'GET') {
      if (!(await togetherEnabled(env))) return json(request, { error: 'disabled' }, 403)
      const stub = roomStub(env, code)
      return stub.fetch(new Request('https://together.internal/ws', request))
    }
    if (!roomMatch[2] && request.method === 'GET') {
      const info = await roomInfo(env, code)
      if (!info) return json(request, { error: 'not found' }, 404)
      return json(request, info)
    }
  }

  return json(request, { error: 'not found' }, 404)
}

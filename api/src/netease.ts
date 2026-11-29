// NetEase Cloud Music adapter — runs inside the Worker so the site
// needs no external API service. Search and song URLs go through the
// eapi channel (the mobile client's AES-128-ECB scheme — the one that
// answers from datacenter egress; weapi silently returns empty
// bodies there, verified). Playlist / album / lyric use the plain
// JSON endpoints; QR login is weapi-only (as in every client). When
// the owner has scanned a QR login in the admin console, the stored
// session cookie (site_config 'netease:cookie', never published) is
// attached to requests so VIP tracks resolve too.
// Channel choices mirror the reference implementation in
// qq01-hub/OpenMusic-Meting-API (eapi cloudsearch + eapi player url,
// weapi QR login with a stateful session-cookie chain).

import { aes128EcbEncryptHex } from './aes'

const WEAPI_BASE = 'https://music.163.com/weapi'
const API_BASE = 'https://music.163.com/api'
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

// ------------------------------------------------------------ weapi crypto

const PRESET_KEY = '0CoJUm6Qyw8W8jud'
const AES_IV = '0102030405060708'
const RSA_EXPONENT = 0x10001n
const RSA_MODULUS = BigInt(
  '0x00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7',
)
const SECKEY_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'

const encoder = new TextEncoder()

function randomSecKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return [...bytes].map((b) => SECKEY_CHARS[b % SECKEY_CHARS.length]).join('')
}

async function aesEncryptBase64(plaintext: string, key: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'AES-CBC' }, false, ['encrypt'])
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-CBC', iv: encoder.encode(AES_IV) },
    cryptoKey,
    encoder.encode(plaintext),
  )
  let binary = ''
  for (const byte of new Uint8Array(cipher)) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n
  let b = base % modulus
  let e = exponent
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus
    b = (b * b) % modulus
    e >>= 1n
  }
  return result
}

/** RSAES-PKCS1-v1_5 public encryption of the reversed secret key,
 *  returned as 256 hex chars — the weapi encSecKey. */
function rsaEncryptReversed(secKey: string): string {
  const data = encoder.encode([...secKey].reverse().join(''))
  const block = new Uint8Array(128)
  block[0] = 0x00
  block[1] = 0x02
  const padLength = 128 - data.length - 3
  const random = crypto.getRandomValues(new Uint8Array(padLength))
  for (let i = 0; i < padLength; i++) block[2 + i] = random[i] === 0 ? 1 : random[i]
  block[2 + padLength] = 0x00
  block.set(data, 3 + padLength)
  let value = 0n
  for (const byte of block) value = (value << 8n) | BigInt(byte)
  return modPow(value, RSA_EXPONENT, RSA_MODULUS).toString(16).padStart(256, '0')
}

export async function weapiRaw(
  path: string,
  data: Record<string, unknown>,
  cookie = '',
  ua: string = UA,
): Promise<{ data: Record<string, unknown>; setCookies: string[] }> {
  const secKey = randomSecKey()
  const payload = { ...data, csrf_token: cookie.match(/__csrf=([^;]+)/)?.[1] ?? '' }
  const once = await aesEncryptBase64(JSON.stringify(payload), PRESET_KEY)
  const params = await aesEncryptBase64(once, secKey)
  const body = new URLSearchParams({ params, encSecKey: rsaEncryptReversed(secKey) })
  const response = await fetch(`${WEAPI_BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': ua,
      referer: 'https://music.163.com',
      ...(cookie ? { cookie } : {}),
    },
    body,
    signal: AbortSignal.timeout(15000),
  })
  const setCookies =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie().map((line) => line.split(';')[0].trim()).filter(Boolean)
      : []
  return { data: (await response.json()) as Record<string, unknown>, setCookies }
}

export async function weapi<T>(path: string, data: Record<string, unknown>, cookie = ''): Promise<T> {
  const { data: result } = await weapiRaw(path, data, cookie)
  return result as T
}

async function plainGet<T>(path: string, cookie = ''): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      'user-agent': UA,
      referer: 'https://music.163.com',
      ...(cookie ? { cookie } : {}),
    },
    signal: AbortSignal.timeout(15000),
  })
  return (await response.json()) as T
}

// ------------------------------------------------------------ eapi crypto

const EAPI_KEY = 'e82ckenh8dichen8'
const EAPI_DEVICE_ID = '7A6F3B2C9D4E48F1A0B5C6D7E8F90123'
const APP_COOKIE = `os=android; appver=8.7.01; deviceId=${EAPI_DEVICE_ID}; channel=netease`

async function md5Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('MD5' as AlgorithmIdentifier, encoder.encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function csrfOf(cookie: string): string {
  return cookie.match(/__csrf=([^;]+)/)?.[1] ?? ''
}

export async function eapiRaw(
  endpoint: string,
  innerPath: string,
  data: Record<string, unknown>,
  cookie = '',
): Promise<{ data: Record<string, unknown>; setCookies: string[] }> {
  const header: Record<string, string> = {
    os: 'android',
    appver: '8.7.01',
    versioncode: '140',
    deviceId: EAPI_DEVICE_ID,
    buildver: String(Math.floor(Date.now() / 1000)),
    resolution: '1920x1080',
    __csrf: csrfOf(cookie),
    osver: '13',
    channel: 'netease',
    requestId: `${Date.now()}_0001`,
  }
  const text = JSON.stringify({ ...data, header })
  const digest = await md5Hex(`nobody${innerPath}use${text}md5forencrypt`)
  const payload = `${innerPath}-36cd479b6b5-${text}-36cd479b6b5-${digest}`
  const params = aes128EcbEncryptHex(payload, EAPI_KEY)
  const response = await fetch(`https://interface.music.163.com/eapi${endpoint}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36',
      referer: 'https://music.163.com',
      cookie: cookie ? `${cookie}; ${APP_COOKIE}` : APP_COOKIE,
    },
    body: new URLSearchParams({ params }),
    signal: AbortSignal.timeout(15000),
  })
  const setCookies =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie().map((line) => line.split(';')[0].trim()).filter(Boolean)
      : []
  return { data: (await response.json()) as Record<string, unknown>, setCookies }
}

export async function eapi<T>(
  endpoint: string,
  innerPath: string,
  data: Record<string, unknown>,
  cookie = '',
): Promise<T> {
  const { data: result } = await eapiRaw(endpoint, innerPath, data, cookie)
  return result as T
}

// ---------------------------------------------------------- normalization

export interface NeteaseSong {
  id: number
  name: string
  artists: string
  album: string
  cover: string
  duration: number // seconds
}

export interface NeteaseCollection {
  id: number
  kind: 'album' | 'playlist'
  name: string
  artist: string
  cover: string
  year: string
  trackCount: number
  songs: NeteaseSong[]
}

interface RawSong {
  id: number
  name: string
  ar?: { name: string }[]
  artists?: { name: string }[]
  al?: { name: string; picUrl?: string }
  album?: { name: string; picUrl?: string }
  dt?: number
  duration?: number
}

function normalizeSong(raw: RawSong): NeteaseSong {
  const artists = (raw.ar ?? raw.artists ?? []).map((a) => a.name).join(' / ')
  const album = raw.al ?? raw.album
  return {
    id: raw.id,
    name: raw.name,
    artists,
    album: album?.name ?? '',
    cover: album?.picUrl ?? '',
    duration: Math.round(((raw.dt ?? raw.duration ?? 0) as number) / 1000),
  }
}

// -------------------------------------------------------------- endpoints

/**
 * Personal FM （私人漫游）: a batch of songs picked for the
 * logged-in account (a few per call — clients fetch several
 * batches and merge). Anonymous calls return whatever the
 * service gives guests, often nothing.
 */
export async function neteasePersonalFm(cookie = ''): Promise<{ songs: NeteaseSong[] }> {
  const data = await eapi<{ data?: RawSong[] }>('/v1/radio/get', '/api/v1/radio/get', {}, cookie)
  const songs = (data.data ?? []).filter((s) => s && s.id).map(normalizeSong)
  return { songs }
}

export async function neteaseSearch(
  keywords: string,
  type: 1 | 10 | 1000,
  limit: number,
  offset: number,
  cookie = '',
): Promise<{ songs?: NeteaseSong[]; albums?: unknown[]; playlists?: unknown[] }> {
  const data = await eapi<{ result?: Record<string, unknown> }>(
    '/cloudsearch',
    '/api/cloudsearch/pc',
    { s: keywords, type, limit, offset, total: true },
    cookie,
  )
  const result = data.result ?? {}
  if (type === 1) {
    const songs = (result.songs as RawSong[] | undefined) ?? []
    return { songs: songs.map(normalizeSong) }
  }
  if (type === 10) {
    const albums = (result.albums as Record<string, unknown>[] | undefined) ?? []
    return {
      albums: albums.map((a) => ({
        id: a.id,
        name: a.name,
        artist: ((a.artist as { name?: string })?.name ?? '') as string,
        cover: (a.picUrl ?? '') as string,
        year: a.publishTime ? String(new Date(a.publishTime as number).getFullYear()) : '',
        trackCount: (a.size ?? 0) as number,
      })),
    }
  }
  const playlists = (result.playlists as Record<string, unknown>[] | undefined) ?? []
  return {
    playlists: playlists.map((p) => ({
      id: p.id,
      name: p.name,
      artist: ((p.creator as { nickname?: string })?.nickname ?? '') as string,
      cover: (p.coverImgUrl ?? '') as string,
      year: '',
      trackCount: (p.trackCount ?? 0) as number,
    })),
  }
}

export async function neteaseLyric(id: number): Promise<{ lyric: string; tlyric: string }> {
  const data = await plainGet<{ lrc?: { lyric?: string }; tlyric?: { lyric?: string } }>(
    `/song/lyric?id=${id}&lv=1&tv=1`,
  )
  return { lyric: data.lrc?.lyric ?? '', tlyric: data.tlyric?.lyric ?? '' }
}

/** A single song's album cover, via the plain song/detail
 *  endpoint (same channel as playlist fills). */
export async function neteaseSongCover(id: number, cookie = ''): Promise<string | null> {
  const data = await plainGet<{ songs?: RawSong[] }>(
    `/song/detail?ids=${encodeURIComponent(`[${id}]`)}`,
    cookie,
  )
  const raw = data.songs?.[0]
  if (!raw) return null
  const cover = normalizeSong(raw).cover
  return cover ? cover.replace(/^http:\/\//, 'https://') : null
}

export async function neteaseSongUrl(id: number, cookie = ''): Promise<string | null> {
  try {
    const data = await eapi<{ data?: { url?: string | null }[] }>(
      '/song/enhance/player/url/v1',
      '/api/song/enhance/player/url/v1',
      { ids: `[${id}]`, level: 'standard', encodeType: 'flac' },
      cookie,
    )
    const url = data.data?.[0]?.url
    if (url) return url.replace(/^http:\/\//i, 'https://')
  } catch {
    // fall through to the legacy endpoint
  }
  const data = await plainGet<{ data?: { url?: string | null }[] }>(
    `/song/enhance/player/url?ids=%5B${id}%5D&br=320000`,
    cookie,
  )
  const url = data.data?.[0]?.url
  return url ? url.replace(/^http:\/\//i, 'https://') : null
}

export async function neteasePlaylist(id: number, cookie = ''): Promise<NeteaseCollection> {
  // The legacy /playlist/detail variant embeds only the first
  // ~10-20 tracks of a user playlist and reports a bogus
  // trackCount. The v6 variant reports the true count and the
  // FULL ordered trackIds; the songs themselves are then filled
  // in with /song/detail batches (100 ids per call).
  const data = await plainGet<{
    playlist?: {
      name: string
      coverImgUrl?: string
      creator?: { nickname?: string }
      tracks?: RawSong[]
      trackIds?: ({ id: number } | number)[]
    }
  }>(`/v6/playlist/detail?id=${id}&n=100000`, cookie)
  const playlist = data.playlist ?? { name: '' }
  const byId = new Map<number, RawSong>()
  for (const raw of playlist.tracks ?? []) byId.set(raw.id, raw)
  const listedIds = (playlist.trackIds ?? [])
    .map((entry) => (typeof entry === 'number' ? entry : entry?.id))
    .filter((songId): songId is number => typeof songId === 'number' && songId > 0)
  const orderedIds = listedIds.length ? listedIds : [...byId.keys()]
  const missing = orderedIds.filter((songId) => !byId.has(songId))
  for (let i = 0; i < missing.length; i += 100) {
    const batch = missing.slice(i, i + 100)
    const detail = await plainGet<{ songs?: RawSong[] }>(
      `/song/detail?ids=${encodeURIComponent(`[${batch.join(',')}]`)}`,
      cookie,
    )
    for (const raw of detail.songs ?? []) byId.set(raw.id, raw)
  }
  const songs = orderedIds
    .map((songId) => byId.get(songId))
    .filter((raw): raw is RawSong => !!raw)
    .map(normalizeSong)
  return {
    id,
    kind: 'playlist',
    name: playlist.name,
    artist: playlist.creator?.nickname ?? '',
    cover: playlist.coverImgUrl ?? songs[0]?.cover ?? '',
    year: '',
    trackCount: songs.length,
    songs,
  }
}

export async function neteaseAlbum(id: number, cookie = ''): Promise<NeteaseCollection> {
  const data = await plainGet<{
    album?: {
      name: string
      picUrl?: string
      publishTime?: number
      artist?: { name?: string }
      songs?: RawSong[]
    }
  }>(`/album/${id}`, cookie)
  const album = data.album ?? { name: '' }
  const songs = (album.songs ?? []).map(normalizeSong)
  return {
    id,
    kind: 'album',
    name: album.name,
    artist: album.artist?.name ?? songs[0]?.artists ?? '',
    cover: album.picUrl ?? songs[0]?.cover ?? '',
    year: album.publishTime ? String(new Date(album.publishTime).getFullYear()) : '',
    trackCount: songs.length,
    songs,
  }
}

// -------------------------------------------------------------- QR login

function mergeCookiePairs(current: string[], incoming: string[]): string[] {
  const values = new Map<string, string>()
  for (const pair of [...current, ...incoming]) {
    const name = pair.split('=', 1)[0]
    if (name && pair.includes('=')) values.set(name, pair)
  }
  return [...values.values()]
}

/** The QR flow is stateful: the unikey call seeds a session whose
 *  cookies must ride along on every check poll, or the scan and the
 *  poll never meet. The Worker is stateless, so the session string
 *  round-trips through the admin client (anonymous cookies only — the
 *  authenticated cookie from a successful login is stored server-side
 *  and never returned).
 *
 *  The flow runs over eapi, NOT weapi: weapi is silently muted from
 *  datacenter egress (both this sandbox and Cloudflare Workers),
 *  while the eapi QR endpoints answer normally (unikey + 801 check
 *  verified). */
export async function neteaseQrKey(): Promise<{ key: string; session: string }> {
  const seed = APP_COOKIE.split('; ')
  const { data, setCookies } = await eapiRaw(
    '/login/qrcode/unikey',
    '/api/login/qrcode/unikey',
    { type: 3 },
    seed.join('; '),
  )
  const unikey =
    (data as { data?: { unikey?: string }; unikey?: string }).data?.unikey ??
    (data as { unikey?: string }).unikey
  if (!unikey) throw new Error('netease did not return a qr key')
  return { key: unikey, session: mergeCookiePairs(seed, setCookies).join('; ') }
}

export interface QrCheckResult {
  status: number // 800 expired · 801 waiting · 802 scanned · 803 confirmed
  session: string // updated session for the next poll
  cookie: string // authenticated cookie on 803 (server-side use only)
}

export async function neteaseQrCheck(key: string, session: string): Promise<QrCheckResult> {
  const { data, setCookies } = await eapiRaw(
    '/login/qrcode/client/login',
    '/api/login/qrcode/client/login',
    { key, type: 3 },
    session,
  )
  const merged = mergeCookiePairs(session.split('; ').filter(Boolean), setCookies).join('; ')
  const code = (data as { code?: number }).code ?? 800
  let cookie = ''
  if (code === 803) {
    const fromBody = (data as { cookie?: unknown }).cookie
    const candidate = merged.includes('MUSIC_U')
      ? merged
      : typeof fromBody === 'string' && fromBody
        ? fromBody
        : ''
    // A 803 without a MUSIC_U is not a usable login; report it as
    // still-scanned so the admin keeps polling instead of storing junk.
    if (candidate.includes('MUSIC_U')) cookie = candidate
    else return { status: 802, session: merged, cookie: '' }
  }
  return { status: code, session: merged, cookie }
}

export async function neteaseAccount(
  cookie: string,
): Promise<{ nickname: string; avatar: string; vipType: number } | null> {
  if (!cookie) return null
  const shape = (data: {
    profile?: { nickname?: string; avatarUrl?: string; vipType?: number }
  }) =>
    data.profile?.nickname
      ? {
          nickname: data.profile.nickname,
          avatar: data.profile.avatarUrl ?? '',
          vipType: data.profile.vipType ?? 0,
        }
      : null
  try {
    const viaEapi = shape(
      await eapi<{ profile?: { nickname?: string; avatarUrl?: string; vipType?: number } }>(
        '/nuser/account/get',
        '/api/nuser/account/get',
        {},
        cookie,
      ),
    )
    if (viaEapi) return viaEapi
  } catch {
    // fall through to weapi
  }
  try {
    return shape(
      await weapi<{ profile?: { nickname?: string; avatarUrl?: string; vipType?: number } }>(
        '/nuser/account/get',
        {},
        cookie,
      ),
    )
  } catch {
    return null
  }
}

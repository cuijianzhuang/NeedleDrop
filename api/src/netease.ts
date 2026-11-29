// NetEase Cloud Music adapter — runs inside the Worker so the site
// needs no external API service. Search goes through NetEase's weapi
// (AES-CBC + RSA, the scheme the web client uses); playlist / album /
// song-detail use the plain JSON endpoints. When the owner has scanned
// a QR login in the admin console, the stored session cookie
// (site_config 'netease:cookie', never published) is attached to song
// URL requests so VIP tracks resolve too.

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

export async function weapi<T>(path: string, data: Record<string, unknown>, cookie = ''): Promise<T> {
  const secKey = randomSecKey()
  const once = await aesEncryptBase64(JSON.stringify(data), PRESET_KEY)
  const params = await aesEncryptBase64(once, secKey)
  const body = new URLSearchParams({ params, encSecKey: rsaEncryptReversed(secKey) })
  const response = await fetch(`${WEAPI_BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': UA,
      referer: 'https://music.163.com',
      ...(cookie ? { cookie } : {}),
    },
    body,
  })
  return (await response.json()) as T
}

async function plainGet<T>(path: string, cookie = ''): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      'user-agent': UA,
      referer: 'https://music.163.com',
      ...(cookie ? { cookie } : {}),
    },
  })
  return (await response.json()) as T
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

export async function neteaseSearch(
  keywords: string,
  type: 1 | 10 | 1000,
  limit: number,
  offset: number,
): Promise<{ songs?: NeteaseSong[]; albums?: unknown[]; playlists?: unknown[] }> {
  // Full cloudsearch sits behind weapi, which silently returns empty
  // bodies from datacenter egress (verified from this network; the
  // plain suggest endpoint answers normally). Suggest returns fewer
  // results (~12 per kind) but covers the common search-and-play
  // cases; song covers are enriched with one song/detail call.
  void limit
  void offset
  const data = await plainGet<{
    result?: {
      songs?: RawSong[]
      albums?: Record<string, unknown>[]
      playlists?: Record<string, unknown>[]
    }
  }>(`/search/suggest/web?s=${encodeURIComponent(keywords)}`)
  const result = data.result ?? {}
  if (type === 1) {
    const songs = (result.songs ?? []).map(normalizeSong)
    const missingCover = songs.filter((s) => !s.cover).map((s) => s.id)
    if (missingCover.length) {
      try {
        const detail = await plainGet<{ songs?: RawSong[] }>(
          `/song/detail?ids=${encodeURIComponent(`[${missingCover.join(',')}]`)}`,
        )
        const byId = new Map((detail.songs ?? []).map((s) => [s.id, normalizeSong(s)]))
        for (const song of songs) {
          if (!song.cover && byId.has(song.id)) song.cover = byId.get(song.id)!.cover
        }
      } catch {
        // covers are decorative; play resolution only needs the id
      }
    }
    return { songs }
  }
  if (type === 10) {
    const albums = result.albums ?? []
    return {
      albums: albums.map((a) => ({
        id: a.id,
        name: a.name,
        artist: ((a.artist as { name?: string })?.name ?? '') as string,
        cover: (a.picUrl ?? '') as string,
        year: '',
        trackCount: (a.size ?? 0) as number,
      })),
    }
  }
  const playlists = result.playlists ?? []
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

export async function neteaseSongUrl(id: number, cookie = ''): Promise<string | null> {
  if (cookie) {
    try {
      const data = await weapi<{ data?: { url?: string | null }[] }>(
        '/song/enhance/player/url/v1',
        { ids: `[${id}]`, level: 'standard', encodeType: 'flac' },
        cookie,
      )
      const url = data.data?.[0]?.url
      if (url) return url
    } catch {
      // fall through to the anonymous endpoint
    }
  }
  const data = await plainGet<{ data?: { url?: string | null }[] }>(
    `/song/enhance/player/url?ids=%5B${id}%5D&br=320000`,
    cookie,
  )
  return data.data?.[0]?.url ?? null
}

export async function neteasePlaylist(id: number, cookie = ''): Promise<NeteaseCollection> {
  const data = await plainGet<{
    result?: {
      name: string
      coverImgUrl?: string
      creator?: { nickname?: string }
      tracks?: RawSong[]
    }
  }>(`/playlist/detail?id=${id}`, cookie)
  const result = data.result ?? { name: '' }
  const songs = (result.tracks ?? []).map(normalizeSong)
  return {
    id,
    kind: 'playlist',
    name: result.name,
    artist: result.creator?.nickname ?? '',
    cover: result.coverImgUrl ?? songs[0]?.cover ?? '',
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

export async function neteaseQrKey(): Promise<string> {
  const data = await weapi<{ data?: { unikey?: string } }>('/login/qrcode/unikey', { type: 1 })
  if (!data.data?.unikey) throw new Error('netease did not return a qr key')
  return data.data.unikey
}

export interface QrCheckResult {
  status: number // 800 expired · 801 waiting · 802 scanned · 803 confirmed
  cookie: string // present on 803
}

/** The raw weapi check returns its session cookies via Set-Cookie;
 *  collect them into a single Cookie header value for storage. */
export async function neteaseQrCheck(key: string): Promise<QrCheckResult> {
  const secKey = randomSecKey()
  const once = await aesEncryptBase64(JSON.stringify({ key, type: 1 }), PRESET_KEY)
  const params = await aesEncryptBase64(once, secKey)
  const body = new URLSearchParams({ params, encSecKey: rsaEncryptReversed(secKey) })
  const response = await fetch(`${WEAPI_BASE}/login/qrcode/client/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': UA,
      referer: 'https://music.163.com',
    },
    body,
  })
  const data = (await response.json()) as { code?: number }
  let cookie = ''
  if (data.code === 803) {
    const setCookies =
      typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
    cookie = setCookies
      .map((line) => line.split(';')[0].trim())
      .filter(Boolean)
      .join('; ')
  }
  return { status: data.code ?? 800, cookie }
}

export async function neteaseAccount(
  cookie: string,
): Promise<{ nickname: string; avatar: string; vipType: number } | null> {
  if (!cookie) return null
  try {
    const data = await weapi<{
      profile?: { nickname?: string; avatarUrl?: string; vipType?: number }
    }>('/nuser/account/get', {}, cookie)
    if (!data.profile?.nickname) return null
    return {
      nickname: data.profile.nickname,
      avatar: data.profile.avatarUrl ?? '',
      vipType: data.profile.vipType ?? 0,
    }
  } catch {
    return null
  }
}

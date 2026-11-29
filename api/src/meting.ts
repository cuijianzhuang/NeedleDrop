// Meting-API client for the OpenMusic-Meting-API service: one
// deployment fronts NetEase / QQ (tencent) / Qishui / Kugou
// behind a unified GET /api?server=&type=&id= surface, and
// holds those platforms' accounts itself.
//
// Programmatic access always needs an API Token (Bearer). While
// the service's OpenMusic auth switch is on (the default), each
// request also carries a short-lived assertion signed with the
// token, exactly as the service's verifier expects
// (docs/OPENMUSIC_AUTH.md):
//   assertion = base64url(JSON {v:1, sub:'openmusic:system',
//               purpose:'system', ts:<sec>, nonce:<24 chars>})
//   signature = base64url(HMAC-SHA256(token, [
//                 assertion, 'GET', pathname+search,
//                 sha256hex('')].join('\n')))
// NeedleDrop calls as a trusted server-side integrator, hence
// purpose 'system'. The signed path is the exact string put on
// the wire — no proxy between the Worker and the service may
// rewrite it. The token is a server-side secret, never shipped
// to the browser.

export type MetingServer = 'netease' | 'tencent' | 'qishui' | 'kugou'
export const METING_SERVERS: readonly MetingServer[] = ['netease', 'tencent', 'qishui', 'kugou']

export function isMetingServer(value: string): value is MetingServer {
  return (METING_SERVERS as readonly string[]).includes(value)
}

export interface MetingTrack {
  id: string
  // Deployments differ per platform: tencent fills title/author,
  // qishui fills name/artist. Read both.
  title?: string
  author?: string
  name?: string
  artist?: string
  url: string
  pic: string
  lrc: string
  duration?: number
}

export class MetingError extends Error {
  code: string
  status: number
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export interface MetingConfig {
  baseUrl: string
  token: string
}

const encoder = new TextEncoder()

function base64urlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function sha256Hex(text: string): Promise<string> {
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

/** One signed GET against the service's /api. Returns the raw
 *  response; callers interpret the body per type. */
async function metingGet(cfg: MetingConfig, params: Record<string, string>): Promise<Response> {
  const base = new URL(cfg.baseUrl)
  const prefix = base.pathname.replace(/\/+$/, '')
  const query = new URLSearchParams(params).toString()
  const path = `${prefix}/api?${query}`
  const assertion = base64urlEncode(
    encoder.encode(
      JSON.stringify({
        v: 1,
        sub: 'openmusic:system',
        purpose: 'system',
        ts: Math.floor(Date.now() / 1000),
        nonce: base64urlEncode(crypto.getRandomValues(new Uint8Array(18))),
      }),
    ),
  )
  const payload = [assertion, 'GET', path, await sha256Hex('')].join('\n')
  const signature = base64urlEncode(await hmacSha256(cfg.token, payload))
  return fetch(`${base.origin}${path}`, {
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'X-OpenMusic-Assertion': assertion,
      'X-OpenMusic-Signature': signature,
    },
    signal: AbortSignal.timeout(25000),
  })
}

async function throwIfError(response: Response): Promise<void> {
  if (response.ok) return
  const data = (await response.json().catch(() => null)) as { code?: string; error?: string } | null
  throw new MetingError(
    response.status,
    data?.code || `HTTP_${response.status}`,
    data?.error || `meting request failed (${response.status})`,
  )
}

/** Track-list types (song / playlist / search / search_playlist)
 *  return a JSON array of tracks. */
export async function metingTracks(
  cfg: MetingConfig,
  server: MetingServer,
  type: 'song' | 'playlist' | 'search' | 'search_playlist',
  id: string,
): Promise<MetingTrack[]> {
  const response = await metingGet(cfg, { server, type, id })
  await throwIfError(response)
  const data = (await response.json().catch(() => null)) as MetingTrack[] | null
  if (!Array.isArray(data)) throw new MetingError(response.status, 'BAD_RESPONSE', 'meting track list was not an array')
  return data
}

/** Playable URL for one track. A 403 MUSIC_URL_UNAVAILABLE is a
 *  normal "this account pool cannot play it" and maps to null;
 *  auth/config failures throw so callers can surface them. For
 *  qishui the returned URL points back at the Meting service
 *  (/audio/qishui?t=...) and still needs signed headers — the
 *  caller rewrites those to the local audio proxy. */
export async function metingSongUrl(
  cfg: MetingConfig,
  server: MetingServer,
  id: string,
): Promise<{ url: string; duration?: number } | null> {
  const response = await metingGet(cfg, { server, type: 'url', id, quality: 'standard' })
  if (response.status === 403) return null
  await throwIfError(response)
  const data = (await response.json().catch(() => null)) as { url?: string; duration?: number } | null
  if (!data?.url) return null
  return { url: data.url, duration: data.duration }
}

/** LRC text for one track ('' when the platform has none). */
export async function metingLyric(cfg: MetingConfig, server: MetingServer, id: string): Promise<string> {
  const response = await metingGet(cfg, { server, type: 'lrc', id })
  if (response.status === 404) return ''
  await throwIfError(response)
  const text = await response.text()
  // A JSON error body can ride a 200 on some deployments; only
  // accept text that actually looks like LRC / plain lyrics.
  if (text.trimStart().startsWith('{')) return ''
  return text
}

/** Fetch a URL ON the Meting service itself (the qishui audio
 *  endpoint) with the same signed headers, streaming the body
 *  back — the browser cannot present those headers itself.
 *  The caller must have origin-checked the URL already. */
export async function metingProxyFetch(cfg: MetingConfig, url: URL, range: string | null): Promise<Response> {
  const path = `${url.pathname}${url.search}`
  const assertion = base64urlEncode(
    encoder.encode(
      JSON.stringify({
        v: 1,
        sub: 'openmusic:system',
        purpose: 'system',
        ts: Math.floor(Date.now() / 1000),
        nonce: base64urlEncode(crypto.getRandomValues(new Uint8Array(18))),
      }),
    ),
  )
  const payload = [assertion, 'GET', path, await sha256Hex('')].join('\n')
  const signature = base64urlEncode(await hmacSha256(cfg.token, payload))
  return fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'X-OpenMusic-Assertion': assertion,
      'X-OpenMusic-Signature': signature,
      ...(range ? { Range: range } : {}),
    },
    signal: AbortSignal.timeout(60000),
  })
}

/** Platforms are inconsistent about duration units (tencent
 *  and qishui report milliseconds in track payloads, the rest
 *  seconds). Anything above 10000 cannot be seconds for a
 *  single song, so treat it as milliseconds. */
export function metingDurationSeconds(server: MetingServer, duration: number | undefined): number {
  void server
  if (!duration || duration <= 0) return 0
  if (duration > 10000) return Math.round(duration / 1000)
  return Math.round(duration)
}

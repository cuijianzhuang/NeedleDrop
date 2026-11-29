// NeedleDrop QR relay — a tiny zero-dependency Node service that runs
// on the owner's own VPS and mints NetEase QR-login sessions from a
// normal server IP.
//
// Why this exists: the Worker's own egress (Cloudflare datacenter
// IPs) gets its QR sessions risk-blocked by NetEase when the phone
// app tries to confirm them ("device environment abnormal"). The
// same weapi flow from an ordinary VPS with a desktop-client session
// confirms fine — this is exactly how qq01-hub/OpenMusic-Meting-API
// runs it. The Worker delegates ONLY the two QR calls here; search,
// playback and lyrics stay in the Worker.
//
// Endpoints (all but /health require the x-relay-secret header):
//   GET  /health          -> { ok: true }
//   POST /qr/key          -> { key, qrUrl }
//   GET  /qr/check?key=   -> { status } | { status: 803, cookie }
//
// The authenticated cookie is returned exactly once per session to
// the secret holder (the Worker), which stores it in D1.

import { createServer } from 'node:http'
import {
  createCipheriv,
  createPublicKey,
  publicEncrypt,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

const PORT = Number(process.env.PORT || 3900)
const SECRET = process.env.RELAY_SECRET || ''
if (!SECRET) {
  console.error('RELAY_SECRET is required')
  process.exit(1)
}

// ------------------------------------------------------------- weapi crypto

const PRESET_KEY = '0CoJUm6Qyw8W8jud'
const AES_IV = '0102030405060708'
const RSA_MODULUS_HEX =
  '00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7'
const BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/3.1.30.203753'

const rsaPublicKey = createPublicKey({
  format: 'jwk',
  key: {
    kty: 'RSA',
    n: Buffer.from(RSA_MODULUS_HEX, 'hex').toString('base64url'),
    e: 'AQAB',
  },
})

function aesEncryptBase64(text, key) {
  const cipher = createCipheriv('aes-128-cbc', Buffer.from(key), Buffer.from(AES_IV))
  return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]).toString('base64')
}

function weapiEncrypt(data) {
  const secKey = [...randomBytes(16)].map((b) => BASE62[b % BASE62.length]).join('')
  const params = aesEncryptBase64(aesEncryptBase64(JSON.stringify(data), PRESET_KEY), secKey)
  const reversed = Buffer.from([...secKey].reverse().join(''), 'utf8')
  const encSecKey = publicEncrypt(
    { key: rsaPublicKey, padding: 1 /* RSA_PKCS1_PADDING */ },
    reversed,
  ).toString('hex')
  return { params, encSecKey }
}

function parseSetCookies(headers) {
  const list = []
  const raw = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
  for (const line of raw) {
    const pair = String(line).split(';')[0].trim()
    if (pair.includes('=')) list.push(pair)
  }
  return list
}

function mergeCookies(current, incoming) {
  const values = new Map()
  for (const pair of [...current, ...incoming]) {
    const name = String(pair).split('=', 1)[0]
    if (name && String(pair).includes('=')) values.set(name, String(pair))
  }
  return [...values.values()]
}

async function weapiPost(path, data, cookies) {
  const csrf = (cookies.join('; ').match(/__csrf=([^;]+)/) || [])[1] || ''
  const payload = weapiEncrypt({ ...data, csrf_token: csrf })
  const response = await fetch(`https://music.163.com/weapi/${path}`, {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      'user-agent': DESKTOP_UA,
      'content-type': 'application/x-www-form-urlencoded',
      referer: 'https://music.163.com/',
      origin: 'https://music.163.com',
      cookie: cookies.join('; '),
    },
    body: new URLSearchParams(payload).toString(),
  })
  const body = await response.json()
  return { body, cookies: mergeCookies(cookies, parseSetCookies(response.headers)) }
}

// ------------------------------------------- anonymous token + QR sessions

let anonymousCookie = null

async function mintAnonymousToken() {
  const deviceId = randomBytes(24).toString('hex')
  const username = Buffer.from(deviceId).toString('base64')
  const seed = ['os=pc', 'appver=3.1.30.203753']
  const { cookies } = await weapiPost('register/anonimous', { username }, seed)
  const musicA = cookies.find((c) => c.startsWith('MUSIC_A='))
  if (!musicA) throw new Error('anonymous registration returned no MUSIC_A')
  anonymousCookie = musicA
  return musicA
}

async function sessionSeed() {
  const hex32 = () => randomBytes(16).toString('hex')
  const musicA = anonymousCookie ?? (await mintAnonymousToken())
  return [
    '__remember_me=true',
    `_ntes_nuid=${hex32()}`,
    `NMTID=${hex32()}`,
    'os=pc',
    'appver=3.1.30.203753',
    musicA,
  ]
}

const sessions = new Map()
const SESSION_TTL_MS = 10 * 60 * 1000

function pruneSessions() {
  const now = Date.now()
  for (const [key, session] of sessions) {
    if (now - session.createdAt > SESSION_TTL_MS) sessions.delete(key)
  }
  while (sessions.size > 200) sessions.delete(sessions.keys().next().value)
}

async function createQrSession() {
  pruneSessions()
  const seed = await sessionSeed()
  const { body, cookies } = await weapiPost('login/qrcode/unikey', { type: 3 }, seed)
  const unikey = body?.unikey || body?.data?.unikey
  if (!unikey) throw new Error(body?.message || body?.msg || 'unikey failed')
  sessions.set(unikey, {
    cookies,
    phase: 'waiting',
    result: null,
    inflight: null,
    createdAt: Date.now(),
  })
  return { key: unikey, qrUrl: `https://music.163.com/login?codekey=${unikey}` }
}

async function checkQrSession(key) {
  const session = sessions.get(key)
  if (!session) return { status: 800 }
  if (session.result) return session.result
  if (session.inflight) return session.inflight
  session.inflight = (async () => {
    try {
      const { body, cookies } = await weapiPost(
        'login/qrcode/client/login',
        { key, type: 3 },
        session.cookies,
      )
      session.cookies = cookies
      const code = Number(body?.code) || 800
      if (code === 803) {
        const fromBody = typeof body?.cookie === 'string' ? body.cookie : ''
        const merged = cookies.join('; ')
        const cookie = merged.includes('MUSIC_U') ? merged : fromBody
        if (cookie.includes('MUSIC_U')) {
          session.result = { status: 803, cookie }
          session.phase = 'confirmed'
          return session.result
        }
        return { status: 802 }
      }
      if (code === 800) {
        session.result = { status: 800 }
        session.phase = 'expired'
        return session.result
      }
      return { status: code }
    } finally {
      session.inflight = null
    }
  })()
  return session.inflight
}

// ------------------------------------------------------------------- server

function secretOk(request) {
  const given = Buffer.from(request.headers['x-relay-secret'] || '')
  const expected = Buffer.from(SECRET)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

function send(response, status, data) {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(data))
}

createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  try {
    if (url.pathname === '/health') return send(response, 200, { ok: true })
    if (!secretOk(request)) return send(response, 401, { error: 'unauthorized' })
    if (url.pathname === '/qr/key' && request.method === 'POST') {
      return send(response, 200, await createQrSession())
    }
    if (url.pathname === '/qr/check' && request.method === 'GET') {
      const key = url.searchParams.get('key') || ''
      if (!key) return send(response, 400, { error: 'key required' })
      return send(response, 200, await checkQrSession(key))
    }
    return send(response, 404, { error: 'not found' })
  } catch (error) {
    return send(response, 502, { error: String(error?.message || error) })
  }
}).listen(PORT, () => {
  console.log(`qr-relay listening on :${PORT}`)
})

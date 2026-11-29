/** Umami -> footer-stats adapter.
 *
 * The site's footer expects one JSON document:
 * { totalVisitors, todayVisitors, activeUsers }. Umami's API
 * speaks a different shape, so this module translates:
 *   totalVisitors  = unique visitors since 2000-01-01
 *   todayVisitors  = unique visitors since midnight Asia/Shanghai
 *   activeUsers    = visitors active right now (Umami /active)
 *
 * Auth: an API key when one is configured (Umami Cloud), else
 * the self-hosted login flow (POST /api/auth/login -> Bearer
 * token, cached per isolate and refreshed once on a 401).
 */

export interface UmamiConfig {
  baseUrl: string
  websiteId: string
  apiKey: string
  username: string
  password: string
}

export interface FooterStats {
  totalVisitors: number
  todayVisitors: number
  activeUsers: number
}

const DAY_MS = 86_400_000
const EPOCH_MS = 946_684_800_000 // 2000-01-01 — "all time" for totals

/** Start of today in Asia/Shanghai (UTC+8, no DST), as epoch ms. */
export function shanghaiDayStartMs(now: number): number {
  const offset = 8 * 3_600_000
  return Math.floor((now + offset) / DAY_MS) * DAY_MS - offset
}

/** Umami wraps stats values as { value, prev } in newer versions
 *  and returns plain numbers in older ones — accept both. */
export function statValue(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  if (v && typeof v === 'object' && 'value' in v) {
    const n = Number((v as { value: unknown }).value)
    return Number.isFinite(n) ? n : 0
  }
  return 0
}

/** /active returns [{ visitors: n }] (v2) or { visitors: n }. */
export function activeValue(body: unknown): number {
  const row = Array.isArray(body) ? body[0] : body
  if (row && typeof row === 'object' && 'visitors' in row) {
    const n = Number((row as { visitors: unknown }).visitors)
    return Number.isFinite(n) ? n : 0
  }
  return 0
}

let tokenCache: { key: string; token: string } | null = null
let loginInflight: { key: string; promise: Promise<string> } | null = null

async function umamiLogin(cfg: UmamiConfig): Promise<string> {
  const key = `${cfg.baseUrl}|${cfg.username}`
  if (tokenCache?.key === key) return tokenCache.token
  if (loginInflight?.key === key) return loginInflight.promise
  const promise = (async () => {
    const res = await fetch(`${cfg.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: cfg.username, password: cfg.password }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`umami login failed: ${res.status}`)
    const body = (await res.json().catch(() => null)) as { token?: string } | null
    if (!body?.token) throw new Error('umami login failed: no token')
    tokenCache = { key, token: body.token }
    return body.token
  })()
  loginInflight = { key, promise }
  try {
    return await promise
  } finally {
    if (loginInflight?.promise === promise) loginInflight = null
  }
}

async function umamiGet(cfg: UmamiConfig, path: string): Promise<unknown> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (cfg.apiKey) {
    // Both documented key headers: x-umami-api-key (official API-key
    // doc) and Bearer (current Cloud docs) — either is accepted.
    headers['x-umami-api-key'] = cfg.apiKey
    headers.authorization = `Bearer ${cfg.apiKey}`
  } else {
    headers.authorization = `Bearer ${await umamiLogin(cfg)}`
  }
  let res = await fetch(`${cfg.baseUrl}${path}`, { headers, signal: AbortSignal.timeout(10_000) })
  if (res.status === 401 && !cfg.apiKey) {
    // Cached token expired — drop it, log in again, retry once.
    tokenCache = null
    headers.authorization = `Bearer ${await umamiLogin(cfg)}`
    res = await fetch(`${cfg.baseUrl}${path}`, { headers, signal: AbortSignal.timeout(10_000) })
  }
  if (!res.ok) throw new Error(`umami request failed: ${res.status} ${path}`)
  return res.json().catch(() => null)
}

export async function fetchUmamiStats(cfg: UmamiConfig, now = Date.now()): Promise<FooterStats> {
  const statsPath = (startAt: number) =>
    `/websites/${encodeURIComponent(cfg.websiteId)}/stats?startAt=${startAt}&endAt=${now}`
  const [total, today, active] = await Promise.all([
    umamiGet(cfg, statsPath(EPOCH_MS)),
    umamiGet(cfg, statsPath(shanghaiDayStartMs(now))),
    umamiGet(cfg, `/websites/${encodeURIComponent(cfg.websiteId)}/active`),
  ])
  return {
    totalVisitors: statValue((total as { visitors?: unknown } | null)?.visitors),
    todayVisitors: statValue((today as { visitors?: unknown } | null)?.visitors),
    activeUsers: activeValue(active),
  }
}

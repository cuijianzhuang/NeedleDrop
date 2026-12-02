// Runtime site configuration.
//
// The site is configured by /site.json (served from public/), so a deployer
// can rename the site, point it at their own media bucket, or wire up their
// own stats without rebuilding. VITE_* env vars remain as build-time
// fallbacks for older deployments; site.json fields win when non-empty.

export interface SiteConfig {
  title: string
  subtitle: string
  description: string
  authorName: string
  authorUrl: string
  baseUrl: string
  mediaBaseUrl: string
  statsApiUrl: string
  umamiSrc: string
  umamiWebsiteId: string
  about: string
  playerSkin: 'vinyl' | 'ipod'
  wheelColor: string
  /** NetEase Cloud Music integration (search / import / playback via
   *  the Worker's /api/netease adapter). On unless explicitly off. */
  neteaseEnabled: boolean
  togetherEnabled: boolean
  /** Base URL of the owner's OpenMusic-Meting-API deployment
   *  (QQ / Qishui / Kugou sources). Empty = sources off; the
   *  API Token itself is a server-side secret, never here. */
  metingApiUrl: string
  /** Base URL of the backend API. Empty (default) = same origin: the
   *  API runs as Pages Functions inside this very deployment. Set it
   *  only to point at a separately deployed API. */
  apiBaseUrl: string
}

export const SITE_DEFAULTS: SiteConfig = {
  title: 'NeedleDrop',
  subtitle: '',
  description: 'No music, no life.',
  authorName: '',
  authorUrl: '',
  baseUrl: '',
  mediaBaseUrl: '',
  statsApiUrl: '',
  umamiSrc: '',
  umamiWebsiteId: '',
  about: '',
  playerSkin: 'vinyl',
  wheelColor: '#e52d27',
  neteaseEnabled: true,
  togetherEnabled: true,
  metingApiUrl: '',
  apiBaseUrl: '',
}

type EnvLike = Record<string, string | undefined>

function envFallbacks(env: EnvLike): Partial<SiteConfig> {
  const out: Partial<SiteConfig> = {}
  if (env.VITE_BASE_URL) out.baseUrl = env.VITE_BASE_URL
  if (env.VITE_R2_PUBLIC_URL) out.mediaBaseUrl = env.VITE_R2_PUBLIC_URL
  if (env.VITE_STATS_API_URL) out.statsApiUrl = env.VITE_STATS_API_URL
  if (env.VITE_API_BASE_URL) out.apiBaseUrl = env.VITE_API_BASE_URL
  return out
}

/** Merge a partial config (from site.json) over defaults + env fallbacks.
 *  Empty strings in the partial do not override a non-empty fallback. */
export function mergeSiteConfig(
  partial: Partial<SiteConfig> | null | undefined,
  env: EnvLike = {},
): SiteConfig {
  const merged: SiteConfig = { ...SITE_DEFAULTS, ...envFallbacks(env) }
  if (partial) {
    for (const key of Object.keys(SITE_DEFAULTS) as (keyof SiteConfig)[]) {
      if (key === 'playerSkin') continue // validated below
      const value = partial[key]
      if (typeof value === 'string' && value !== '') {
        ;(merged as unknown as Record<string, string>)[key] = value
      }
    }
    if (partial.playerSkin === 'ipod' || partial.playerSkin === 'vinyl') {
      merged.playerSkin = partial.playerSkin
    }
    // Config snapshots store every value as a string; accept both the
    // boolean and its string form.
    const ne = (partial as Record<string, unknown>).neteaseEnabled
    if (ne === false || ne === 'false') merged.neteaseEnabled = false
    if (ne === true || ne === 'true') merged.neteaseEnabled = true
    const tg = (partial as Record<string, unknown>).togetherEnabled
    if (tg === false || tg === 'false') merged.togetherEnabled = false
    if (tg === true || tg === 'true') merged.togetherEnabled = true
  }
  merged.baseUrl = merged.baseUrl.replace(/\/+$/, '')
  merged.mediaBaseUrl = merged.mediaBaseUrl.replace(/\/+$/, '')
  merged.apiBaseUrl = merged.apiBaseUrl.replace(/\/+$/, '')
  merged.metingApiUrl = merged.metingApiUrl.replace(/\/+$/, '')
  return merged
}

/** Resolve a library media path against the configured media base URL.
 *  - Full URLs (http/https/data:) pass through unchanged.
 *  - The ${R2_PUBLIC_URL} placeholder is ALWAYS replaced (with the base, or
 *    with '' so the path becomes site-relative) — previously it was only
 *    replaced when an env var was set, which broke every cover and track
 *    for deployments without one. */
const R2_PLACEHOLDER = /\$\{R2_PUBLIC_URL\}/g

export function resolveMediaUrl(src: string, mediaBaseUrl: string): string {
  if (!src) return src
  if (/^(https?:)?\/\//i.test(src) || src.startsWith('data:')) {
    return src.includes('${R2_PUBLIC_URL}')
      ? src.replace(R2_PLACEHOLDER, mediaBaseUrl.replace(/\/+$/, ''))
      : src
  }
  return src.replace(R2_PLACEHOLDER, mediaBaseUrl.replace(/\/+$/, ''))
}

let current: SiteConfig = mergeSiteConfig(null, readEnv())

function readEnv(): EnvLike {
  try {
    return (import.meta as unknown as { env?: EnvLike }).env ?? {}
  } catch {
    return {}
  }
}

export function getSiteConfig(): SiteConfig {
  return current
}

export function setSiteConfig(config: SiteConfig): void {
  current = config
}

/** Fetch /site.json and install the merged result as the current config.
 *  Any failure (missing file, bad JSON) keeps the defaults + env fallbacks.
 *  The published config snapshot from the backend (ADMIN.md A1) wins over
 *  the bundled site.json. The backend is same-origin by default (Pages
 *  Functions, apiBaseUrl ''); a non-empty apiBaseUrl points at a remote
 *  API instead. A non-JSON response (a purely static deployment serving
 *  the SPA fallback) is ignored. */
export async function loadSiteConfig(
  fetcher: typeof fetch = fetch,
): Promise<SiteConfig> {
  try {
    const response = await fetcher('/site.json')
    if (response.ok) {
      const data = (await response.json()) as Partial<SiteConfig>
      current = mergeSiteConfig(data, readEnv())
    }
  } catch {
    // Keep defaults; a missing site.json must never break startup.
  }
  try {
    const response = await fetcher(`${current.apiBaseUrl}/api/config`)
    const contentType = response.headers?.get?.('content-type') ?? ''
    if (response.ok && contentType.includes('json')) {
      const published = (await response.json()) as Partial<SiteConfig>
      // The API base itself always comes from the bundled config.
      current = { ...mergeSiteConfig(published, {}), apiBaseUrl: current.apiBaseUrl }
    }
  } catch {
    // No backend (or it is down); bundled site.json stays in effect.
  }
  return current
}

/** Inject the Umami script tag when (and only when) it is configured. */
export function applyUmami(config: SiteConfig): void {
  if (!config.umamiSrc || !config.umamiWebsiteId) return
  if (document.querySelector('script[data-vinyl-umami]')) return
  const script = document.createElement('script')
  script.defer = true
  script.src = config.umamiSrc
  script.dataset.websiteId = config.umamiWebsiteId
  script.dataset.vinylUmami = ''
  document.head.appendChild(script)
}

/** Effective player skin: mobile viewports always get the iPod skin
 *  (the touch-native player); larger screens follow the configured
 *  skin. A config of 'ipod' therefore shows iPod everywhere. */
export function resolvePlayerSkin(
  configured: SiteConfig['playerSkin'],
  isMobileViewport: boolean,
): SiteConfig['playerSkin'] {
  return configured === 'ipod' || isMobileViewport ? 'ipod' : 'vinyl'
}

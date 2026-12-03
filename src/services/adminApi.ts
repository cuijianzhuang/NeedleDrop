// Client for the needledrop-api admin endpoints (ADMIN.md A2/A3).
// All requests carry the session cookie (credentials: 'include'); the
// API base comes from the runtime site config.
import { getSiteConfig } from '../config/site'

export interface DraftTrack {
  id: string
  album_id: string
  title: string
  file_key: string
  track_no: number
  duration: number | null
}

export interface DraftAlbum {
  id: string
  artist: string
  title: string
  year: string
  genre: string
  folder: string
  cover_key: string
  sort: number
  tracks: DraftTrack[]
}

export interface Draft {
  albums: DraftAlbum[]
  config: Record<string, string>
}

export interface NeteaseAccount {
  nickname: string
  avatar: string
  vipType: number
}

/** One entry of the NetEase source-account pool (no cookie —
 *  those never leave the server). Order is failover order:
 *  the first entry is the primary account. */
export interface NeteaseAccountPublic {
  id: string
  label: string
  nickname: string
  avatar: string
  vipType: number
  valid: boolean
}

export interface PublishVersion {
  id: number
  note: string
  snapshot_key: string
  created_at: string
}

export interface PublishState {
  published: boolean
  albumChanges: number
  configChanges: number
  totalChanges: number
  lastVersion: { id: number; note: string; created_at: string } | null
}

export interface TogetherRoomRow {
  code: string
  name: string
  ownerName: string
  memberCount: number
  currentTitle: string | null
  createdAt: number
  lastActiveAt: number
}

export interface AuditEntry {
  id: number
  ts: string
  action: string
  detail: string
}

function base(): string {
  return getSiteConfig().apiBaseUrl
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${base()}${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  const data = (await response.json().catch(() => ({}))) as T & { error?: string }
  if (!response.ok) {
    throw new Error(data.error || `request failed (${response.status})`)
  }
  return data
}

export const adminApi = {
  status: () => call<{ setupDone: boolean; authed: boolean; github: boolean }>('/api/admin/status'),
  setup: (setupToken: string, password: string) =>
    call<{ ok: boolean }>('/api/admin/setup', {
      method: 'POST',
      body: JSON.stringify({ setupToken, password }),
    }),
  login: (password: string) =>
    call<{ ok: boolean }>('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  logout: () => call<{ ok: boolean }>('/api/admin/logout', { method: 'POST' }),
  draft: () => call<Draft>('/api/admin/draft'),
  syncAlbum: (id: string) =>
    call<{ ok: boolean; changed: boolean; before: number; after: number }>(
      `/api/admin/albums/${encodeURIComponent(id)}/sync`,
      { method: 'POST' },
    ),
  syncSources: () =>
    call<{ ok: boolean; checked: number; changed: number; failed: number }>('/api/admin/sync-sources', {
      method: 'POST',
    }),
  saveAlbum: (album: DraftAlbum) =>
    call<{ ok: boolean }>(`/api/admin/albums/${encodeURIComponent(album.id)}`, {
      method: 'PUT',
      body: JSON.stringify(album),
    }),
  deleteAlbum: (id: string) =>
    call<{ ok: boolean }>(`/api/admin/albums/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  saveConfig: (config: Record<string, string>) =>
    call<{ ok: boolean }>('/api/admin/config', { method: 'PUT', body: JSON.stringify(config) }),
  publish: (note: string) =>
    call<{ ok: boolean; versionId: number }>('/api/admin/publish', {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),
  publishState: () => call<PublishState>('/api/admin/publish-state'),
  togetherRooms: async (): Promise<{ rooms: TogetherRoomRow[] }> => {
    // The endpoint returns raw registry rows (snake_case); map them.
    const data = await call<{
      rooms: Array<{
        code: string
        name: string
        owner_name: string
        member_count: number
        current_title: string | null
        created_at: number
        last_active_at: number
      }>
    }>('/api/admin/together/rooms')
    return {
      rooms: data.rooms.map((r) => ({
        code: r.code,
        name: r.name,
        ownerName: r.owner_name,
        memberCount: r.member_count,
        currentTitle: r.current_title,
        createdAt: r.created_at,
        lastActiveAt: r.last_active_at,
      })),
    }
  },
  closeTogetherRoom: (code: string) =>
    call<{ ok: boolean }>(`/api/admin/together/rooms/${encodeURIComponent(code)}/close`, { method: 'POST' }),
  versions: () => call<{ versions: PublishVersion[] }>('/api/admin/versions'),
  rollback: (versionId: number) =>
    call<{ ok: boolean }>('/api/admin/rollback', {
      method: 'POST',
      body: JSON.stringify({ versionId }),
    }),
  audit: () => call<{ entries: AuditEntry[] }>('/api/admin/audit'),
  neteaseQrKey: () => call<{ key: string; session: string; qrUrl: string }>('/api/admin/netease/qr-key'),
  neteaseQrCheck: (key: string, session: string) =>
    call<{ status: number; session?: string; account?: NeteaseAccount | null }>(
      `/api/admin/netease/qr-check?key=${encodeURIComponent(key)}&session=${encodeURIComponent(session)}`,
    ),
  neteaseAccount: () => call<{ account: NeteaseAccount | null }>('/api/admin/netease/account'),
  neteaseAccounts: () => call<{ accounts: NeteaseAccountPublic[] }>('/api/admin/netease/accounts'),
  neteaseAddAccount: (cookie: string, label: string) =>
    call<{ account: NeteaseAccountPublic }>('/api/admin/netease/accounts', {
      method: 'POST',
      body: JSON.stringify({ cookie, label }),
    }),
  neteaseRemoveAccount: (id: string) =>
    call<{ ok: boolean }>(`/api/admin/netease/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  mailStatus: () =>
    call<{ from: string; apiBase: string; configured: boolean }>('/api/admin/mail'),
  mailSave: (body: { apiKey?: string; from?: string; apiBase?: string }) =>
    call<{ ok: boolean }>('/api/admin/mail', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  metingStatus: () => call<{ url: string; hasToken: boolean }>('/api/admin/meting'),
  metingSave: (url: string, token?: string) =>
    call<{ ok: boolean }>('/api/admin/meting', {
      method: 'POST',
      body: JSON.stringify(token ? { url, token } : { url }),
    }),
  metingTest: () =>
    call<{
      servers: { server: string; ok: boolean; count?: number; code?: string; error?: string }[]
    }>('/api/admin/meting/test', { method: 'POST' }),
  githubStatus: () =>
    call<{ hasClientId: boolean; hasClientSecret: boolean; adminLogin: string; configured: boolean }>('/api/admin/github'),
  githubSave: (body: { clientId?: string; clientSecret?: string; adminLogin?: string }) =>
    call<{ ok: boolean }>('/api/admin/github', { method: 'POST', body: JSON.stringify(body) }),
  umamiStatus: () => call<{ hasApiKey: boolean; hasLogin: boolean }>('/api/admin/umami'),
  umamiSave: (body: { apiKey?: string; username?: string; password?: string }) =>
    call<{ ok: boolean }>('/api/admin/umami', { method: 'POST', body: JSON.stringify(body) }),
  umamiTest: () =>
    call<{ ok: boolean; stats: { totalVisitors: number; todayVisitors: number; activeUsers: number } }>(
      '/api/admin/umami/test',
      { method: 'POST' },
    ),
  neteaseMakePrimary: (id: string) =>
    call<{ ok: boolean }>(`/api/admin/netease/accounts/${encodeURIComponent(id)}/primary`, { method: 'POST' }),
  neteaseCookieLogin: (cookie: string) =>
    call<{ account: NeteaseAccount | null }>('/api/admin/netease/cookie', {
      method: 'POST',
      body: JSON.stringify({ cookie }),
    }),
  neteaseLogout: () => call<{ ok: boolean }>('/api/admin/netease/logout', { method: 'POST' }),
  async upload(file: File): Promise<{ key: string; url: string }> {
    const form = new FormData()
    form.append('file', file)
    const response = await fetch(`${base()}/api/admin/upload`, {
      method: 'POST',
      credentials: 'include',
      body: form,
    })
    const data = (await response.json().catch(() => ({}))) as { key: string; url: string; error?: string }
    if (!response.ok) throw new Error(data.error || `upload failed (${response.status})`)
    return data
  },
}

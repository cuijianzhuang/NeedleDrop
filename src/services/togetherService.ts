// Listen Together — guest identity, REST calls and the room WebSocket.
//
// Identity is deliberately account-free (the site has no user system):
// a random UUID per browser plus a self-chosen nickname, both kept in
// localStorage. The room protocol itself lives server-side in
// api/src/togetherCore.ts; this client speaks its JSON frames.

export interface GuestIdentity {
  guestId: string
  name: string
}

const GUEST_KEY = 'needledrop:guest'
const RECENT_KEY = 'needledrop:recent-rooms'

export function loadGuestIdentity(): GuestIdentity {
  try {
    const raw = localStorage.getItem(GUEST_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as GuestIdentity
      if (parsed.guestId) return { guestId: parsed.guestId, name: parsed.name ?? '' }
    }
  } catch {
    // Corrupt storage: fall through and mint a fresh identity.
  }
  const identity: GuestIdentity = {
    guestId:
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`,
    name: '',
  }
  saveGuestIdentity(identity)
  return identity
}

export function saveGuestIdentity(identity: GuestIdentity): void {
  try {
    localStorage.setItem(GUEST_KEY, JSON.stringify(identity))
  } catch {
    // Private mode etc.: identity just won't persist.
  }
}

export interface RecentPlay {
  ref: string
  title: string
  artist: string
  cover: string
}

const RECENT_PLAYS_KEY = 'needledrop:recent-plays'

/** Songs this browser has requested in rooms (OPENMUSIC-REPLICA §9 D:
 *  local only, most recent first, capped at 20). */
export function loadRecentPlays(): RecentPlay[] {
  try {
    const raw = localStorage.getItem(RECENT_PLAYS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as RecentPlay[]
    return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x.ref === 'string') : []
  } catch {
    return []
  }
}

export function rememberPlays(
  songs: Array<{ ref: string; title: string; artist?: string; cover?: string }>,
): void {
  if (!songs.length) return
  try {
    const fresh: RecentPlay[] = songs.map((s) => ({
      ref: s.ref,
      title: s.title,
      artist: s.artist ?? '',
      cover: s.cover ?? '',
    }))
    const rest = loadRecentPlays().filter((c) => !fresh.some((f) => f.ref === c.ref))
    localStorage.setItem(RECENT_PLAYS_KEY, JSON.stringify([...fresh, ...rest].slice(0, 20)))
  } catch {
    // Storage full/blocked: history is best-effort.
  }
}

export interface RecentRoom {
  code: string
  name: string
  at: number
}

export function listRecentRooms(): RecentRoom[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    if (raw) return JSON.parse(raw) as RecentRoom[]
  } catch {
    // ignore
  }
  return []
}

export function rememberRoom(code: string, name: string): void {
  const rooms = listRecentRooms().filter((r) => r.code !== code)
  rooms.unshift({ code, name, at: Date.now() })
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(rooms.slice(0, 6)))
  } catch {
    // ignore
  }
}

export function forgetRoom(code: string): void {
  try {
    localStorage.setItem(
      RECENT_KEY,
      JSON.stringify(listRecentRooms().filter((r) => r.code !== code)),
    )
  } catch {
    // ignore
  }
}

// ------------------------------------------------------------- REST

/** Short source badge for a queue ref (openmusic-style row chips). */
export function roomSourceBadge(ref: string): string {
  if (ref.startsWith('netease:')) return '网易云'
  if (ref.startsWith('tencent:')) return 'QQ'
  if (ref.startsWith('qishui:')) return '汽水'
  if (ref.startsWith('kugou:')) return '酷狗'
  if (ref.startsWith('library:')) return '曲库'
  return ''
}

export interface PlatformHotSong {
  ref: string
  title: string
  artist: string
  cover: string
  count: number
}

/** Platform-wide hot chart (every room's adds, tallied server-side). */
export async function fetchPlatformHot(): Promise<PlatformHotSong[]> {
  try {
    const res = await fetch('/api/together/hot')
    if (!res.ok) return []
    const data = (await res.json()) as { songs?: PlatformHotSong[] }
    return data.songs ?? []
  } catch {
    return []
  }
}

export interface RoomInfo {
  exists: boolean
  code: string
  name: string
  hasPassword: boolean
  memberCount: number
  currentTitle: string
  isPlaying: boolean
}

export async function createRoom(input: {
  guestId: string
  hostName: string
  name?: string
  password?: string
  persistent?: boolean
}): Promise<{ code: string }> {
  const res = await fetch('/api/together/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const data = (await res.json()) as { code?: string; error?: string }
  if (!res.ok || !data.code) throw new Error(data.error ?? 'create_failed')
  return { code: data.code }
}

export async function fetchRoomInfo(code: string): Promise<RoomInfo | null> {
  const res = await fetch(`/api/together/rooms/${encodeURIComponent(code)}`)
  if (!res.ok) return null
  return (await res.json()) as RoomInfo
}

// ------------------------------------------------------------- WebSocket

export type RoomFrame = { type: string; [key: string]: unknown }
export type SocketStatus = 'connecting' | 'open' | 'closed'

export class RoomSocket {
  private ws: WebSocket | null = null
  private closedByUs = false
  private reconnectDelay = 1000
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private code: string,
    private onFrame: (frame: RoomFrame) => void,
    private onStatus: (status: SocketStatus) => void,
  ) {}

  connect(): void {
    this.closedByUs = false
    this.open()
  }

  private open(): void {
    this.onStatus('connecting')
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = new WebSocket(
      `${proto}//${window.location.host}/api/together/rooms/${this.code}/ws`,
    )
    this.ws = ws
    ws.addEventListener('open', () => {
      if (this.ws !== ws) return
      this.reconnectDelay = 1000
      this.onStatus('open')
    })
    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return
      try {
        this.onFrame(JSON.parse(String(ev.data)) as RoomFrame)
      } catch {
        // Malformed frame: ignore.
      }
    })
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return
      this.onStatus('closed')
      if (!this.closedByUs) {
        this.reconnectTimer = setTimeout(() => this.open(), this.reconnectDelay)
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, 10_000)
      }
    })
    ws.addEventListener('error', () => {
      try {
        ws.close()
      } catch {
        // Already closed.
      }
    })
  }

  /** True when the frame actually went out on an open socket. */
  send(frame: RoomFrame): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(frame))
      return true
    }
    return false
  }

  /**
   * Drop the current socket (dead, half-open or stuck connecting) and
   * reconnect immediately instead of waiting out the backoff timer.
   */
  forceReconnect(): void {
    if (this.closedByUs) return
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.reconnectDelay = 1000
    const old = this.ws
    this.ws = null
    try {
      old?.close()
    } catch {
      // Already closed.
    }
    this.open()
  }

  close(): void {
    this.closedByUs = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    try {
      this.ws?.close()
    } catch {
      // Already closed.
    }
    this.ws = null
  }
}

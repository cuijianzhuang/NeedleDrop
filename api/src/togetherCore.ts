// Listen Together — the room state machine (pure, no Cloudflare deps).
//
// One instance of this class IS one room. The Durable Object shell in
// together.ts owns the WebSockets and persistence; everything about
// what a room DOES lives here so it can be unit-tested with a fake
// clock. All methods take `now` (epoch ms) explicitly.
//
// Sync model (borrowed from qq01-hub/openmusic's roomManager): the
// server never streams progress. It stores an anchor — a position and
// the server time at which that position was true — and every client
// derives the current position from the anchor and its estimate of
// server time. Mutations (play, pause, seek, skip) are just re-anchors.

export interface QueueItem {
  id: string
  /** Playable reference: `netease:…`, `tencent:…`, `qishui:…`,
   *  `kugou:…`, or `library:{albumId}:{trackNo}` for local tracks. */
  ref: string
  title: string
  artist: string
  cover: string
  durationSec: number | null
  requestedBy: { guestId: string; name: string }
  /** guestIds who liked this queue item (room-local, toggle). */
  likes: string[]
}

export interface Member {
  guestId: string
  name: string
  role: 'owner' | 'member'
  joinedAt: number
  /** True for the member who created the room; survives id rebinds. */
  creator?: boolean
}

export interface ChatMessage {
  id: string
  guestId: string
  name: string
  kind: 'text' | 'song-card' | 'system'
  text?: string
  songRef?: string
  songTitle?: string
  at: number
}

export type PlayMode = 'loop' | 'stop' | 'single'

export interface PlaybackState {
  itemId: string | null
  positionSec: number
  anchorServerMs: number
  isPlaying: boolean
  rate: number
  durationSec: number | null
  mode: PlayMode
  seq: number
}

export interface RoomSettings {
  /** Members may play/pause/seek/skip directly, no approval. */
  allowGuestControl: boolean
  /** Only the owner may add songs. */
  ownerOnlyRequest: boolean
  /** Owner-set announcement shown at the top of the room panel. */
  announcement: string
  /** Persistent rooms never auto-destroy when empty. */
  persistent: boolean
}

export interface RoomMeta {
  code: string
  name: string
  ownerId: string
  /** The creator's guestId at creation; absent in pre-binding saves. */
  creatorId?: string
  /** The creator's username: the binding that survives their final
   *  leave, so the room can return to them when they come back. */
  creatorName?: string
  passwordHash: string | null
  settings: RoomSettings
  createdAt: number
}

/** A frame the shell must deliver: to everyone or to one guest. */
export interface OutFrame {
  to: 'all' | string
  msg: Record<string, unknown>
}

export interface CoreResult {
  ok: boolean
  error?: string
  frames: OutFrame[]
  /** Songs addSongs actually accepted (for platform-wide tallies). */
  addedSongs?: Array<{ ref: string; title: string; artist: string; cover: string }>
}

const CHAT_KEEP = 100
const QUEUE_MAX = 200
const PER_USER_UNPLAYED_MAX = 10
const REQUEST_TTL_MS = 30_000
const CHAT_MIN_INTERVAL_MS = 1000

function ok(frames: OutFrame[] = []): CoreResult {
  return { ok: true, frames }
}
/** Identity binding key: a room binds identity to the username,
 * compared trimmed and case-insensitively. */
export function togetherNameKey(name: string): string {
  return name.trim().toLowerCase()
}

function err(error: string): CoreResult {
  return { ok: false, error, frames: [] }
}

export interface HotSong {
  ref: string
  title: string
  artist: string
  count: number
}

export class RoomCore {
  meta: RoomMeta
  members = new Map<string, Member>()
  queue: QueueItem[] = []
  playback: PlaybackState
  chatLog: ChatMessage[] = []
  /** Per-ref request counts for the room's hot-songs list. */
  hotCounts = new Map<string, HotSong>()
  pendingRequest: {
    kind: 'skip' | 'jump'
    by: string
    name: string
    positionSec?: number
    at: number
  } | null = null

  private itemCounter = 0
  private chatCounter = 0
  private lastChatAt = new Map<string, number>()
  private errorReports = new Map<string, Set<string>>()

  constructor(meta: RoomMeta) {
    this.meta = meta
    this.playback = {
      itemId: null,
      positionSec: 0,
      anchorServerMs: meta.createdAt,
      isPlaying: false,
      rate: 1,
      durationSec: null,
      mode: 'loop',
      seq: 0,
    }
  }

  // ---- derived playback -------------------------------------------------

  /** The position every client should be at, right now. */
  positionAt(now: number): number {
    const p = this.playback
    if (!p.itemId) return 0
    if (!p.isPlaying) return p.positionSec
    return Math.max(0, p.positionSec + ((now - p.anchorServerMs) / 1000) * p.rate)
  }

  currentItem(): QueueItem | null {
    return this.queue.find((q) => q.id === this.playback.itemId) ?? null
  }

  private currentIndex(): number {
    return this.queue.findIndex((q) => q.id === this.playback.itemId)
  }

  /** Re-anchor at the given position and bump the sequence number. */
  private anchor(now: number, positionSec: number, isPlaying: boolean): void {
    this.playback.positionSec = Math.max(0, positionSec)
    this.playback.anchorServerMs = now
    this.playback.isPlaying = isPlaying
    this.playback.seq += 1
  }

  /** Most-requested songs in this room, for the request view. */
  hotSongs(limit = 5): HotSong[] {
    return [...this.hotCounts.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, limit)
  }

  private stateFrame(now: number): OutFrame {
    return {
      to: 'all',
      msg: {
        type: 'state',
        playback: { ...this.playback },
        queue: this.queue,
        hotSongs: this.hotSongs(),
        serverNow: now,
      },
    }
  }

  private membersFrame(online: Set<string>): OutFrame {
    return {
      to: 'all',
      msg: {
        type: 'members',
        members: [...this.members.values()].map((m) => ({
          ...m,
          online: online.has(m.guestId),
        })),
      },
    }
  }

  private systemChat(text: string, now: number): OutFrame {
    const message: ChatMessage = {
      id: `c${++this.chatCounter}`,
      guestId: '',
      name: '',
      kind: 'system',
      text,
      at: now,
    }
    this.pushChat(message)
    return { to: 'all', msg: { type: 'chat', message } }
  }

  private pushChat(message: ChatMessage): void {
    this.chatLog.push(message)
    if (this.chatLog.length > CHAT_KEEP) {
      this.chatLog.splice(0, this.chatLog.length - CHAT_KEEP)
    }
  }

  // ---- membership ---------------------------------------------------------

  isOwner(guestId: string): boolean {
    return this.meta.ownerId === guestId
  }

  canControl(guestId: string): boolean {
    return this.isOwner(guestId) || this.meta.settings.allowGuestControl
  }

  join(
    guestId: string,
    name: string,
    now: number,
    online: Set<string>,
  ): CoreResult & { welcome?: Record<string, unknown>; reboundFrom?: string } {
    const cleanName = (name || '访客').trim().slice(0, 24) || '访客'
    const existing = this.members.get(guestId)
    let reboundFrom: string | undefined
    let joinedNote = `${cleanName} 加入了房间`
    if (existing) {
      // A reconnect may carry a new display name — unless that name is
      // bound to a different member, in which case keep the old one.
      const key = togetherNameKey(cleanName)
      const taken = [...this.members.values()].some(
        (m) => m.guestId !== guestId && togetherNameKey(m.name) === key,
      )
      if (!taken) existing.name = cleanName
    } else {
      // Identity binding: the username IS the identity in a room. If
      // it belongs to a member who is currently offline, this join
      // rebinds that member record (role, queue credit, chat identity)
      // to the new guestId instead of creating a duplicate person.
      // If the holder is online, the name is taken.
      const key = togetherNameKey(cleanName)
      const sameName = [...this.members.values()].filter(
        (m) => togetherNameKey(m.name) === key,
      )
      if (sameName.some((m) => online.has(m.guestId))) {
        return err('name_taken')
      }
      const bind = sameName[0]
      if (bind) {
        reboundFrom = bind.guestId
        const oldId = bind.guestId
        bind.guestId = guestId
        bind.name = cleanName
        // Keep the roster position: rebuild the map swapping the key.
        const rebuilt = new Map<string, Member>()
        for (const [k, v] of this.members) rebuilt.set(k === oldId ? guestId : k, v)
        this.members = rebuilt
        if (bind.role === 'owner') {
          this.meta.ownerId = guestId
        } else if (bind.creator) {
          // The creator came back: the room returns to them and the
          // interim (auto-transferred) owner steps back to member.
          const interim = this.members.get(this.meta.ownerId)
          if (interim && interim.guestId !== guestId) interim.role = 'member'
          bind.role = 'owner'
          this.meta.ownerId = guestId
        }
        for (const item of this.queue) {
          if (item.requestedBy.guestId === oldId) item.requestedBy.guestId = guestId
        }
        for (const msg of this.chatLog) {
          if (msg.guestId === oldId) msg.guestId = guestId
        }
        if (this.pendingRequest?.by === oldId) this.pendingRequest.by = guestId
        joinedNote = `${cleanName} 回来了`
      } else {
        // The creator's binding lives in the meta, not the member
        // record: even after a final leave removed their record,
        // returning under the creator's username restores ownership.
        const isCreator =
          (!!this.meta.creatorId && guestId === this.meta.creatorId) ||
          (!!this.meta.creatorName &&
            togetherNameKey(cleanName) === togetherNameKey(this.meta.creatorName))
        let role: 'owner' | 'member' =
          guestId === this.meta.ownerId ? 'owner' : 'member'
        if (isCreator && role !== 'owner') {
          const interim = this.members.get(this.meta.ownerId)
          if (interim) interim.role = 'member'
          this.meta.ownerId = guestId
          role = 'owner'
          joinedNote = `${cleanName} 回来了`
        }
        this.members.set(guestId, {
          guestId,
          name: cleanName,
          role,
          joinedAt: now,
          creator: isCreator,
        })
      }
    }
    const frames: OutFrame[] = [this.membersFrame(online)]
    if (!existing) frames.push(this.systemChat(joinedNote, now))
    return {
      ok: true,
      frames,
      reboundFrom,
      welcome: {
        type: 'welcome',
        self: { guestId, role: guestId === this.meta.ownerId ? 'owner' : 'member' },
        meta: {
          code: this.meta.code,
          name: this.meta.name,
          hasPassword: !!this.meta.passwordHash,
          settings: this.meta.settings,
        },
        members: [...this.members.values()].map((m) => ({
          ...m,
          online: online.has(m.guestId),
        })),
        playback: { ...this.playback },
        queue: this.queue,
        hotSongs: this.hotSongs(),
        chat: this.chatLog,
        serverNow: now,
      },
    }
  }

  /** Final leave (the shell calls this after its reconnect grace). */
  leave(guestId: string, now: number, online: Set<string>): CoreResult {
    const member = this.members.get(guestId)
    if (!member) return ok()
    this.members.delete(guestId)
    const frames: OutFrame[] = [this.systemChat(`${member.name} 离开了房间`, now)]
    if (this.isOwner(guestId) && this.members.size > 0) {
      // Ownership passes to the longest-standing remaining member.
      const next = [...this.members.values()].sort((a, b) => a.joinedAt - b.joinedAt)[0]
      this.meta.ownerId = next.guestId
      next.role = 'owner'
      frames.push(this.systemChat(`${next.name} 成为了房主`, now))
    }
    frames.push(this.membersFrame(online))
    return ok(frames)
  }

  /** Hand ownership to another member (the old owner stays as a member). */
  transferOwnership(
    guestId: string,
    targetId: string,
    now: number,
    online: Set<string>,
  ): CoreResult {
    if (!this.isOwner(guestId)) return err('forbidden')
    const me = this.members.get(guestId)
    const target = this.members.get(targetId)
    if (!me || !target || targetId === guestId) return err('not_in_room')
    me.role = 'member'
    target.role = 'owner'
    this.meta.ownerId = targetId
    return ok([
      this.systemChat(`${me.name} 把房主转让给了 ${target.name}`, now),
      this.membersFrame(online),
    ])
  }

  /**
   * Remove a member immediately (no reconnect grace — the shell
   * closes their sockets). Their queued songs stay; they may rejoin
   * with the code later (v1 has no ban list).
   */
  kickMember(
    guestId: string,
    targetId: string,
    now: number,
    online: Set<string>,
  ): CoreResult {
    if (!this.isOwner(guestId)) return err('forbidden')
    const target = this.members.get(targetId)
    if (!target || targetId === guestId) return err('not_in_room')
    this.members.delete(targetId)
    if (this.pendingRequest?.guestId === targetId) this.pendingRequest = null
    return ok([
      { to: targetId, msg: { type: 'kicked' } },
      this.systemChat(`${target.name} 被房主请出了房间`, now),
      this.membersFrame(online),
    ])
  }

  rename(guestId: string, name: string, online: Set<string>): CoreResult {
    const member = this.members.get(guestId)
    if (!member) return err('not_in_room')
    const cleanName = (name || member.name).trim().slice(0, 24) || member.name
    const key = togetherNameKey(cleanName)
    const taken = [...this.members.values()].some(
      (m) => m.guestId !== guestId && togetherNameKey(m.name) === key,
    )
    if (taken) return err('name_taken')
    member.name = cleanName
    return ok([this.membersFrame(online)])
  }

  // ---- queue --------------------------------------------------------------

  addSongs(
    guestId: string,
    songs: Array<{
      ref: string
      title: string
      artist?: string
      cover?: string
      durationSec?: number | null
    }>,
    now: number,
  ): CoreResult {
    const member = this.members.get(guestId)
    if (!member) return err('not_in_room')
    if (this.meta.settings.ownerOnlyRequest && !this.isOwner(guestId)) {
      return err('owner_only_request')
    }
    const curIdx = this.currentIndex()
    const unplayedRefs = new Set(
      this.queue.slice(curIdx === -1 ? 0 : curIdx).map((q) => q.ref),
    )
    const myUnplayed = this.queue
      .slice(curIdx === -1 ? 0 : curIdx)
      .filter((q) => q.requestedBy.guestId === guestId).length

    const frames: OutFrame[] = []
    const addedSongs: Array<{ ref: string; title: string; artist: string; cover: string }> = []
    let added = 0
    for (const song of songs) {
      if (!song.ref || !song.title) continue
      if (this.queue.length >= QUEUE_MAX) break
      if (unplayedRefs.has(song.ref)) continue
      if (myUnplayed + added >= PER_USER_UNPLAYED_MAX && !this.isOwner(guestId)) break
      const item: QueueItem = {
        id: `q${++this.itemCounter}`,
        ref: song.ref,
        title: String(song.title).slice(0, 120),
        artist: String(song.artist ?? '').slice(0, 80),
        cover: String(song.cover ?? '').slice(0, 500),
        durationSec:
          typeof song.durationSec === 'number' && song.durationSec > 0
            ? song.durationSec
            : null,
        requestedBy: { guestId, name: member.name },
        likes: [],
      }
      this.queue.push(item)
      unplayedRefs.add(song.ref)
      added += 1
      addedSongs.push({ ref: item.ref, title: item.title, artist: item.artist, cover: item.cover })
      const hot = this.hotCounts.get(song.ref)
      if (hot) hot.count += 1
      else {
        this.hotCounts.set(song.ref, {
          ref: song.ref,
          title: item.title,
          artist: item.artist,
          count: 1,
        })
      }
      const card: ChatMessage = {
        id: `c${++this.chatCounter}`,
        guestId,
        name: member.name,
        kind: 'song-card',
        songRef: song.ref,
        songTitle: item.title,
        text: `${member.name} 点了《${item.title}》`,
        at: now,
      }
      this.pushChat(card)
      frames.push({ to: 'all', msg: { type: 'chat', message: card } })
    }
    if (added === 0) return err('nothing_added')

    // Idle room: start playing the first unplayed item immediately.
    if (!this.playback.itemId) {
      const first = this.queue[0]
      if (first) this.startItem(first, now, true)
    }
    frames.push(this.stateFrame(now))
    return { ok: true, frames, addedSongs }
  }

  /** Toggle the caller's like on a queue item. */
  toggleLike(guestId: string, itemId: string, now: number): CoreResult {
    if (!this.members.has(guestId)) return err('not_in_room')
    const item = this.queue.find((q) => q.id === itemId)
    if (!item) return err('no_such_item')
    const at = item.likes.indexOf(guestId)
    if (at === -1) item.likes.push(guestId)
    else item.likes.splice(at, 1)
    return ok([this.stateFrame(now)])
  }

  private startItem(item: QueueItem, now: number, playing: boolean): void {
    this.playback.itemId = item.id
    this.playback.durationSec = item.durationSec
    this.errorReports.delete(item.id)
    this.anchor(now, 0, playing)
  }

  removeSong(guestId: string, itemId: string, now: number): CoreResult {
    const idx = this.queue.findIndex((q) => q.id === itemId)
    if (idx === -1) return err('not_found')
    const item = this.queue[idx]
    if (!this.isOwner(guestId) && item.requestedBy.guestId !== guestId) {
      return err('forbidden')
    }
    const wasCurrent = this.playback.itemId === itemId
    this.queue.splice(idx, 1)
    const frames: OutFrame[] = []
    if (wasCurrent) {
      const next = this.queue[idx] ?? null
      if (next) {
        this.startItem(next, now, this.playback.isPlaying)
      } else {
        this.playback.itemId = null
        this.playback.durationSec = null
        this.anchor(now, 0, false)
      }
    }
    frames.push(this.stateFrame(now))
    return ok(frames)
  }

  moveSong(guestId: string, itemId: string, toIndex: number, now: number): CoreResult {
    if (!this.isOwner(guestId)) return err('forbidden')
    const idx = this.queue.findIndex((q) => q.id === itemId)
    if (idx === -1) return err('not_found')
    const [item] = this.queue.splice(idx, 1)
    const clamped = Math.max(0, Math.min(this.queue.length, toIndex))
    this.queue.splice(clamped, 0, item)
    return ok([this.stateFrame(now)])
  }

  clearQueue(guestId: string, now: number): CoreResult {
    if (!this.isOwner(guestId)) return err('forbidden')
    const curIdx = this.currentIndex()
    this.queue = curIdx === -1 ? [] : this.queue.slice(0, curIdx + 1)
    return ok([this.stateFrame(now)])
  }

  shuffleQueue(guestId: string, now: number): CoreResult {
    if (!this.isOwner(guestId)) return err('forbidden')
    const curIdx = this.currentIndex()
    const head = curIdx === -1 ? [] : this.queue.slice(0, curIdx + 1)
    const tail = curIdx === -1 ? [...this.queue] : this.queue.slice(curIdx + 1)
    for (let i = tail.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[tail[i], tail[j]] = [tail[j], tail[i]]
    }
    this.queue = [...head, ...tail]
    return ok([this.stateFrame(now)])
  }

  // ---- playback control -----------------------------------------------------

  togglePlay(guestId: string, now: number, playing?: boolean): CoreResult {
    if (!this.canControl(guestId)) return err('forbidden')
    if (!this.playback.itemId) return err('nothing_playing')
    const target = playing ?? !this.playback.isPlaying
    this.anchor(now, this.positionAt(now), target)
    return ok([this.stateFrame(now)])
  }

  seek(guestId: string, positionSec: number, now: number): CoreResult {
    if (!this.canControl(guestId)) return err('forbidden')
    if (!this.playback.itemId) return err('nothing_playing')
    const dur = this.playback.durationSec
    const clamped = dur ? Math.min(positionSec, Math.max(0, dur - 0.3)) : Math.max(0, positionSec)
    this.anchor(now, clamped, this.playback.isPlaying)
    return ok([this.stateFrame(now)])
  }

  skip(guestId: string, now: number): CoreResult {
    if (!this.canControl(guestId)) return err('forbidden')
    return this.advance(now, true)
  }

  /** Jump straight to a queue item (queue-row click by a controller). */
  playItem(guestId: string, itemId: string, now: number): CoreResult {
    if (!this.canControl(guestId)) return err('forbidden')
    const item = this.queue.find((q) => q.id === itemId)
    if (!item) return err('not_found')
    this.startItem(item, now, true)
    return ok([this.stateFrame(now)])
  }

  /** Advance to the next unplayed item per the play mode. */
  private advance(now: number, manual: boolean): CoreResult {
    const curIdx = this.currentIndex()
    if (curIdx === -1) return err('nothing_playing')
    if (this.playback.mode === 'single' && !manual) {
      const cur = this.queue[curIdx]
      this.startItem(cur, now, true)
      return ok([this.stateFrame(now)])
    }
    let next = this.queue[curIdx + 1] ?? null
    if (!next && this.playback.mode === 'loop') next = this.queue[0] ?? null
    if (!next || next.id === this.playback.itemId) {
      this.playback.itemId = next ? next.id : null
      if (!next) {
        this.playback.durationSec = null
        this.anchor(now, 0, false)
      } else {
        this.startItem(next, now, true)
      }
      return ok([this.stateFrame(now)])
    }
    this.startItem(next, now, true)
    return ok([this.stateFrame(now)])
  }

  finish(guestId: string, itemId: string, now: number): CoreResult {
    if (this.playback.itemId !== itemId || !this.playback.isPlaying) return ok()
    // Guard against instant "ended" from a track that failed to load:
    // a genuine finish happens near the end (or at least a few seconds in).
    const pos = this.positionAt(now)
    const dur = this.playback.durationSec
    if (dur && pos < dur - 3) return ok()
    if (!dur && pos < 3) return ok()
    return this.advance(now, false)
  }

  reportDuration(guestId: string, itemId: string, durationSec: number, now: number): CoreResult {
    if (this.playback.itemId !== itemId) return ok()
    if (!(durationSec > 0)) return ok()
    if (this.playback.durationSec === durationSec) return ok()
    this.playback.durationSec = durationSec
    const item = this.currentItem()
    if (item && !item.durationSec) item.durationSec = durationSec
    return ok([this.stateFrame(now)])
  }

  /** A member's client failed to load the current track. Enough distinct
   *  failures and the room moves on instead of stalling. */
  reportError(guestId: string, itemId: string, now: number, onlineCount: number): CoreResult {
    if (this.playback.itemId !== itemId) return ok()
    let set = this.errorReports.get(itemId)
    if (!set) {
      set = new Set()
      this.errorReports.set(itemId, set)
    }
    set.add(guestId)
    const needed = Math.max(1, Math.min(2, onlineCount))
    if (set.size >= needed) return this.advance(now, true)
    return ok()
  }

  // ---- requests (member asks, owner approves) -------------------------------

  requestAction(
    guestId: string,
    kind: 'skip' | 'jump',
    now: number,
    positionSec?: number,
  ): CoreResult {
    const member = this.members.get(guestId)
    if (!member) return err('not_in_room')
    if (this.canControl(guestId)) {
      // No need to ask: apply directly.
      return kind === 'skip'
        ? this.skip(guestId, now)
        : this.seek(guestId, positionSec ?? 0, now)
    }
    this.pendingRequest = { kind, by: guestId, name: member.name, positionSec, at: now }
    return ok([{ to: 'all', msg: { type: 'request', request: this.pendingRequest } }])
  }

  resolveRequest(guestId: string, accept: boolean, now: number): CoreResult {
    if (!this.isOwner(guestId)) return err('forbidden')
    const req = this.pendingRequest
    this.pendingRequest = null
    const frames: OutFrame[] = [{ to: 'all', msg: { type: 'request', request: null } }]
    if (!req || now - req.at > REQUEST_TTL_MS) return ok(frames)
    if (accept) {
      const applied =
        req.kind === 'skip' ? this.advance(now, true) : this.seekAsSystem(req.positionSec ?? 0, now)
      frames.push(...applied.frames)
    }
    return ok(frames)
  }

  private seekAsSystem(positionSec: number, now: number): CoreResult {
    if (!this.playback.itemId) return err('nothing_playing')
    const dur = this.playback.durationSec
    const clamped = dur ? Math.min(positionSec, Math.max(0, dur - 0.3)) : Math.max(0, positionSec)
    this.anchor(now, clamped, this.playback.isPlaying)
    return ok([this.stateFrame(now)])
  }

  livePendingRequest(now: number) {
    if (this.pendingRequest && now - this.pendingRequest.at > REQUEST_TTL_MS) {
      this.pendingRequest = null
    }
    return this.pendingRequest
  }

  // ---- room settings ---------------------------------------------------------

  updateSettings(
    guestId: string,
    patch: Partial<RoomSettings> & { name?: string; mode?: PlayMode },
    now: number,
  ): CoreResult {
    if (!this.isOwner(guestId)) return err('forbidden')
    if (patch.allowGuestControl !== undefined) {
      this.meta.settings.allowGuestControl = !!patch.allowGuestControl
    }
    if (patch.ownerOnlyRequest !== undefined) {
      this.meta.settings.ownerOnlyRequest = !!patch.ownerOnlyRequest
    }
    if (patch.announcement !== undefined) {
      this.meta.settings.announcement = String(patch.announcement).trim().slice(0, 120)
    }
    if (patch.persistent !== undefined) {
      this.meta.settings.persistent = !!patch.persistent
    }
    if (patch.name) this.meta.name = String(patch.name).trim().slice(0, 40) || this.meta.name
    const frames: OutFrame[] = []
    if (patch.mode && patch.mode !== this.playback.mode) {
      this.playback.mode = patch.mode
      frames.push(this.stateFrame(now))
    }
    frames.push({
      to: 'all',
      msg: {
        type: 'room',
        meta: {
          code: this.meta.code,
          name: this.meta.name,
          hasPassword: !!this.meta.passwordHash,
          settings: this.meta.settings,
        },
      },
    })
    return ok(frames)
  }

  setPasswordHash(guestId: string, hash: string | null): CoreResult {
    if (!this.isOwner(guestId)) return err('forbidden')
    this.meta.passwordHash = hash
    return ok()
  }

  // ---- chat -------------------------------------------------------------------

  chat(guestId: string, text: string, now: number): CoreResult {
    const member = this.members.get(guestId)
    if (!member) return err('not_in_room')
    const last = this.lastChatAt.get(guestId) ?? 0
    if (now - last < CHAT_MIN_INTERVAL_MS) return err('rate_limited')
    const clean = (text || '').trim().slice(0, 500)
    if (!clean) return err('empty')
    this.lastChatAt.set(guestId, now)
    const message: ChatMessage = {
      id: `c${++this.chatCounter}`,
      guestId,
      name: member.name,
      kind: 'text',
      text: clean,
      at: now,
    }
    this.pushChat(message)
    return ok([{ to: 'all', msg: { type: 'chat', message } }])
  }

  clearChat(guestId: string, now: number): CoreResult {
    if (!this.isOwner(guestId)) return err('forbidden')
    this.chatLog = []
    return ok([
      { to: 'all', msg: { type: 'chat_cleared' } },
      this.systemChat('房主清空了聊天记录', now),
    ])
  }

  // ---- persistence --------------------------------------------------------------

  toJSON(): string {
    return JSON.stringify({
      meta: this.meta,
      members: [...this.members.values()],
      queue: this.queue,
      playback: this.playback,
      chatLog: this.chatLog,
      hotCounts: [...this.hotCounts.values()],
      itemCounter: this.itemCounter,
      chatCounter: this.chatCounter,
    })
  }

  static fromJSON(raw: string): RoomCore {
    const data = JSON.parse(raw) as {
      meta: RoomMeta
      members: Member[]
      queue: QueueItem[]
      playback: PlaybackState
      chatLog: ChatMessage[]
      hotCounts?: HotSong[]
      itemCounter: number
      chatCounter: number
    }
    // Rooms persisted before a settings field existed lack it.
    data.meta.settings = {
      allowGuestControl: false,
      ownerOnlyRequest: false,
      announcement: '',
      persistent: false,
      ...data.meta.settings,
    }
    const core = new RoomCore(data.meta)
    core.members = new Map(data.members.map((m) => [m.guestId, m]))
    for (const q of data.queue) q.likes ??= []
    core.queue = data.queue
    core.playback = data.playback
    core.chatLog = data.chatLog
    core.hotCounts = new Map((data.hotCounts ?? []).map((h) => [h.ref, h]))
    core.itemCounter = data.itemCounter
    core.chatCounter = data.chatCounter
    return core
  }
}

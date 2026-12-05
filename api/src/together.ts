// Listen Together — Durable Object shell around RoomCore.
//
// One TogetherRoom instance hosts one room: it owns the WebSocket
// connections (hibernation API, so idle rooms cost nothing), persists
// the core's JSON snapshot to DO storage after each mutation, keeps a
// coarse room registry in D1 for the admin list, and runs the two
// timers the design needs — a 30s reconnect grace before a departure
// becomes final, and room self-destruction 10 minutes after the last
// socket goes away. All room semantics live in togetherCore.ts.

import { RoomCore, togetherNameKey, type OutFrame } from './togetherCore'
import type { Env } from './handler'

const LEAVE_GRACE_MS = 30_000
const EMPTY_DESTROY_MS = 10 * 60_000
const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export function generateRoomCode(): string {
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  return [...bytes].map((b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join('')
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

interface SocketAttachment {
  guestId?: string
}

interface ShellState {
  leaves: Record<string, number> // guestId -> final-leave time (ms)
  lastSocketGoneAt: number | null
}

export class TogetherRoom {
  private core: RoomCore | null = null
  private shell: ShellState = { leaves: {}, lastSocketGoneAt: null }
  private kickedGuests = new Set<string>()

  constructor(
    private state: DurableObjectState,
    private env: Env,
  ) {
    this.state.blockConcurrencyWhile(async () => {
      const raw = await this.state.storage.get<string>('core')
      if (raw) {
        try {
          this.core = RoomCore.fromJSON(raw)
        } catch {
          this.core = null
        }
      }
      const shell = await this.state.storage.get<ShellState>('shell')
      if (shell) this.shell = shell
    })
  }

  // ---- persistence ---------------------------------------------------------

  private async persist(): Promise<void> {
    if (this.core) await this.state.storage.put('core', this.core.toJSON())
    await this.state.storage.put('shell', this.shell)
  }

  private async syncRegistry(): Promise<void> {
    if (!this.core) return
    try {
      const current = this.core.currentItem()
      await this.env.DB.prepare(
        `UPDATE together_rooms
            SET member_count = ?, current_title = ?, last_active_at = ?
          WHERE code = ? AND closed_at IS NULL`,
      )
        .bind(this.onlineIds().size, current?.title ?? '', Date.now(), this.core.meta.code)
        .run()
    } catch {
      // The registry is a coarse index for the admin list; a failed
      // write must never break the room itself.
    }
  }

  /** Platform-wide hot chart: every accepted song bumps a global
   *  counter in D1. Best-effort like the registry — a failed write
   *  must never break the room. */
  private async tallyGlobal(
    songs: Array<{ ref: string; title: string; artist: string; cover: string }>,
  ): Promise<void> {
    try {
      await this.env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS together_hot_global (
           ref TEXT PRIMARY KEY,
           title TEXT NOT NULL DEFAULT '',
           artist TEXT NOT NULL DEFAULT '',
           cover TEXT NOT NULL DEFAULT '',
           count INTEGER NOT NULL DEFAULT 0,
           last_at INTEGER NOT NULL DEFAULT 0
         )`,
      ).run()
      const now = Date.now()
      await this.env.DB.batch(
        songs.map((s) =>
          this.env.DB.prepare(
            `INSERT INTO together_hot_global (ref, title, artist, cover, count, last_at)
             VALUES (?, ?, ?, ?, 1, ?)
             ON CONFLICT(ref) DO UPDATE SET
               count = count + 1,
               title = excluded.title,
               artist = excluded.artist,
               cover = excluded.cover,
               last_at = excluded.last_at`,
          ).bind(s.ref, s.title, s.artist, s.cover, now),
        ),
      )
    } catch {
      // Best-effort (see syncRegistry).
    }
  }

  private async markRegistryClosed(): Promise<void> {
    if (!this.core) return
    try {
      await this.env.DB.prepare(
        `UPDATE together_rooms SET closed_at = ?, member_count = 0
          WHERE code = ?`,
      )
        .bind(Date.now(), this.core.meta.code)
        .run()
    } catch {
      // See syncRegistry.
    }
  }

  // ---- connection bookkeeping ------------------------------------------------

  private onlineIds(): Set<string> {
    const ids = new Set<string>()
    for (const ws of this.state.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null
      if (att?.guestId) ids.add(att.guestId)
    }
    return ids
  }

  private send(ws: WebSocket, msg: Record<string, unknown>): void {
    try {
      ws.send(JSON.stringify(msg))
    } catch {
      // Socket already gone; close handling will clean up.
    }
  }

  private deliver(frames: OutFrame[]): void {
    if (!frames.length) return
    const sockets = this.state.getWebSockets()
    for (const frame of frames) {
      if (frame.to === 'all') {
        for (const ws of sockets) this.send(ws, frame.msg)
      } else {
        for (const ws of sockets) {
          const att = ws.deserializeAttachment() as SocketAttachment | null
          if (att?.guestId === frame.to) this.send(ws, frame.msg)
        }
      }
    }
  }

  private async scheduleAlarm(): Promise<void> {
    const now = Date.now()
    const leaveTimes = Object.values(this.shell.leaves)
    if (leaveTimes.length) {
      await this.state.setAlarm(Math.min(...leaveTimes))
      return
    }
    if (this.state.getWebSockets().length === 0 && this.shell.lastSocketGoneAt) {
      // Persistent rooms stay: no destroy alarm at all.
      if (this.core?.meta.settings.persistent) {
        await this.state.storage.deleteAlarm()
        return
      }
      await this.state.setAlarm(this.shell.lastSocketGoneAt + EMPTY_DESTROY_MS)
      return
    }
    if (now) await this.state.storage.deleteAlarm()
  }

  // ---- HTTP surface (called by the Worker handler) ----------------------------

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname

    if (path === '/init' && request.method === 'POST') {
      if (this.core) return Response.json({ exists: true })
      const body = (await request.json()) as {
        code: string
        name: string
        ownerId: string
        ownerName: string
        passwordHash: string | null
      }
      this.core = new RoomCore({
        code: body.code,
        name: body.name,
        ownerId: body.ownerId,
        creatorId: body.ownerId,
        creatorName: body.ownerName,
        passwordHash: body.passwordHash,
        settings: {
          allowGuestControl: false,
          ownerOnlyRequest: false,
          announcement: '',
          persistent: !!(body as { persistent?: boolean }).persistent,
        },
        createdAt: Date.now(),
      })
      this.core.members.set(body.ownerId, {
        guestId: body.ownerId,
        name: body.ownerName,
        role: 'owner',
        joinedAt: Date.now(),
        creator: true,
      })
      await this.persist()
      try {
        await this.env.DB.prepare(
          `INSERT OR REPLACE INTO together_rooms
             (code, name, owner_name, member_count, current_title, created_at, last_active_at, closed_at)
           VALUES (?, ?, ?, 0, '', datetime('now'), datetime('now'), NULL)`,
        )
          .bind(body.code, body.name, body.ownerName)
          .run()
      } catch {
        // Registry is best-effort (see syncRegistry).
      }
      return Response.json({ ok: true })
    }

    if (path === '/info' && request.method === 'GET') {
      if (!this.core) return Response.json({ exists: false })
      const current = this.core.currentItem()
      return Response.json({
        exists: true,
        code: this.core.meta.code,
        name: this.core.meta.name,
        hasPassword: !!this.core.meta.passwordHash,
        memberCount: this.onlineIds().size,
        rosterCount: this.core.members.size,
        currentTitle: current?.title ?? '',
        isPlaying: this.core.playback.isPlaying,
      })
    }

    if (path === '/close' && request.method === 'POST') {
      if (!this.core) return Response.json({ ok: true })
      await this.closeRoomInternal('房间已被关闭')
      return Response.json({ ok: true })
    }

    if (path === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('expected websocket', { status: 426 })
      }
      // No 404 here even when the room does not exist: a rejected
      // upgrade is indistinguishable from a network failure to the
      // client, which would retry forever. Accept the socket and
      // let handleJoin answer with a definitive room_gone error.
      const pair = new WebSocketPair()
      const client = pair[0]
      const server = pair[1]
      this.state.acceptWebSocket(server)
      server.serializeAttachment({} satisfies SocketAttachment)
      return new Response(null, {
        status: 101,
        webSocket: client,
      } as unknown as ResponseInit)
    }

    return new Response('not found', { status: 404 })
  }

  // ---- WebSocket surface -------------------------------------------------------

  /** Shared teardown for admin close and owner dissolve: clients get
   *  a definitive room_closed frame (so they stop reconnecting and
   *  leave the room view), sockets close, storage is wiped. */
  private async closeRoomInternal(text: string): Promise<void> {
    this.deliver([{ to: 'all', msg: { type: 'room_closed', text } }])
    for (const ws of this.state.getWebSockets()) {
      try {
        ws.close(1000, 'room closed')
      } catch {
        // Already gone.
      }
    }
    await this.markRegistryClosed()
    this.core = null
    this.shell = { leaves: {}, lastSocketGoneAt: null }
    await this.state.storage.deleteAll()
    await this.state.storage.deleteAlarm()
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    let msg: { type?: string; [k: string]: unknown }
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw))
    } catch {
      return
    }
    if (!this.core) {
      // Only a join gets an answer (room_gone, from handleJoin);
      // anything else to a nonexistent room is dropped.
      if (msg.type === 'join') await this.handleJoin(ws, msg, Date.now())
      return
    }
    const now = Date.now()
    const att = (ws.deserializeAttachment() as SocketAttachment | null) ?? {}
    const guestId = att.guestId

    if (msg.type === 'ping') {
      this.send(ws, { type: 'pong', t0: msg.t0, serverNow: now })
      return
    }

    if (msg.type === 'join') {
      await this.handleJoin(ws, msg, now)
      return
    }

    if (!guestId) {
      this.send(ws, { type: 'error', code: 'not_joined' })
      return
    }

    const core = this.core
    let result: { ok: boolean; error?: string; frames: OutFrame[] } | null = null
    switch (msg.type) {
      case 'add_songs':
        result = core.addSongs(
          guestId,
          (msg.songs as Array<{
            ref: string
            title: string
            artist?: string
            cover?: string
            durationSec?: number | null
          }>) ?? [],
          now,
        )
        break
      case 'like_song':
        result = core.toggleLike(guestId, String(msg.itemId ?? ''), now)
        break
      case 'remove_song':
        result = core.removeSong(guestId, String(msg.itemId ?? ''), now)
        break
      case 'move_song':
        result = core.moveSong(guestId, String(msg.itemId ?? ''), Number(msg.toIndex ?? 0), now)
        break
      case 'clear_queue':
        result = core.clearQueue(guestId, now)
        break
      case 'shuffle_queue':
        result = core.shuffleQueue(guestId, now)
        break
      case 'toggle_play':
        result = core.togglePlay(
          guestId,
          now,
          typeof msg.playing === 'boolean' ? msg.playing : undefined,
        )
        break
      case 'seek':
        result = core.seek(guestId, Number(msg.positionSec ?? 0), now)
        break
      case 'skip':
        result = core.skip(guestId, now)
        break
      case 'play_item':
        result = core.playItem(guestId, String(msg.itemId ?? ''), now)
        break
      case 'request':
        result = core.requestAction(
          guestId,
          msg.kind === 'jump' ? 'jump' : 'skip',
          now,
          typeof msg.positionSec === 'number' ? msg.positionSec : undefined,
        )
        break
      case 'resolve_request':
        result = core.resolveRequest(guestId, !!msg.accept, now)
        break
      case 'finish':
        result = core.finish(guestId, String(msg.itemId ?? ''), now)
        break
      case 'duration':
        result = core.reportDuration(guestId, String(msg.itemId ?? ''), Number(msg.durationSec ?? 0), now)
        break
      case 'play_error':
        result = core.reportError(guestId, String(msg.itemId ?? ''), now, this.onlineIds().size)
        break
      case 'send_chat':
        result = core.chat(guestId, String(msg.text ?? ''), now)
        break
      case 'clear_chat':
        result = core.clearChat(guestId, now)
        break
      case 'rename':
        result = core.rename(guestId, String(msg.name ?? ''), this.onlineIds())
        break
      case 'transfer_ownership': {
        const result = core.transferOwnership(guestId, String(msg.targetId ?? ''), now, this.onlineIds())
        if (!result.ok) this.send(ws, { type: 'error', code: result.error })
        else {
          this.deliver(result.frames)
          if (result.addedSongs?.length) void this.tallyGlobal(result.addedSongs)
        }
        break
      }
      case 'dissolve_room': {
        if (!core.isOwner(guestId)) {
          this.send(ws, { type: 'error', code: 'forbidden' })
          return
        }
        await this.closeRoomInternal('房主已解散房间')
        return
      }
      case 'kick_member': {
        const targetId = String(msg.targetId ?? '')
        const result = core.kickMember(guestId, targetId, now, this.onlineIds())
        if (!result.ok) {
          this.send(ws, { type: 'error', code: result.error })
        } else {
          this.deliver(result.frames)
          // Close the kicked guest's sockets for good: mark them so
          // the close handler skips the reconnect grace.
          this.kickedGuests.add(targetId)
          for (const sock of this.state.getWebSockets()) {
            const att = sock.deserializeAttachment() as SocketAttachment | null
            if (att?.guestId === targetId) {
              try {
                sock.close(4000, 'kicked')
              } catch {
                // Already gone.
              }
            }
          }
        }
        break
      }
      case 'room_settings': {
        const patch = (msg.patch as Record<string, unknown>) ?? {}
        if (typeof patch.password === 'string') {
          const pw = patch.password
          const hashResult = core.setPasswordHash(
            guestId,
            pw ? await sha256Hex(pw) : null,
          )
          if (!hashResult.ok) {
            this.send(ws, { type: 'error', code: hashResult.error })
            return
          }
          delete patch.password
        }
        result = core.updateSettings(
          guestId,
          patch as { allowGuestControl?: boolean; ownerOnlyRequest?: boolean; name?: string; mode?: 'loop' | 'stop' | 'single' },
          now,
        )
        if (result.ok) await this.syncRegistry()
        break
      }
      default:
        this.send(ws, { type: 'error', code: 'unknown_type' })
        return
    }

    if (!result) return
    if (!result.ok) {
      this.send(ws, { type: 'error', code: result.error ?? 'failed' })
      return
    }
    this.deliver(result.frames)
    await this.persist()
    if (
      msg.type === 'add_songs' ||
      msg.type === 'finish' ||
      msg.type === 'skip' ||
      msg.type === 'remove_song'
    ) {
      await this.syncRegistry()
    }
  }

  private async handleJoin(
    ws: WebSocket,
    msg: { [k: string]: unknown },
    now: number,
  ): Promise<void> {
    const core = this.core
    if (!core) {
      // No core = the room was never created (or already destroyed).
      // Say so and hang up — a silent return left the client on the
      // connecting screen forever.
      try {
        ws.send(JSON.stringify({ type: 'error', code: 'room_gone' }))
        ws.close(1000, 'room gone')
      } catch { /* socket already dead */ }
      return
    }
    const guestId = String(msg.guestId ?? '').slice(0, 64)
    const name = String(msg.name ?? '访客')
    if (!guestId) {
      this.send(ws, { type: 'error', code: 'missing_guest_id' })
      return
    }
    if (core.meta.passwordHash) {
      const presented = typeof msg.password === 'string' ? await sha256Hex(msg.password) : null
      // The owner set the password and knows it; everyone else must too.
      if (presented !== core.meta.passwordHash) {
        this.send(ws, { type: 'error', code: 'bad_password' })
        return
      }
    }
    if (!core.members.has(guestId) && core.members.size >= 50) {
      // A rebind to an offline member's username adds nobody new.
      const key = togetherNameKey(name)
      const bindable = [...core.members.values()].some(
        (m) => togetherNameKey(m.name) === key && !this.onlineIds().has(m.guestId),
      )
      if (!bindable) {
        this.send(ws, { type: 'error', code: 'room_full' })
        return
      }
    }
    ws.serializeAttachment({ guestId } satisfies SocketAttachment)
    // A rejoin inside the grace window cancels the pending departure.
    if (this.shell.leaves[guestId]) {
      delete this.shell.leaves[guestId]
      await this.scheduleAlarm()
    }
    const online = this.onlineIds()
    const joined = core.join(guestId, name, now, online)
    if (!joined.ok) {
      this.send(ws, { type: 'error', code: joined.error ?? 'join_failed' })
      return
    }
    if (joined.reboundFrom && this.shell.leaves[joined.reboundFrom]) {
      // The rebound identity cancels the old id's pending departure.
      delete this.shell.leaves[joined.reboundFrom]
      await this.scheduleAlarm()
    }
    if (joined.welcome) this.send(ws, joined.welcome)
    this.deliver(joined.frames)
    await this.persist()
    await this.syncRegistry()
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null
    const now = Date.now()
    if (att?.guestId && this.kickedGuests.has(att.guestId)) {
      // Kicked: no reconnect grace, no roster ceremony.
      this.kickedGuests.delete(att.guestId)
      return
    }
    if (att?.guestId && this.core) {
      // Presence updates immediately; the roster departure (and any
      // ownership transfer) only becomes final after the grace window,
      // so a quick reconnect keeps the member's place and role.
      this.shell.leaves[att.guestId] = now + LEAVE_GRACE_MS
      const online = this.onlineIds()
      this.deliver([
        {
          to: 'all',
          msg: {
            type: 'members',
            members: [...this.core.members.values()].map((m) => ({
              ...m,
              online: online.has(m.guestId),
            })),
          },
        },
      ])
      await this.persist()
      await this.syncRegistry()
    }
    if (this.state.getWebSockets().length === 0) {
      this.shell.lastSocketGoneAt = now
      await this.persist()
    }
    await this.scheduleAlarm()
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws)
  }

  async alarm(): Promise<void> {
    if (!this.core) return
    const now = Date.now()
    let changed = false
    for (const [guestId, at] of Object.entries(this.shell.leaves)) {
      if (at <= now) {
        delete this.shell.leaves[guestId]
        const res = this.core.leave(guestId, now, this.onlineIds())
        this.deliver(res.frames)
        changed = true
      }
    }
    if (changed) {
      await this.persist()
      await this.syncRegistry()
    }
    const noSockets = this.state.getWebSockets().length === 0
    if (
      noSockets &&
      !this.core.meta.settings.persistent &&
      this.shell.lastSocketGoneAt &&
      now - this.shell.lastSocketGoneAt >= EMPTY_DESTROY_MS
    ) {
      await this.markRegistryClosed()
      this.core = null
      this.shell = { leaves: {}, lastSocketGoneAt: null }
      await this.state.storage.deleteAll()
      await this.state.storage.deleteAlarm()
      return
    }
    await this.scheduleAlarm()
  }
}

// ---- Handler-side helpers -----------------------------------------------------

export function roomStub(env: Env, code: string): DurableObjectStub {
  return env.TOGETHER_ROOMS.get(env.TOGETHER_ROOMS.idFromName(code))
}

export async function createRoom(
  env: Env,
  input: {
    name: string
    ownerId: string
    ownerName: string
    password?: string
    persistent?: boolean
  },
): Promise<{ code: string } | { error: string }> {
  const passwordHash = input.password ? await sha256Hex(input.password) : null
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateRoomCode()
    const res = await roomStub(env, code).fetch(
      new Request('https://together.internal/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          name: input.name,
          ownerId: input.ownerId,
          ownerName: input.ownerName,
          passwordHash,
          persistent: !!input.persistent,
        }),
      }),
    )
    const data = (await res.json()) as { ok?: boolean; exists?: boolean }
    if (data.ok) return { code }
  }
  return { error: 'code_collision' }
}

export async function roomInfo(
  env: Env,
  code: string,
): Promise<Record<string, unknown> | null> {
  const res = await roomStub(env, code).fetch(
    new Request('https://together.internal/info'),
  )
  if (!res.ok) return null
  const data = (await res.json()) as { exists?: boolean }
  return data.exists ? (data as Record<string, unknown>) : null
}

export async function closeRoom(env: Env, code: string): Promise<void> {
  await roomStub(env, code).fetch(
    new Request('https://together.internal/close', { method: 'POST' }),
  )
}

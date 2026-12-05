// Listen Together — room state + the sync engine.
//
// The store owns the room WebSocket and everything the server says.
// The engine's job is reconciliation: the room's anchored playback
// state (see api/src/togetherCore.ts) is the truth, and the local
// player (playerStore + the App-level <audio> element) is continuously
// nudged onto it — load the room's current item, land on the shared
// position, follow play/pause, and correct drift in tiers so it never
// sounds like a robot: ignore ≤0.35s, bend playbackRate for ≤2s,
// hard-seek beyond that.

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  RoomSocket,
  createRoom,
  loadGuestIdentity,
  rememberRoom,
  saveGuestIdentity,
  type RoomFrame,
  rememberPlays,
} from '../services/togetherService'
import { usePlayerStore } from './playerStore'
import { useLibraryStore } from './libraryStore'
import { audioRef } from '../utils/audioElements'
import type { Album, Song } from '../services/musicService'

export interface RoomQueueItem {
  id: string
  ref: string
  title: string
  artist: string
  cover: string
  durationSec: number | null
  requestedBy: { guestId: string; name: string }
  likes: string[]
}

export interface RoomMember {
  guestId: string
  name: string
  role: 'owner' | 'member'
  online: boolean
}

export interface RoomPlayback {
  itemId: string | null
  positionSec: number
  anchorServerMs: number
  isPlaying: boolean
  rate: number
  durationSec: number | null
  mode: 'loop' | 'stop' | 'single'
  seq: number
}

export interface RoomChatMessage {
  id: string
  guestId: string
  name: string
  kind: 'text' | 'song-card' | 'system'
  text?: string
  songRef?: string
  songTitle?: string
  at: number
}

interface Toast {
  id: number
  text: string
}

let socket: RoomSocket | null = null
let driftTimer: ReturnType<typeof setInterval> | null = null
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null

export const useTogetherStore = defineStore('together', () => {
  const identity = ref(loadGuestIdentity())
  const status = ref<'idle' | 'connecting' | 'joined' | 'error'>('idle')
  const joinError = ref<string | null>(null)
  const code = ref<string | null>(null)
  const roomName = ref('')
  const hasPassword = ref(false)
  const settings = ref({
    allowGuestControl: false,
    ownerOnlyRequest: false,
    announcement: '',
    persistent: false,
  })
  /** Socket health as the user should see it: while joined, a dropped
   *  socket flips this to 'reconnecting' until the welcome returns. */
  const connection = ref<'online' | 'reconnecting'>('online')
  /** Most-requested songs in this room (from welcome/state frames). */
  const hotSongs = ref<Array<{ ref: string; title: string; artist: string; count: number }>>([])
  /** Set when the room itself is gone (owner dissolved / admin closed). */
  const roomGoneAt = ref(0)
  const members = ref<RoomMember[]>([])
  const queue = ref<RoomQueueItem[]>([])
  const playback = ref<RoomPlayback | null>(null)
  const chatLog = ref<RoomChatMessage[]>([])
  const pendingRequest = ref<{
    kind: 'skip' | 'jump'
    by: string
    name: string
    positionSec?: number
    at: number
  } | null>(null)
  const lastKickedAt = ref(0)
  const pureMode = ref(localStorage.getItem('needledrop:pure-mode') === '1')
  // Which room modal is open on the room page (batch 3).
  const roomModal = ref<null | 'members' | 'settings' | 'share'>(null)
  const immersive = ref(false)
  // Which body the room page's middle column shows (batch 2).
  const queueView = ref<'queue' | 'search' | 'history' | 'favorites'>('queue')
  // Last time the server rejected a chat send (rate limit); the chat
  // panel watches it to hand the user their draft back.
  const chatRejectedAt = ref(0)
  // The password the in-flight/last join attempt presented (null =
  // none). The room page compares it with the stored password before
  // discarding the stored one after a bad_password failure.
  const lastJoinPassword = ref<string | null>(null)
  const toasts = ref<Toast[]>([])

  const serverOffsetMs = ref(0)
  const appliedItemId = ref<string | null>(null)
  const appliedQueueSig = ref('')
  let joinPassword: string | undefined
  let pingSamples = 0
  let lastPongAt = 0
  let offlineNotified = false

  const selfId = computed(() => identity.value.guestId)
  const selfMember = computed(() => members.value.find((m) => m.guestId === selfId.value))
  const isOwner = computed(() => selfMember.value?.role === 'owner')
  const canControl = computed(
    () => isOwner.value || settings.value.allowGuestControl,
  )
  const active = computed(() => status.value === 'joined' && !!code.value)
  const currentItem = computed(
    () => queue.value.find((q) => q.id === playback.value?.itemId) ?? null,
  )
  const onlineCount = computed(() => members.value.filter((m) => m.online).length)
  const myPendingRequest = computed(
    () => pendingRequest.value?.by === selfId.value,
  )

  // ------------------------------------------------------------ toasts

  function toast(text: string): void {
    const id = Date.now() + Math.random()
    toasts.value = [...toasts.value.slice(-2), { id, text }]
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => {
      toasts.value = []
    }, 3600)
  }

  // ------------------------------------------------------------ clock

  function noteServerTime(serverNow: number, sentAt?: number): void {
    const now = Date.now()
    if (sentAt !== undefined) {
      const rtt = now - sentAt
      const offset = serverNow - sentAt - rtt / 2
      // Keep the estimate from the fastest sample (least queueing).
      if (pingSamples === 0 || rtt < 120) serverOffsetMs.value = offset
    } else {
      serverOffsetMs.value = serverNow - now
    }
  }

  function serverNow(): number {
    return Date.now() + serverOffsetMs.value
  }

  function expectedPosition(): number {
    const p = playback.value
    if (!p || !p.itemId) return 0
    if (!p.isPlaying) return p.positionSec
    const pos = p.positionSec + ((serverNow() - p.anchorServerMs) / 1000) * p.rate
    return p.durationSec ? Math.min(pos, p.durationSec) : Math.max(0, pos)
  }

  // ------------------------------------------------------------ queue → album

  /** The library Song behind a `library:` ref, or null while the
   *  library has not loaded yet (rooms can start before it has). */
  function librarySongFor(item: RoomQueueItem): Song | null {
    const rest = item.ref.slice('library:'.length)
    const cut = rest.lastIndexOf(':')
    const albumId = rest.slice(0, cut)
    const trackNo = Number(rest.slice(cut + 1))
    const album = useLibraryStore().albums.find((a) => String(a.id) === albumId)
    return album?.songs.find((s) => s.track === trackNo) ?? album?.songs[trackNo - 1] ?? null
  }

  function songForItem(item: RoomQueueItem, index: number): Song {
    if (item.ref.startsWith('library:')) {
      const song = librarySongFor(item)
      if (song) return song
    }
    return {
      file: item.ref,
      title: item.title,
      track: index + 1,
      src: item.ref,
      coverSrc: item.cover || undefined,
    }
  }

  function roomAlbum(): Album {
    const songs = queue.value.map((item, i) => songForItem(item, i))
    return {
      id: `together-${code.value}`,
      folder: '',
      artist: '一起听',
      title: roomName.value || '一起听',
      year: '',
      coverImage: '',
      coverSrc: currentItem.value?.cover || songs[0]?.coverSrc || '',
      tracks: songs.length,
      songs,
    }
  }

  // ------------------------------------------------------------ engine

  function reconcile(): void {
    if (!active.value) return
    const p = playback.value
    const player = usePlayerStore()
    const audio = audioRef.value
    if (!p || !p.itemId) {
      if (audio && !audio.paused) audio.pause()
      return
    }
    const item = queue.value.find((q) => q.id === p.itemId)
    if (!item) return
    const idx = queue.value.findIndex((q) => q.id === p.itemId)
    // The signature also captures library readiness: a room joined
    // before the library finished loading first builds placeholder
    // songs for `library:` refs (their src is the ref itself, which
    // cannot play), and must rebuild once the real songs arrive.
    const lib = useLibraryStore()
    const unresolved = queue.value.some(
      (q) => q.ref.startsWith('library:') && !librarySongFor(q),
    )
    const sig = `${queue.value.map((q) => q.id).join(',')}|${lib.albums.length}|${unresolved ? 'u' : 'r'}`
    if (player.currentAlbum?.id !== `together-${code.value}` || sig !== appliedQueueSig.value) {
      player.loadAlbum(roomAlbum(), false)
      appliedQueueSig.value = sig
      appliedItemId.value = null
    }
    if (player.currentTrackIndex !== idx) {
      player.selectTrack(idx)
      appliedItemId.value = null
    }
    if (!audio) return
    const expected = expectedPosition()
    // First alignment for this item, once its media is actually loaded.
    if (appliedItemId.value !== item.id) {
      if (audio.readyState >= 2 && Number.isFinite(audio.duration) && audio.duration > 0) {
        const target = Math.min(expected, Math.max(0, audio.duration - 0.3))
        if (Math.abs(audio.currentTime - target) > 0.4) {
          audio.currentTime = target
          player.seek(target)
        }
        appliedItemId.value = item.id
        if (p.durationSec === null) {
          socket?.send({
            type: 'duration',
            itemId: item.id,
            durationSec: Math.round(audio.duration),
          })
        }
      } else {
        return // Media still loading; the drift loop will retry.
      }
    }
    if (p.isPlaying && audio.paused) {
      audio.play().catch(() => {
        // Autoplay policies: the next user gesture will unlock it.
      })
    }
    if (!p.isPlaying && !audio.paused) audio.pause()
    if (p.isPlaying && appliedItemId.value === item.id) {
      const drift = audio.currentTime - expected
      if (Math.abs(drift) > 2) {
        const target = p.durationSec
          ? Math.min(expected, p.durationSec - 0.3)
          : expected
        audio.currentTime = Math.max(0, target)
        player.seek(Math.max(0, target))
        audio.playbackRate = 1
      } else if (Math.abs(drift) > 0.35) {
        audio.playbackRate = drift > 0 ? 0.96 : 1.04
      } else if (audio.playbackRate !== 1) {
        audio.playbackRate = 1
      }
    }
  }

  function startEngine(): void {
    stopEngine()
    lastPongAt = Date.now()
    driftTimer = setInterval(reconcile, 2000)
    heartbeatTimer = setInterval(heartbeat, 15_000)
  }

  function stopEngine(): void {
    if (driftTimer) clearInterval(driftTimer)
    driftTimer = null
    if (heartbeatTimer) clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }

  // A room socket can die silently (deploy, hibernation, network switch)
  // with no close event: ping regularly and force a reconnect when the
  // pongs stop coming back.
  function heartbeat(): void {
    if (!socket || status.value !== 'joined') return
    if (Date.now() - lastPongAt > 45_000) {
      socket.forceReconnect()
    } else {
      socket.send({ type: 'ping', t0: Date.now() })
    }
  }

  // ------------------------------------------------------------ frames

  function handleFrame(frame: RoomFrame): void {
    switch (frame.type) {
      case 'welcome': {
        const meta = frame.meta as { name: string; hasPassword: boolean; settings: typeof settings.value }
        roomName.value = meta.name
        hasPassword.value = meta.hasPassword
        if (
          meta.settings.announcement &&
          meta.settings.announcement !== settings.value.announcement
        ) {
          toast(`📢 ${meta.settings.announcement}`)
        }
        settings.value = meta.settings
        members.value = frame.members as RoomMember[]
        queue.value = frame.queue as RoomQueueItem[]
        hotSongs.value = (frame.hotSongs as typeof hotSongs.value) ?? []
        playback.value = frame.playback as RoomPlayback
        chatLog.value = frame.chat as RoomChatMessage[]
        offlineNotified = false
        if (connection.value === 'reconnecting') toast('已重新连接')
        connection.value = 'online'
        status.value = 'joined'
        joinError.value = null
        noteServerTime(frame.serverNow as number)
        rememberRoom(code.value!, roomName.value)
        // Refine the clock estimate with a few ping samples.
        pingSamples = 0
        for (let i = 0; i < 3; i++) {
          setTimeout(() => socket?.send({ type: 'ping', t0: Date.now() }), i * 250)
        }
        startEngine()
        reconcile()
        break
      }
      case 'pong':
        lastPongAt = Date.now()
        pingSamples += 1
        noteServerTime(frame.serverNow as number, frame.t0 as number)
        break
      case 'state':
        playback.value = frame.playback as RoomPlayback
        queue.value = frame.queue as RoomQueueItem[]
        if (frame.hotSongs) hotSongs.value = frame.hotSongs as typeof hotSongs.value
        noteServerTime(frame.serverNow as number)
        reconcile()
        break
      case 'members':
        members.value = frame.members as RoomMember[]
        break
      case 'chat': {
        const message = frame.message as RoomChatMessage
        chatLog.value = [...chatLog.value.slice(-99), message]
        if (message.kind === 'song-card' || message.kind === 'system') {
          if (message.text) toast(message.text)
        }
        break
      }
      case 'chat_cleared':
        chatLog.value = []
        break
      case 'request':
        pendingRequest.value = frame.request as typeof pendingRequest.value
        if (pendingRequest.value && isOwner.value) {
          toast(`${pendingRequest.value.name} 申请${pendingRequest.value.kind === 'skip' ? '切歌' : '跳进度'}`)
        }
        break
      case 'room': {
        const meta = frame.meta as { name: string; hasPassword: boolean; settings: typeof settings.value }
        roomName.value = meta.name
        hasPassword.value = meta.hasPassword
        if (
          meta.settings.announcement &&
          meta.settings.announcement !== settings.value.announcement
        ) {
          toast(`📢 ${meta.settings.announcement}`)
        }
        settings.value = meta.settings
        break
      }
      case 'room_closed': {
        const text = String(frame.text ?? '房间已关闭')
        toast(text)
        leaveRoom()
        roomGoneAt.value = Date.now()
        break
      }
      case 'kicked':
        toast('你已被房主请出房间')
        leaveRoom()
        lastKickedAt.value = Date.now()
        break
      case 'notice':
        toast(String(frame.text ?? ''))
        break
      case 'error': {
        const errCode = String(frame.code ?? '')
        if (errCode === 'room_gone') {
          joinError.value = 'room_gone'
          status.value = 'error'
          socket?.close()
        } else if (errCode === 'bad_password') {
          joinError.value = 'bad_password'
          status.value = 'error'
          socket?.close()
        } else if (errCode === 'room_full') {
          joinError.value = 'room_full'
          status.value = 'error'
          socket?.close()
        } else if (errCode === 'name_taken') {
          if (status.value === 'joined') {
            toast('该用户名已绑定房间里的成员')
          } else {
            joinError.value = 'name_taken'
            status.value = 'error'
            socket?.close()
          }
        } else if (errCode === 'forbidden') {
          toast('房主没有开放这个操作')
        } else if (errCode === 'rate_limited') {
          chatRejectedAt.value = Date.now()
          toast('发得太快了，慢一点')
        }
        break
      }
    }
  }

  // ------------------------------------------------------------ lifecycle

  function sendJoin(): void {
    socket?.send({
      type: 'join',
      guestId: identity.value.guestId,
      name: identity.value.name || '访客',
      password: joinPassword,
    })
  }

  async function joinRoom(roomCode: string, password?: string): Promise<void> {
    leaveRoom(false)
    code.value = roomCode.toUpperCase()
    joinPassword = password
    lastJoinPassword.value = password ?? null
    status.value = 'connecting'
    joinError.value = null
    socket = new RoomSocket(
      code.value,
      handleFrame,
      (sockStatus) => {
        if (sockStatus === 'open') sendJoin()
        if (sockStatus === 'closed' && status.value === 'joined') {
          // Reconnecting: the socket retries on its own; the engine
          // pauses local playback checks until welcome re-arrives.
          connection.value = 'reconnecting'
        }
      },
    )
    socket.connect()
  }

  async function createAndJoin(
    name?: string,
    password?: string,
    persistent?: boolean,
  ): Promise<string> {
    const created = await createRoom({
      guestId: identity.value.guestId,
      hostName: identity.value.name || '访客',
      name,
      password,
      persistent,
    })
    await joinRoom(created.code, password)
    return created.code
  }

  /** Owner only: dissolve the room for everyone, right now. */
  function dissolveRoom(): void {
    sendAction({ type: 'dissolve_room' })
  }

  /** Shareable room URL; carries the room password in the fragment
   *  (never sent to any server) when this client knows it, so friends
   *  land inside without typing it. */
  function shareUrl(): string {
    if (!code.value) return ''
    const base = `${window.location.origin}/together/${code.value}`
    const pw = sessionStorage.getItem(`needledrop:pw:${code.value}`)
    return pw ? `${base}#pw=${encodeURIComponent(pw)}` : base
  }

  function leaveRoom(pausePlayer = true): void {
    queueView.value = 'queue'
    socket?.close()
    socket = null
    stopEngine()
    status.value = 'idle'
    code.value = null
    playback.value = null
    queue.value = []
    members.value = []
    chatLog.value = []
    pendingRequest.value = null
    roomModal.value = null
    immersive.value = false
    appliedItemId.value = null
    appliedQueueSig.value = ''
    if (audioRef.value) audioRef.value.playbackRate = 1
    if (pausePlayer) usePlayerStore().pause()
  }

  function setName(name: string): void {
    identity.value = { ...identity.value, name: name.trim().slice(0, 24) }
    saveGuestIdentity(identity.value)
    if (active.value) sendAction({ type: 'rename', name: identity.value.name })
  }

  // ------------------------------------------------------------ intents
  // Called by the player's own controls while a room is active: the
  // room, not the local player, decides what happens.

  function intentTogglePlay(): void {
    if (!playback.value) return
    if (canControl.value) {
      sendAction({ type: 'toggle_play', playing: !playback.value.isPlaying })
    } else {
      toast('播放控制在房主手里，可以聊天里喊一声')
    }
  }

  function intentSkip(): void {
    if (canControl.value) {
      sendAction({ type: 'skip' })
    } else if (!myPendingRequest.value) {
      sendAction({ type: 'request', kind: 'skip' })
      toast('已申请切歌，等待房主批准')
    }
  }

  function intentPrev(): void {
    if (!playback.value) return
    const idx = queue.value.findIndex((q) => q.id === playback.value!.itemId)
    const prev = queue.value[idx - 1]
    if (!prev) return
    if (canControl.value) {
      sendAction({ type: 'play_item', itemId: prev.id })
    } else {
      toast('只有房主可以切到上一首')
    }
  }

  function intentSeek(positionSec: number): void {
    if (canControl.value) {
      sendAction({ type: 'seek', positionSec })
    } else if (!myPendingRequest.value) {
      sendAction({ type: 'request', kind: 'jump', positionSec })
      toast('已申请跳进度，等待房主批准')
    }
  }

  function intentPlayItem(itemId: string): void {
    if (canControl.value) {
      sendAction({ type: 'play_item', itemId })
    } else {
      toast('只有房主可以指定播放')
    }
  }

  function intentPickIndex(index: number): void {
    const item = queue.value[index]
    if (item) intentPlayItem(item.id)
  }

  // ------------------------------------------------------------ reports & actions

  function reportFinish(): void {
    if (playback.value?.itemId) {
      socket?.send({ type: 'finish', itemId: playback.value.itemId })
    }
  }

  function reportPlayError(): void {
    if (playback.value?.itemId) {
      socket?.send({ type: 'play_error', itemId: playback.value.itemId })
    }
    if (audioRef.value && !audioRef.value.paused) audioRef.value.pause()
  }

  // User-initiated frames: on a dead socket they would vanish silently,
  // so say so once per outage instead of pretending the action landed.
  function sendAction(frame: Parameters<RoomSocket['send']>[0]): void {
    if (!socket?.send(frame) && !offlineNotified) {
      offlineNotified = true
      toast('连接已断开，正在重连…')
    }
  }

  function reportDuration(durationSec: number): void {
    if (playback.value?.itemId && playback.value.durationSec === null) {
      socket?.send({
        type: 'duration',
        itemId: playback.value.itemId,
        durationSec: Math.round(durationSec),
      })
    }
  }

  function addSongs(
    songs: Array<{
      ref: string
      title: string
      artist?: string
      cover?: string
      durationSec?: number | null
    }>,
  ): void {
    rememberPlays(songs)
    sendAction({ type: 'add_songs', songs })
  }

  function likeSong(itemId: string): void {
    sendAction({ type: 'like_song', itemId })
  }

  function removeSong(itemId: string): void {
    sendAction({ type: 'remove_song', itemId })
  }

  function moveSong(itemId: string, toIndex: number): void {
    sendAction({ type: 'move_song', itemId, toIndex })
  }

  function transferOwnership(targetId: string): void {
    sendAction({ type: 'transfer_ownership', targetId })
  }

  function kickMember(targetId: string): void {
    sendAction({ type: 'kick_member', targetId })
  }

  function setPureMode(on: boolean): void {
    pureMode.value = on
    try {
      localStorage.setItem('needledrop:pure-mode', on ? '1' : '0')
    } catch {
      // Private mode etc. — the flag just won't persist.
    }
  }

  function sendChat(text: string): void {
    sendAction({ type: 'send_chat', text })
  }

  function clearChat(): void {
    sendAction({ type: 'clear_chat' })
  }

  function resolveRequest(accept: boolean): void {
    sendAction({ type: 'resolve_request', accept })
  }

  function updateSettings(patch: Record<string, unknown>): void {
    sendAction({ type: 'room_settings', patch })
  }

  return {
    identity,
    status,
    joinError,
    code,
    roomName,
    hasPassword,
    settings,
    members,
    queue,
    playback,
    chatLog,
    pendingRequest,
    roomModal,
    immersive,
    queueView,
    chatRejectedAt,
    lastJoinPassword,
    toasts,
    selfId,
    isOwner,
    canControl,
    active,
    currentItem,
    onlineCount,
    myPendingRequest,
    expectedPosition,
    joinRoom,
    createAndJoin,
    leaveRoom,
    setName,
    toast,
    intentTogglePlay,
    intentSkip,
    intentPrev,
    intentSeek,
    intentPlayItem,
    intentPickIndex,
    reportFinish,
    reportPlayError,
    reportDuration,
    addSongs,
    likeSong,
    removeSong,
    moveSong,
    sendChat,
    clearChat,
    transferOwnership,
    kickMember,
    setPureMode,
    lastKickedAt,
    roomGoneAt,
    connection,
    hotSongs,
    dissolveRoom,
    shareUrl,
    pureMode,
    resolveRequest,
    updateSettings,
  }
})

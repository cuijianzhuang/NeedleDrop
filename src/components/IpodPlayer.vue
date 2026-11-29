<template>
  <div class="ipod-wrap" @pointerdown="poke" @wheel="onMouseWheel">
    <div class="ipod">
      <!-- Screen -->
      <div class="ipod-screen">
        <div class="ipod-statusbar">
          <span class="ipod-status-title">{{ statusTitle }}</span>
          <span class="ipod-status-icons">
            <span v-if="screen === 'now' || screen === 'coverflow'">{{ playerStore.isPlaying ? '▶' : '❚❚' }}</span>
            <span class="ipod-battery" aria-hidden="true"></span>
          </span>
        </div>

        <!-- Main menu (like the reference iPod): list left, artwork right -->
        <div v-if="screen === 'menu'" class="ipod-menu">
          <div class="ipod-menu-list">
            <div
              v-for="(item, idx) in menuItems"
              :key="item.id"
              class="ipod-menu-row"
              :class="{ selected: idx === menuIndex }"
              @click="menuIndex = idx; activateMenuItem(item.id)"
            >
              <span>{{ item.label }}</span>
              <span v-if="idx === menuIndex" class="ipod-menu-arrow">›</span>
            </div>
          </div>
          <div class="ipod-menu-art" aria-hidden="true">
            <img
              v-for="(src, i) in previewCovers"
              :key="src"
              :src="src"
              alt=""
              class="ipod-menu-art-img"
              :class="{ active: i === previewIndex }"
              draggable="false"
            />
          </div>
        </div>

        <!-- Album list -->
        <div v-else-if="screen === 'coverflow'" class="ipod-coverflow">
          <div
            class="ipod-cf-stage"
            @pointerdown="onCfPointerDown"
            @pointermove="onCfPointerMove"
            @pointerup="onCfPointerUp"
            @pointercancel="onCfPointerUp"
            @click.capture="onCfClickCapture"
          >
            <div
              v-for="entry in cfWindow"
              :key="entry.album.id"
              class="ipod-cf-item"
              :style="cfStyle(entry.offset)"
              @click="entry.offset === 0 ? onCenter() : (cfIndex += entry.offset)"
            >
              <img :src="entry.album.coverSrc" :alt="entry.album.title" draggable="false" />
              <img class="ipod-cf-reflection" :src="entry.album.coverSrc" alt="" draggable="false" />
            </div>
          </div>
          <div class="ipod-cf-caption">
            <div class="ipod-cf-title">{{ cfAlbum?.title }}</div>
            <div class="ipod-cf-year">{{ cfAlbum?.year }}</div>
          </div>
        </div>

        <div v-else-if="screen === 'albums'" ref="listEl" class="ipod-list">
          <div
            v-for="(a, idx) in allAlbums"
            :key="a.id"
            class="ipod-list-row"
            :class="{ selected: idx === albumsIndex, playing: a.id === album?.id }"
            @click="albumsIndex = idx; openAlbumAt(idx)"
          >
            <span class="ipod-list-title">{{ a.title }}</span>
            <span class="ipod-list-sub">{{ a.artist }}</span>
          </div>
        </div>

        <!-- About -->
        <div v-else-if="screen === 'about'" class="ipod-about">
          <p class="ipod-about-title">{{ siteStore.title }}</p>
          <p v-if="siteStore.config.description" class="ipod-about-line">{{ siteStore.config.description }}</p>
          <p class="ipod-about-line">{{ allAlbums.length }} albums · {{ totalTracks }} songs</p>
          <p v-if="siteStore.config.authorName" class="ipod-about-line">crafted by {{ siteStore.config.authorName }}</p>
        </div>

        <!-- Settings (ipod-classic-js reference): play mode, clicker, haptics -->
        <div v-else-if="screen === 'settings'" class="ipod-list">
          <div
            v-for="(row, idx) in settingRows"
            :key="row.id"
            class="ipod-list-row"
            :class="{ selected: idx === settingsIndex }"
            @click="settingsIndex = idx; cycleSetting(row.id, 1)"
          >
            <span class="ipod-list-title">{{ row.label }}</span>
            <span class="ipod-setting-value">{{ row.value }}</span>
          </div>
        </div>

        <!-- Track list mode (center button toggles) -->
        <div v-else-if="screen === 'tracks'" ref="listEl" class="ipod-list">
          <div
            v-for="(song, idx) in songs"
            :key="song.track"
            class="ipod-list-row"
            :class="{ selected: idx === listIndex, playing: idx === playerStore.currentTrackIndex }"
            @click="chooseTrack(idx)"
          >
            <span class="ipod-list-no">{{ song.track }}</span>
            <span class="ipod-list-title">{{ song.title }}</span>
            <span v-if="idx === playerStore.currentTrackIndex" class="ipod-list-eq">♪</span>
          </div>
        </div>

        <!-- Now playing mode -->
        <div v-else-if="screen === 'now'" class="ipod-now" :class="{ 'has-lyric': !!currentLyric }">
          <div class="ipod-cover-wrap">
            <img
              v-if="album"
              :src="album.coverSrc"
              :alt="`${album.title} cover`"
              class="ipod-cover"
              draggable="false"
            />
            <img
              v-if="album"
              :src="album.coverSrc"
              alt=""
              aria-hidden="true"
              class="ipod-cover-reflection"
              draggable="false"
            />
          </div>
          <div class="ipod-meta">
            <p class="ipod-song">{{ currentSong?.title ?? 'No Track Loaded' }}</p>
            <p class="ipod-artist">{{ album?.artist }}</p>
            <p class="ipod-album">{{ album?.title }}<span v-if="album?.year"> ({{ album.year }})</span></p>
            <p class="ipod-trackno">
              {{ playerStore.currentTrackIndex + 1 }} / {{ songs.length }} · {{ PLAY_MODE_LABELS[playerStore.playMode] }}
            </p>
          </div>
        </div>

        <!-- Current lyric line (synced; NetEase tracks) -->
        <div v-if="screen === 'now' && currentLyric" class="ipod-lyric">
          <p class="ipod-lyric-text">{{ currentLyric.text }}</p>
          <p v-if="currentLyric.translation" class="ipod-lyric-trans">{{ currentLyric.translation }}</p>
        </div>

        <!-- Bottom bar (Now Playing only): volume while adjusting, progress otherwise -->
        <div v-if="screen === 'now'" class="ipod-bottombar">
          <template v-if="adjustingVolume">
            <span class="ipod-bar-mark">−</span>
            <div class="ipod-bar"><div class="ipod-bar-fill volume" :style="{ width: volumePct }"></div></div>
            <span class="ipod-bar-mark">+</span>
          </template>
          <template v-else>
            <span class="ipod-bar-time">{{ playerStore.formattedCurrentTime }}</span>
            <div class="ipod-bar"><div class="ipod-bar-fill" :style="{ width: progressPct }"></div></div>
            <span class="ipod-bar-time">-{{ remaining }}</span>
          </template>
        </div>
      </div>

      <!-- Click Wheel -->
      <div
        ref="wheelRef"
        class="ipod-wheel"
        :style="wheelStyle"
        @pointerdown="onWheelPointerDown"
        @pointermove="onWheelPointerMove"
        @pointerup="onWheelPointerUp"
        @pointercancel="onWheelPointerUp"
        @click.capture="onWheelClickCapture"
      >
        <button class="wheel-zone zone-menu" @click.stop="onMenu">MENU</button>
        <button class="wheel-zone zone-prev" @click.stop="onPrev" aria-label="Previous">⏮</button>
        <button class="wheel-zone zone-next" @click.stop="onNext" aria-label="Next">⏭</button>
        <button class="wheel-zone zone-play" @click.stop="onPlayPause" aria-label="Play/Pause">▶❚❚</button>
        <button class="wheel-center" @click.stop="onCenter" aria-label="Select"></button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { usePlayerStore } from '../store/playerStore'
import { useLibraryStore } from '../store/libraryStore'
import { useSiteStore } from '../store/siteStore'
import { PLAY_MODE_LABELS } from '../utils/libraryView'
import { angleFromCenter, deltaAngle, volumeFromDrag } from '../utils/ipodWheel'
import { activeLyricIndex } from '../utils/lyrics'

const currentLyric = computed(() => {
  const lines = playerStore.lyricLines
  if (!lines.length) return null
  const index = activeLyricIndex(lines, playerStore.currentTime)
  return index >= 0 ? lines[index] : null
})

const router = useRouter()
const playerStore = usePlayerStore()
const libraryStore = useLibraryStore()
const siteStore = useSiteStore()

const album = computed(() => playerStore.currentAlbum)
const songs = computed(() => album.value?.songs ?? [])
const currentSong = computed(() => playerStore.currentSong)
const allAlbums = computed(() => libraryStore.getAllAlbums)
const totalTracks = computed(() => allAlbums.value.reduce((n, a) => n + a.songs.length, 0))

const wheelStyle = computed(() => {
  const color = siteStore.config.wheelColor
  if (!color) return {}
  // Reference wheel is a red gradient (#e52d27 -> #b91d1d); derive the
  // same light-to-dark gradient from whatever base colour is configured.
  return {
    background: `linear-gradient(180deg, color-mix(in srgb, ${color} 88%, white), color-mix(in srgb, ${color} 68%, black))`,
  }
})

const progressPct = computed(() => {
  const d = playerStore.duration
  return d > 0 ? `${Math.min(100, (playerStore.currentTime / d) * 100)}%` : '0%'
})
const remaining = computed(() => {
  const left = Math.max(0, playerStore.duration - playerStore.currentTime)
  const m = Math.floor(left / 60)
  const s = Math.floor(left % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
})
const volumePct = computed(() => `${Math.round(playerStore.volume * 100)}%`)

// --- Screen state machine: now ⇄ menu → albums / about / tracks ---
type Screen = 'now' | 'menu' | 'tracks' | 'albums' | 'about' | 'coverflow' | 'settings'
const screen = ref<Screen>('now')
const listIndex = ref(0)
const menuIndex = ref(0)
const albumsIndex = ref(0)
const settingsIndex = ref(0)
const cfIndex = ref(0)
const listEl = ref<HTMLElement | null>(null)

const statusTitle = computed(() => {
  switch (screen.value) {
    case 'menu': return siteStore.title
    case 'tracks': return album.value?.title ?? 'Songs'
    case 'albums': return 'Albums'
    case 'about': return 'About'
    case 'coverflow': return 'Cover Flow'
    case 'settings': return 'Settings'
    default: return 'Now Playing'
  }
})

type MenuItemId = 'coverflow' | 'albums' | 'shuffle' | 'settings' | 'about' | 'now'
const menuItems = computed<{ id: MenuItemId; label: string }[]>(() => {
  const items: { id: MenuItemId; label: string }[] = [
    { id: 'coverflow', label: 'Cover Flow' },
    { id: 'albums', label: 'Albums' },
    { id: 'shuffle', label: 'Shuffle Songs' },
  ]
  if (currentSong.value) items.push({ id: 'now', label: 'Now Playing' })
  items.push({ id: 'about', label: 'About' }, { id: 'settings', label: 'Settings' })
  return items
})
// --- Menu preview: Ken Burns crossfade over the library's covers
// (ipod-classic-js split-screen previews do the same). ---
const previewCovers = computed(() => {
  const seen = new Set<string>()
  const covers: string[] = []
  for (const a of allAlbums.value) {
    if (a.coverSrc && !seen.has(a.coverSrc)) {
      seen.add(a.coverSrc)
      covers.push(a.coverSrc)
    }
  }
  return covers
})
const previewIndex = ref(0)
let previewTimer: ReturnType<typeof setInterval> | null = null
watch(screen, (s) => {
  if (previewTimer) {
    clearInterval(previewTimer)
    previewTimer = null
  }
  if (s === 'menu' && previewCovers.value.length > 1) {
    previewTimer = setInterval(() => {
      previewIndex.value = (previewIndex.value + 1) % previewCovers.value.length
    }, 3000)
  }
})

// --- Clicker + haptics (ipod-classic-js has both, with toggles) ---
const CLICKER_KEY = 'needledrop:ipod-clicker'
const HAPTICS_KEY = 'needledrop:ipod-haptics'
function readToggle(key: string): boolean {
  try {
    return localStorage.getItem(key) !== 'off'
  } catch {
    return true
  }
}
const clickerOn = ref(readToggle(CLICKER_KEY))
const hapticsOn = ref(readToggle(HAPTICS_KEY))
let audioCtx: AudioContext | null = null
let noiseBuf: AudioBuffer | null = null

function tick() {
  if (hapticsOn.value) {
    try {
      navigator.vibrate?.(1)
    } catch {
      /* unsupported */
    }
  }
  if (!clickerOn.value) return
  try {
    audioCtx ??= new AudioContext()
    if (audioCtx.state === 'suspended') void audioCtx.resume()
    if (!noiseBuf) {
      noiseBuf = audioCtx.createBuffer(1, audioCtx.sampleRate * 0.03, audioCtx.sampleRate)
      const data = noiseBuf.getChannelData(0)
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length)
    }
    const src = audioCtx.createBufferSource()
    src.buffer = noiseBuf
    const filter = audioCtx.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = 3200
    filter.Q.value = 1.1
    const gain = audioCtx.createGain()
    gain.gain.value = 0.1
    src.connect(filter)
    filter.connect(gain)
    gain.connect(audioCtx.destination)
    src.start()
  } catch {
    /* audio unavailable — stay silent */
  }
}

// --- Idle: drift back to Now Playing, like the reference iPod ---
const lastInteraction = ref(Date.now())
function poke() {
  lastInteraction.value = Date.now()
}
let idleTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  idleTimer = setInterval(() => {
    if (
      playerStore.isPlaying &&
      screen.value !== 'now' &&
      screen.value !== 'coverflow' &&
      Date.now() - lastInteraction.value > 25000
    ) {
      screen.value = 'now'
    }
  }, 1000)
})
onUnmounted(() => {
  if (idleTimer) clearInterval(idleTimer)
  if (previewTimer) clearInterval(previewTimer)
})

// --- Settings screen ---
type SettingId = 'playMode' | 'clicker' | 'haptics'
const settingRows = computed<{ id: SettingId; label: string; value: string }[]>(() => [
  { id: 'playMode', label: 'Play Mode', value: PLAY_MODE_LABELS[playerStore.playMode] },
  { id: 'clicker', label: 'Clicker', value: clickerOn.value ? 'On' : 'Off' },
  { id: 'haptics', label: 'Haptics', value: hapticsOn.value ? 'On' : 'Off' },
])

function cycleSetting(id: SettingId, dir: number) {
  poke()
  if (id === 'playMode') {
    // The store cycles forward only; step backwards via two forwards.
    const steps = dir >= 0 ? 1 : 2
    for (let i = 0; i < steps; i++) playerStore.cyclePlayMode()
  } else if (id === 'clicker') {
    clickerOn.value = !clickerOn.value
    try {
      localStorage.setItem(CLICKER_KEY, clickerOn.value ? 'on' : 'off')
    } catch { /* private mode */ }
  } else {
    hapticsOn.value = !hapticsOn.value
    try {
      localStorage.setItem(HAPTICS_KEY, hapticsOn.value ? 'on' : 'off')
    } catch { /* private mode */ }
  }
  tick()
}

// --- In-iPod Cover Flow (white screen, like the reference) ---
const cfAlbum = computed(() => allAlbums.value[cfIndex.value] ?? null)
const cfWindow = computed(() =>
  allAlbums.value
    .map((a, i) => ({ album: a, offset: i - cfIndex.value }))
    .filter((entry) => Math.abs(entry.offset) <= 4),
)

function cfStyle(offset: number) {
  const abs = Math.abs(offset)
  const sign = Math.sign(offset)
  return {
    transform:
      offset === 0
        ? 'translateX(0) translateZ(30px)'
        : `translateX(${offset * 52}%) translateZ(${-abs * 42}px) rotateY(${-sign * 58}deg)`,
    zIndex: 10 - abs,
    opacity: abs > 3 ? 0 : 1,
  }
}

watch(screen, (s) => {
  if (s === 'tracks') listIndex.value = Math.max(0, playerStore.currentTrackIndex)
  if (s === 'albums') {
    const idx = allAlbums.value.findIndex((a) => a.id === album.value?.id)
    albumsIndex.value = idx >= 0 ? idx : 0
  }
  if (s === 'menu') menuIndex.value = 0
})

function scrollSelectedIntoView() {
  nextTick(() => {
    listEl.value?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
  })
}

function chooseTrack(idx: number) {
  playerStore.selectTrack(idx)
  playerStore.play()
  playerStore.saveLastPlayed()
  screen.value = 'now'
}

function openAlbumAt(idx: number) {
  const target = allAlbums.value[idx]
  if (!target) return
  if (target.id !== album.value?.id) {
    playerStore.loadAlbum(target)
    router.replace(`/album/${target.id}`)
  }
  screen.value = 'tracks'
  listIndex.value = 0
}

function activateMenuItem(id: MenuItemId) {
  switch (id) {
    case 'coverflow': {
      // The reference iPod has its own Cover Flow screen (white UI);
      // it does not leave the player.
      const idx = allAlbums.value.findIndex((a) => a.id === album.value?.id)
      cfIndex.value = idx >= 0 ? idx : 0
      screen.value = 'coverflow'
      break
    }
    case 'settings':
      settingsIndex.value = 0
      screen.value = 'settings'
      break
    case 'albums':
      screen.value = 'albums'
      scrollSelectedIntoView()
      break
    case 'shuffle': {
      const pool = allAlbums.value
      if (pool.length === 0) break
      const pick = pool[Math.floor(Math.random() * pool.length)]
      playerStore.loadAlbum(pick)
      router.replace(`/album/${pick.id}`)
      playerStore.selectTrack(Math.floor(Math.random() * pick.songs.length))
      playerStore.play()
      playerStore.saveLastPlayed()
      screen.value = 'now'
      break
    }
    case 'about':
      screen.value = 'about'
      break
    case 'now':
      screen.value = 'now'
      break
  }
}

function onCenter() {
  poke()
  tick()
  switch (screen.value) {
    case 'settings':
      cycleSetting(settingRows.value[settingsIndex.value].id, 1)
      break
    case 'now':
      screen.value = 'tracks'
      scrollSelectedIntoView()
      break
    case 'coverflow': {
      const target = allAlbums.value[cfIndex.value]
      if (!target) break
      if (target.id !== album.value?.id) {
        playerStore.loadAlbum(target)
        router.replace(`/album/${target.id}`)
      }
      playerStore.selectTrack(0)
      playerStore.play()
      playerStore.saveLastPlayed()
      screen.value = 'now'
      break
    }
    case 'tracks':
      chooseTrack(listIndex.value)
      break
    case 'menu':
      activateMenuItem(menuItems.value[menuIndex.value].id)
      break
    case 'albums':
      openAlbumAt(albumsIndex.value)
      break
    case 'about':
      screen.value = 'menu'
      break
  }
}

function onMenu() {
  poke()
  tick()
  if (screen.value === 'menu') router.push('/')
  else screen.value = 'menu'
}

function moveSelection(dir: number) {
  poke()
  tick()
  if (screen.value === 'settings') {
    const n = settingRows.value.length
    settingsIndex.value = (settingsIndex.value + dir + n) % n
    return
  }
  if (screen.value === 'tracks') {
    listIndex.value = (listIndex.value + dir + songs.value.length) % songs.value.length
    scrollSelectedIntoView()
  } else if (screen.value === 'menu') {
    const n = menuItems.value.length
    menuIndex.value = (menuIndex.value + dir + n) % n
  } else if (screen.value === 'albums') {
    const n = allAlbums.value.length
    if (n > 0) albumsIndex.value = (albumsIndex.value + dir + n) % n
    scrollSelectedIntoView()
  } else if (screen.value === 'coverflow') {
    // Cover Flow clamps at both ends instead of wrapping.
    const n = allAlbums.value.length
    if (n > 0) cfIndex.value = Math.min(n - 1, Math.max(0, cfIndex.value + dir))
  }
}

function onPrev() {
  poke()
  if (screen.value === 'now') playerStore.previousTrack()
  else if (screen.value === 'settings') cycleSetting(settingRows.value[settingsIndex.value].id, -1)
  else moveSelection(-1)
}

function onNext() {
  poke()
  if (screen.value === 'now') playerStore.nextTrack()
  else if (screen.value === 'settings') cycleSetting(settingRows.value[settingsIndex.value].id, 1)
  else moveSelection(1)
}

function onPlayPause() {
  poke()
  tick()
  if (screen.value === 'tracks') {
    screen.value = 'now'
    return
  }
  playerStore.togglePlayPause()
}

// --- Ring drag = volume ---
const wheelRef = ref<HTMLElement | null>(null)
const adjustingVolume = ref(false)
let dragAngle: number | null = null
let dragTotal = 0
let dragStartVolume = 0
let volumeIdleTimer: ReturnType<typeof setTimeout> | null = null

function wheelCenter() {
  const rect = wheelRef.value!.getBoundingClientRect()
  return { cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2, r: rect.width / 2 }
}

let dragActive = false
let suppressWheelClick = false

function onWheelPointerDown(event: PointerEvent) {
  // A drag may start anywhere on the wheel except the center button
  // (which is click-only, like a real iPod). Previously any press that
  // landed on a zone button — MENU/prev/next/play, i.e. most natural
  // grab points — silently never started a drag, so the wheel felt
  // unscrollable. Now the press only becomes a drag once it moves past
  // a threshold; a stationary press still clicks the zone.
  if ((event.target as HTMLElement).closest('.wheel-center')) return
  const { cx, cy } = wheelCenter()
  dragAngle = angleFromCenter(event.clientX, event.clientY, cx, cy)
  dragTotal = 0
  dragActive = false
  dragStartVolume = playerStore.volume
}

function onWheelClickCapture(event: MouseEvent) {
  // The pointerup of a real drag is followed by a click on whatever zone
  // sits under the pointer — swallow that one click.
  if (!suppressWheelClick) return
  suppressWheelClick = false
  event.stopPropagation()
  event.preventDefault()
}

function onWheelPointerMove(event: PointerEvent) {
  if (dragAngle === null) return
  const { cx, cy } = wheelCenter()
  const angle = angleFromCenter(event.clientX, event.clientY, cx, cy)
  dragTotal += deltaAngle(dragAngle, angle)
  dragAngle = angle
  if (!dragActive) {
    // Ignore press jitter; only a deliberate rotation starts scrolling.
    if (Math.abs(dragTotal) < 10) return
    dragActive = true
  }
  if (screen.value !== 'now') {
    // In menus/lists the ring scrolls the selection, one step per ~28°.
    while (dragTotal >= 28) { moveSelection(1); dragTotal -= 28 }
    while (dragTotal <= -28) { moveSelection(-1); dragTotal += 28 }
    return
  }
  if (Math.abs(dragTotal) > 4) {
    adjustingVolume.value = true
    playerStore.setVolume(volumeFromDrag(dragStartVolume, dragTotal))
    if (volumeIdleTimer) clearTimeout(volumeIdleTimer)
    volumeIdleTimer = setTimeout(() => (adjustingVolume.value = false), 1200)
  }
}

function onWheelPointerUp() {
  if (dragActive) {
    suppressWheelClick = true
    // The click may occasionally not follow (release outside); do not
    // let the flag eat a later genuine click.
    setTimeout(() => (suppressWheelClick = false), 350)
  }
  dragAngle = null
  dragActive = false
}

// --- Mouse wheel over the iPod (desktop users reach for it first) ----
let wheelAccum = 0
function flashVolumeBar() {
  adjustingVolume.value = true
  if (volumeIdleTimer) clearTimeout(volumeIdleTimer)
  volumeIdleTimer = setTimeout(() => (adjustingVolume.value = false), 1200)
}
function onMouseWheel(event: WheelEvent) {
  const delta = Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX
  wheelAccum += delta
  if (screen.value === 'now') {
    // On Now Playing the wheel is the volume control, like the
    // click-wheel drag: up = louder, 5% per notch.
    while (wheelAccum <= -50) { playerStore.setVolume(playerStore.volume + 0.05); flashVolumeBar(); wheelAccum += 50 }
    while (wheelAccum >= 50) { playerStore.setVolume(playerStore.volume - 0.05); flashVolumeBar(); wheelAccum -= 50 }
    return
  }
  while (wheelAccum >= 50) { moveSelection(1); wheelAccum -= 50 }
  while (wheelAccum <= -50) { moveSelection(-1); wheelAccum += 50 }
}

// --- Drag across the Cover Flow covers -------------------------------
let cfDrag: { startX: number; lastX: number; moved: boolean } | null = null
let suppressCfClick = false

function onCfPointerDown(event: PointerEvent) {
  cfDrag = { startX: event.clientX, lastX: event.clientX, moved: false }
}
function onCfPointerMove(event: PointerEvent) {
  if (!cfDrag) return
  if (Math.abs(event.clientX - cfDrag.startX) > 6) cfDrag.moved = true
  // One album per 45px of horizontal travel.
  while (event.clientX - cfDrag.lastX <= -45) { moveSelection(1); cfDrag.lastX -= 45 }
  while (event.clientX - cfDrag.lastX >= 45) { moveSelection(-1); cfDrag.lastX += 45 }
}
function onCfPointerUp() {
  if (cfDrag?.moved) {
    suppressCfClick = true
    setTimeout(() => (suppressCfClick = false), 350)
  }
  cfDrag = null
}
function onCfClickCapture(event: MouseEvent) {
  if (!suppressCfClick) return
  suppressCfClick = false
  event.stopPropagation()
  event.preventDefault()
}
</script>

<style scoped>
.ipod-wrap {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 84px 12px 64px;
  box-sizing: border-box;
  background: radial-gradient(120% 90% at 50% 28%, #9d9d9d, #787878 55%, #5a5a5a);
}
.ipod {
  width: min(330px, 94vw);
  max-height: 100%;
  background: linear-gradient(165deg, #3b3b3f, #0a0a0b 55%, #000000);
  border-radius: 34px;
  padding: 18px 18px 22px;
  box-shadow: 0 30px 70px rgba(0, 0, 0, 0.7), inset 0 1px 0 rgba(255, 255, 255, 0.15);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 18px;
  box-sizing: border-box;
}
.ipod-screen {
  width: 100%;
  aspect-ratio: 4 / 3;
  background: linear-gradient(180deg, #f4f4f6, #dcdce0);
  border-radius: 6px;
  color: #16181d;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: inset 0 0 0 2px rgba(0, 0, 0, 0.55);
  font-family: -apple-system, 'Helvetica Neue', Arial, sans-serif;
}
.ipod-statusbar {
  position: relative;
  flex: none;
  display: flex;
  justify-content: flex-end;
  align-items: center;
  padding: 5px 9px;
  background: linear-gradient(180deg, #fdfdfd, #cfcfd4);
  border-bottom: 1px solid rgba(0, 0, 0, 0.18);
  font-size: 0.72rem;
  font-weight: 600;
  min-height: 15px;
  box-sizing: content-box;
}
/* Reference status bar: the title is centred, battery sits right. */
.ipod-status-title {
  position: absolute;
  left: 0;
  right: 0;
  text-align: center;
  pointer-events: none;
}
.ipod-status-icons {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #2f6db3;
}
.ipod-battery {
  width: 20px;
  height: 9px;
  border: 1px solid #57a047;
  border-radius: 2px;
  background: linear-gradient(90deg, #6fbf5a 75%, transparent 75%);
  display: inline-block;
}
.ipod-menu {
  flex: 1;
  display: flex;
  min-height: 0;
}
/* In-iPod Cover Flow: the classic white screen. */
.ipod-coverflow {
  height: 100%;
  background: #fff;
  color: #111;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ipod-cf-stage {
  position: relative;
  flex: 1;
  perspective: 520px;
  transform-style: preserve-3d;
  overflow: hidden;
}
.ipod-cf-item {
  position: absolute;
  left: 50%;
  top: 7%;
  width: 41%;
  aspect-ratio: 1;
  margin-left: -20.5%;
  transition: transform 0.32s ease, opacity 0.32s ease;
  cursor: pointer;
}
.ipod-cf-item img {
  width: 100%;
  aspect-ratio: 1;
  object-fit: cover;
  display: block;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25);
}
.ipod-cf-item .ipod-cf-reflection {
  height: 36%;
  aspect-ratio: auto;
  object-fit: cover;
  object-position: top;
  transform: scaleY(-1);
  margin-top: 3px;
  opacity: 0.45;
  box-shadow: none;
  -webkit-mask-image: linear-gradient(to top, rgba(0, 0, 0, 0.75), transparent 78%);
  mask-image: linear-gradient(to top, rgba(0, 0, 0, 0.75), transparent 78%);
}
.ipod-cf-caption {
  text-align: center;
  padding: 2px 8px 12px;
}
.ipod-cf-title {
  font-weight: 700;
  font-size: 0.95rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ipod-cf-year {
  color: #6d6d72;
  font-size: 0.8rem;
  margin-top: 2px;
}

.ipod-menu-list {
  flex: 0.95;
  padding: 4px 0;
  min-width: 0;
}
.ipod-menu-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 7px 10px;
  font-size: 0.9rem;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}
.ipod-menu-row.selected {
  background: linear-gradient(180deg, #57a7e8, #2b6cb0);
  color: #fff;
}
.ipod-menu-arrow {
  opacity: 0.55;
  font-weight: 400;
}
.ipod-menu-art {
  position: relative;
  flex: 1.05;
  min-width: 0;
  height: 100%;
  overflow: hidden;
}

/* Ken Burns preview stack: crossfade + slow drift, like
   ipod-classic-js's split-screen menu previews. */
.ipod-menu-art-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transition: opacity 0.9s ease;
}
.ipod-menu-art-img.active {
  opacity: 1;
  animation: ipod-kenburns 7s ease-out forwards;
}
@keyframes ipod-kenburns {
  from {
    transform: scale(1) translateX(0);
  }
  to {
    transform: scale(1.14) translateX(2.5%);
  }
}

.ipod-setting-value {
  color: #0a64d8;
  font-weight: 600;
  font-size: 0.82rem;
  margin-left: auto;
  padding-left: 10px;
  white-space: nowrap;
}
.ipod-list-row.selected .ipod-setting-value {
  color: #fff;
}
.ipod-about {
  flex: 1;
  padding: 16px 14px;
  overflow-y: auto;
}
.ipod-about-title {
  font-size: 1.05rem;
  font-weight: 700;
  margin-bottom: 8px;
}
.ipod-about-line {
  font-size: 0.82rem;
  color: #55585f;
  line-height: 1.5;
  margin-top: 4px;
  word-break: break-word;
}
.ipod-list-sub {
  margin-left: auto;
  color: inherit;
  opacity: 0.55;
  font-size: 0.74rem;
  flex: none;
}
.ipod-now {
  flex: 1;
  display: flex;
  gap: 12px;
  padding: 12px;
  min-height: 0;
}
.ipod-cover-wrap {
  flex: none;
  width: 44%;
}
.ipod-cover {
  width: 100%;
  aspect-ratio: 1;
  object-fit: cover;
  display: block;
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.35);
}
.ipod-cover-reflection {
  width: 100%;
  aspect-ratio: 1;
  object-fit: cover;
  display: block;
  transform: scaleY(-1);
  margin-top: 3px;
  opacity: 0.28;
  -webkit-mask-image: linear-gradient(to top, rgba(0, 0, 0, 0.8), transparent 45%);
  mask-image: linear-gradient(to top, rgba(0, 0, 0, 0.8), transparent 45%);
}
.ipod-meta {
  flex: 1;
  min-width: 0;
  padding-top: 4px;
  overflow: hidden;
}
.ipod-song {
  font-weight: 700;
  font-size: 0.92rem;
  line-height: 1.35;
  word-break: break-word;
}
.ipod-artist,
.ipod-album {
  color: #55585f;
  font-size: 0.82rem;
  margin-top: 3px;
  line-height: 1.35;
  word-break: break-word;
}
.ipod-trackno {
  color: #8a8d94;
  font-size: 0.72rem;
  margin-top: 10px;
}
.ipod-now.has-lyric { flex: none; }
.ipod-now.has-lyric .ipod-cover-wrap { width: 26%; }
.ipod-now.has-lyric .ipod-cover-reflection { display: none; }
.ipod-now.has-lyric .ipod-trackno { display: none; }
.ipod-now.has-lyric .ipod-album { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ipod-now.has-lyric .ipod-song {
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
/* The app loads no CSS reset, so <p> keeps its default 1em block
   margins inside the iPod screen — they silently inflate every
   stack (the Now Playing meta overflowed its row by ~30px).
   Zero them and re-assert the intended small gaps. */
.ipod-screen p { margin: 0; }
.ipod-meta .ipod-artist, .ipod-meta .ipod-album { margin-top: 3px; }
.ipod-meta .ipod-trackno { margin-top: 10px; }
.ipod-about .ipod-about-line { margin-top: 4px; }
.ipod-lyric .ipod-lyric-trans { margin-top: 2px; }
.ipod-lyric { text-align: center; padding: 0 16px 9px; margin-top: -3px; }
.ipod-lyric-text { font-size: 0.82rem; font-weight: 700; color: #1f2c4e; line-height: 1.4; }
.ipod-lyric-trans { font-size: 0.72rem; color: #6a768c; margin-top: 2px; line-height: 1.35; }

.ipod-list {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
}
.ipod-list-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  font-size: 0.82rem;
  cursor: pointer;
  white-space: nowrap;
}
.ipod-list-row.selected {
  background: linear-gradient(180deg, #4a90d9, #2f6db3);
  color: #fff;
}
.ipod-list-no {
  color: inherit;
  opacity: 0.6;
  width: 1.6em;
  text-align: right;
  flex: none;
}
.ipod-list-title {
  overflow: hidden;
  text-overflow: ellipsis;
}
.ipod-list-eq {
  margin-left: auto;
  color: #2f6db3;
}
.ipod-list-row.selected .ipod-list-eq {
  color: #fff;
}
.ipod-bottombar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px 9px;
  font-size: 0.7rem;
  color: #55585f;
}
.ipod-bar {
  flex: 1;
  height: 8px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.15);
  overflow: hidden;
}
.ipod-bar-fill {
  height: 100%;
  background: linear-gradient(180deg, #7db3e8, #2f6db3);
  transition: width 0.2s linear;
}
.ipod-bar-fill.volume {
  background: linear-gradient(180deg, #9a9aa0, #55585f);
}
.ipod-bar-mark {
  font-size: 0.9rem;
  color: #55585f;
}
.ipod-wheel {
  position: relative;
  flex: none;
  width: min(230px, 62vw);
  aspect-ratio: 1;
  border-radius: 50%;
  background: #35353b;
  box-shadow: inset 0 2px 6px rgba(255, 255, 255, 0.12), inset 0 -6px 14px rgba(0, 0, 0, 0.5), 0 6px 18px rgba(0, 0, 0, 0.45);
  touch-action: none;
}
.wheel-center {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 42%;
  height: 42%;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  border: none;
  background: radial-gradient(circle at 35% 30%, #4a4a51, #26262b 70%);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.5), inset 0 1px 0 rgba(255, 255, 255, 0.15);
  cursor: pointer;
}
.wheel-zone {
  position: absolute;
  background: transparent;
  border: none;
  color: rgba(255, 255, 255, 0.88);
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  cursor: pointer;
  padding: 10px;
}
.zone-menu {
  top: 4%;
  left: 50%;
  transform: translateX(-50%);
}
.zone-prev {
  left: 4%;
  top: 50%;
  transform: translateY(-50%);
  font-size: 0.9rem;
}
.zone-next {
  right: 4%;
  top: 50%;
  transform: translateY(-50%);
  font-size: 0.9rem;
}
.zone-play {
  bottom: 4%;
  left: 50%;
  transform: translateX(-50%);
  font-size: 0.8rem;
}
</style>

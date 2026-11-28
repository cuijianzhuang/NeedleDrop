<template>
  <div class="ipod-wrap">
    <div class="ipod">
      <!-- Screen -->
      <div class="ipod-screen">
        <div class="ipod-statusbar">
          <span class="ipod-status-title">Now Playing</span>
          <span class="ipod-status-icons">
            <span>{{ playerStore.isPlaying ? '▶' : '❚❚' }}</span>
            <span class="ipod-battery" aria-hidden="true"></span>
          </span>
        </div>

        <!-- Track list mode (center button toggles) -->
        <div v-if="showList" class="ipod-list">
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
        <div v-else class="ipod-now">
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

        <!-- Bottom bar: volume while adjusting, progress otherwise -->
        <div class="ipod-bottombar">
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
      >
        <button class="wheel-zone zone-menu" @click.stop="onMenu">MENU</button>
        <button class="wheel-zone zone-prev" @click.stop="onPrev" aria-label="Previous">⏮</button>
        <button class="wheel-zone zone-next" @click.stop="onNext" aria-label="Next">⏭</button>
        <button class="wheel-zone zone-play" @click.stop="onPlayPause" aria-label="Play/Pause">
          {{ playerStore.isPlaying ? '❚❚' : '▶' }}
        </button>
        <button class="wheel-center" @click.stop="onCenter" aria-label="Select"></button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { usePlayerStore } from '../store/playerStore'
import { useSiteStore } from '../store/siteStore'
import { PLAY_MODE_LABELS } from '../utils/libraryView'
import { angleFromCenter, deltaAngle, volumeFromDrag } from '../utils/ipodWheel'

const router = useRouter()
const playerStore = usePlayerStore()
const siteStore = useSiteStore()

const album = computed(() => playerStore.currentAlbum)
const songs = computed(() => album.value?.songs ?? [])
const currentSong = computed(() => playerStore.currentSong)

const wheelStyle = computed(() => {
  const color = siteStore.config.wheelColor
  return color ? { background: color } : {}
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

// --- Track list mode ---
const showList = ref(false)
const listIndex = ref(0)

watch(showList, (open) => {
  if (open) listIndex.value = Math.max(0, playerStore.currentTrackIndex)
})

function chooseTrack(idx: number) {
  playerStore.selectTrack(idx)
  playerStore.play()
  playerStore.saveLastPlayed()
  showList.value = false
}

function onCenter() {
  if (showList.value) chooseTrack(listIndex.value)
  else showList.value = true
}

function onMenu() {
  if (showList.value) showList.value = false
  else router.push('/')
}

function onPrev() {
  if (showList.value) {
    listIndex.value = (listIndex.value - 1 + songs.value.length) % songs.value.length
  } else {
    playerStore.previousTrack()
  }
}

function onNext() {
  if (showList.value) {
    listIndex.value = (listIndex.value + 1) % songs.value.length
  } else {
    playerStore.nextTrack()
  }
}

function onPlayPause() {
  if (showList.value) {
    showList.value = false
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

function onWheelPointerDown(event: PointerEvent) {
  // Zone/center buttons handle their own clicks; capturing the pointer on
  // the wheel would retarget their click events and swallow them.
  if ((event.target as HTMLElement).closest('button')) return
  const { cx, cy, r } = wheelCenter()
  const dist = Math.hypot(event.clientX - cx, event.clientY - cy)
  // Only the ring drags; the inner 42% is the center button / zones area.
  if (dist < r * 0.42) return
  dragAngle = angleFromCenter(event.clientX, event.clientY, cx, cy)
  dragTotal = 0
  dragStartVolume = playerStore.volume
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function onWheelPointerMove(event: PointerEvent) {
  if (dragAngle === null) return
  const { cx, cy } = wheelCenter()
  const angle = angleFromCenter(event.clientX, event.clientY, cx, cy)
  dragTotal += deltaAngle(dragAngle, angle)
  dragAngle = angle
  if (Math.abs(dragTotal) > 4) {
    adjustingVolume.value = true
    playerStore.setVolume(volumeFromDrag(dragStartVolume, dragTotal))
    if (volumeIdleTimer) clearTimeout(volumeIdleTimer)
    volumeIdleTimer = setTimeout(() => (adjustingVolume.value = false), 1200)
  }
}

function onWheelPointerUp() {
  dragAngle = null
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
}
.ipod {
  width: min(330px, 94vw);
  max-height: 100%;
  background: linear-gradient(160deg, #2c2c30, #101012 60%);
  border-radius: 28px;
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
  flex: none;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 5px 9px;
  background: linear-gradient(180deg, #fdfdfd, #cfcfd4);
  border-bottom: 1px solid rgba(0, 0, 0, 0.18);
  font-size: 0.72rem;
  font-weight: 600;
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

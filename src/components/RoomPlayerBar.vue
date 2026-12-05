<script setup lang="ts">
// Room bottom player bar (OPENMUSIC-REPLICA §3.7): 76px fixed bar with
// the hairline progress on its top edge. The NeedleDrop signature is
// the mini vinyl at the left — the record graphic with the cover as
// its label, spinning while the room plays. All controls go through
// the together intents; volume stays a local player setting.
import { computed, ref } from 'vue'
import { useTogetherStore } from '../store/togetherStore'
import { usePlayerStore } from '../store/playerStore'
import recordSvg from '../assets/record.svg'

const together = useTogetherStore()
const player = usePlayerStore()

const MODES = [
  { id: 'loop', label: '队列循环' },
  { id: 'stop', label: '播完停' },
  { id: 'single', label: '单曲循环' },
] as const

// The element's own duration can lag a beat behind the room's
// reported one right after a track change; prefer whichever is set.
const duration = computed(() => player.duration || together.playback?.durationSec || 0)

const progress = computed(() => {
  const d = duration.value
  if (!d || d <= 0) return 0
  return Math.min(1, Math.max(0, player.currentTime / d))
})

const lyricLine = computed(() => {
  const lines = player.lyricLines
  if (!lines.length) return ''
  let active = ''
  for (const line of lines) {
    if (line.time <= player.currentTime) active = line.text
    else break
  }
  return active
})

const modeLabel = computed(
  () => MODES.find((m) => m.id === together.playback?.mode)?.label ?? '队列循环',
)

function fmt(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

function onProgressClick(ev: MouseEvent): void {
  const el = ev.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0 || duration.value <= 0) return
  const ratio = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width))
  together.intentSeek(ratio * duration.value)
}

function cycleMode(): void {
  if (!together.isOwner) {
    together.toast('播放模式由房主设置')
    return
  }
  const cur = together.playback?.mode ?? 'loop'
  const idx = MODES.findIndex((m) => m.id === cur)
  const next = MODES[(idx + 1) % MODES.length]
  together.updateSettings({ mode: next.id })
}

const volumeBeforeMute = ref(0.8)
function onVolume(ev: Event): void {
  player.setVolume(Number((ev.target as HTMLInputElement).value) / 100)
}
function toggleMute(): void {
  if (player.volume > 0) {
    volumeBeforeMute.value = player.volume
    player.setVolume(0)
  } else {
    player.setVolume(volumeBeforeMute.value || 0.8)
  }
}
</script>

<template>
  <footer class="room-bar-player">
    <div class="rbp-progress" @click="onProgressClick">
      <div class="rbp-progress-fill" :style="{ width: `${progress * 100}%` }"></div>
    </div>
    <div class="rbp-inner">
      <div class="rbp-left">
        <div class="rbp-disc" :class="{ spinning: player.isPlaying }">
          <img class="rbp-disc-img" :src="recordSvg" alt="" />
          <img
            v-if="player.currentCoverSrc"
            class="rbp-disc-cover"
            :src="player.currentCoverSrc"
            alt=""
          />
        </div>
        <div class="rbp-meta">
          <p class="rbp-title">{{ player.currentSong?.title || '还没有在播的歌' }}</p>
          <p class="rbp-sub">
            <template v-if="together.currentItem">{{ together.currentItem.artist }}<template v-if="together.currentItem.requestedBy?.name"> · {{ together.currentItem.requestedBy.name }} 点的</template></template>
            <template v-else>{{ player.currentAlbum?.artist || '在队列里点一首开始' }}</template>
          </p>
        </div>
      </div>

      <div class="rbp-center">
        <p v-if="lyricLine" class="rbp-lyric">{{ lyricLine }}</p>
      </div>

      <div class="rbp-right">
        <span class="rbp-time">{{ fmt(player.currentTime) }}</span>
        <button class="rbp-btn" title="上一首" @click="together.intentPrev()">⏮</button>
        <button class="rbp-btn play" :title="player.isPlaying ? '暂停' : '播放'" @click="together.intentTogglePlay()">
          {{ player.isPlaying ? '❚❚' : '▶' }}
        </button>
        <button class="rbp-btn" title="下一首" @click="together.intentSkip()">⏭</button>
        <span class="rbp-time">{{ fmt(duration) }}</span>
        <button class="rbp-mode" @click="cycleMode">{{ modeLabel }}</button>
        <div class="rbp-volume">
          <button class="rbp-vol-icon" @click="toggleMute">{{ player.volume === 0 ? '🔇' : '🔊' }}</button>
          <input
            type="range"
            min="0"
            max="100"
            :value="Math.round(player.volume * 100)"
            @input="onVolume"
          />
        </div>
        <button class="rbp-btn" title="沉浸模式" @click="together.immersive = true">⛶</button>
        <span class="rbp-queue-count">队列 {{ together.queue.length }} 首</span>
      </div>
    </div>
  </footer>
</template>

<style scoped>
.room-bar-player {
  position: relative;
  flex: none;
  height: calc(76px + env(safe-area-inset-bottom, 0px));
  padding-bottom: env(safe-area-inset-bottom, 0px);
  box-sizing: border-box;
  background: rgba(17, 17, 20, 0.92);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border-top: 1px solid #2b2b33;
  z-index: 1100;
}
.rbp-progress {
  position: absolute;
  top: -1px;
  left: 0;
  right: 0;
  height: 10px;
  cursor: pointer;
}
.rbp-progress::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: rgba(255, 255, 255, 0.09);
}
.rbp-progress-fill {
  position: absolute;
  top: 0;
  left: 0;
  height: 2px;
  background: #e5484d;
  transition: width 0.4s linear;
}
.rbp-inner {
  max-width: 1680px;
  height: 76px;
  margin: 0 auto;
  padding: 0 16px;
  display: flex;
  align-items: center;
  gap: 16px;
  box-sizing: border-box;
}
.rbp-left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
}
.rbp-disc {
  position: relative;
  width: 48px;
  height: 48px;
  flex: none;
}
.rbp-disc-img {
  width: 100%;
  height: 100%;
  display: block;
}
.rbp-disc.spinning .rbp-disc-img,
.rbp-disc.spinning .rbp-disc-cover {
  animation: rbp-spin 24s linear infinite;
}
.rbp-disc-cover {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 22px;
  height: 22px;
  margin: -11px 0 0 -11px;
  border-radius: 50%;
  object-fit: cover;
}
@keyframes rbp-spin {
  to { transform: rotate(360deg); }
}
.rbp-meta {
  min-width: 0;
}
.rbp-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: #eceae5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rbp-sub {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: #a1a1aa;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rbp-center {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 18px;
}
.rbp-lyric {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  color: #f2f0eb;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: center;
}
.rbp-time {
  font-size: 11px;
  color: #a1a1aa;
  font-variant-numeric: tabular-nums;
  min-width: 30px;
  text-align: center;
}
.rbp-btn {
  background: none;
  border: none;
  color: #eceae5;
  font-size: 16px;
  cursor: pointer;
  padding: 6px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.rbp-btn.play {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  background: #e5484d;
  color: #fff;
  font-size: 15px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
}
.rbp-right {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 14px;
  min-width: 0;
}
.rbp-mode {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: rgba(236, 234, 229, 0.8);
  border-radius: 999px;
  padding: 4px 11px;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.rbp-volume {
  display: flex;
  align-items: center;
  gap: 6px;
}
.rbp-vol-icon {
  background: none;
  border: none;
  font-size: 14px;
  cursor: pointer;
  padding: 2px;
}
.rbp-volume input[type='range'] {
  width: 84px;
  accent-color: #e5484d;
}
.rbp-queue-count {
  font-size: 11.5px;
  color: #a1a1aa;
  white-space: nowrap;
}
@media (max-width: 767px) {
  .rbp-volume,
  .rbp-queue-count {
    display: none;
  }
  .rbp-inner {
    padding: 0 12px;
    gap: 10px;
  }
  .rbp-time {
    display: none;
  }
}
</style>

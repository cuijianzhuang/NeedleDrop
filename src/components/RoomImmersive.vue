<script setup lang="ts">
// Immersive mode (openmusic's 沉浸模式, NeedleDrop edition): a
// full-screen stage over the room — big spinning disc, large-type
// lyrics, full-width progress and the transport. Presentation only;
// the hidden AlbumPlayer engine keeps driving playback.
import { computed, onMounted, onUnmounted } from 'vue'
import { usePlayerStore } from '../store/playerStore'
import { useTogetherStore } from '../store/togetherStore'
import { useUserStore } from '../store/userStore'
import { roomSourceBadge } from '../services/togetherService'
import recordSvg from '../assets/record.svg'

const player = usePlayerStore()
const together = useTogetherStore()
const userStore = useUserStore()

const duration = computed(
  () => player.duration || together.playback?.durationSec || 0,
)
const progress = computed(() =>
  duration.value > 0 ? Math.min(1, player.currentTime / duration.value) : 0,
)
const ambientCover = computed(
  () => together.currentItem?.cover || player.currentCoverSrc || '',
)
const badge = computed(() =>
  together.currentItem ? roomSourceBadge(together.currentItem.ref) : '',
)

const activeIndex = computed(() => {
  const lines = player.lyricLines
  let idx = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= player.currentTime) idx = i
    else break
  }
  return idx
})
const lyricWindow = computed(() => {
  const lines = player.lyricLines
  if (!lines.length) return []
  const idx = Math.max(0, activeIndex.value)
  const out: Array<{ index: number; text: string; translation?: string; rel: number }> = []
  for (let rel = -2; rel <= 2; rel++) {
    const i = idx + rel
    if (i < 0 || i >= lines.length) continue
    out.push({ index: i, text: lines[i].text, translation: lines[i].translation, rel })
  }
  return out
})

function fmt(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function onProgressClick(e: MouseEvent): void {
  const el = e.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  if (!rect.width || !duration.value) return
  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
  together.intentSeek(ratio * duration.value)
}

function seekLine(index: number): void {
  const line = player.lyricLines[index]
  if (line) together.intentSeek(line.time)
}

const favorited = computed(() =>
  together.currentItem ? userStore.isFavorite(together.currentItem.ref) : false,
)
async function onFavorite(): Promise<void> {
  const item = together.currentItem
  if (!item) return
  const ok = await userStore.toggleFavorite({
    ref: item.ref,
    title: item.title,
    artist: item.artist,
    cover: item.cover,
  })
  if (!ok) userStore.openLogin()
}

function onVolume(e: Event): void {
  player.setVolume(Number((e.target as HTMLInputElement).value) / 100)
}

function close(): void {
  together.immersive = false
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') close()
}
onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="imm">
    <div
      class="imm-ambient"
      :style="ambientCover ? { backgroundImage: `url(&quot;${ambientCover}&quot;)` } : undefined"
    ></div>
    <button class="imm-exit" title="退出沉浸（Esc）" @click="close">⌄</button>

    <main class="imm-main">
      <div class="imm-disc" :class="{ spinning: player.isPlaying }">
        <img class="imm-disc-img" :src="recordSvg" alt="" />
        <img
          v-if="player.currentCoverSrc"
          class="imm-disc-cover"
          :src="player.currentCoverSrc"
          alt=""
        />
      </div>

      <div class="imm-side">
        <h2 class="imm-title">
          {{ together.currentItem?.title || player.currentSong?.title || '还没有在播的歌' }}
          <span v-if="badge" class="imm-badge">{{ badge }}</span>
        </h2>
        <p class="imm-sub">
          <template v-if="together.currentItem">
            {{ together.currentItem.artist }}
            <template v-if="together.currentItem.requestedBy?.name">
              · {{ together.currentItem.requestedBy.name }} 点的
            </template>
          </template>
          <template v-else>{{ player.currentAlbum?.artist || '' }}</template>
        </p>

        <div class="imm-lyrics">
          <template v-if="lyricWindow.length">
            <p
              v-for="line in lyricWindow"
              :key="line.index"
              class="imm-line"
              :class="{ active: line.rel === 0, far: Math.abs(line.rel) === 2 }"
              @click="seekLine(line.index)"
            >
              {{ line.text }}
              <span v-if="line.rel === 0 && line.translation" class="imm-trans">
                {{ line.translation }}
              </span>
            </p>
          </template>
          <p v-else class="imm-line dim">暂无歌词，安心听</p>
        </div>
      </div>
    </main>

    <footer class="imm-foot">
      <div class="imm-times">
        <span>{{ fmt(player.currentTime) }}</span>
        <span>{{ fmt(duration) }}</span>
      </div>
      <div class="imm-progress" @click="onProgressClick">
        <div class="imm-progress-fill" :style="{ width: `${progress * 100}%` }"></div>
        <div class="imm-knob" :style="{ left: `${progress * 100}%` }"></div>
      </div>
      <div class="imm-controls">
        <div class="imm-volume">
          <span>{{ player.volume === 0 ? '🔇' : '🔊' }}</span>
          <input
            type="range"
            min="0"
            max="100"
            :value="Math.round(player.volume * 100)"
            @input="onVolume"
          />
        </div>
        <button
          class="imm-btn"
          :class="{ on: favorited }"
          :title="favorited ? '取消收藏' : '收藏'"
          @click="onFavorite"
        >{{ favorited ? '♥' : '♡' }}</button>
        <button class="imm-btn" title="上一首" @click="together.intentPrev()">⏮</button>
        <button
          class="imm-btn play"
          :title="player.isPlaying ? '暂停' : '播放'"
          @click="together.intentTogglePlay()"
        >{{ player.isPlaying ? '❚❚' : '▶' }}</button>
        <button class="imm-btn" title="下一首" @click="together.intentSkip()">⏭</button>
        <span class="imm-queue">队列 {{ together.queue.length }} 首</span>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.imm {
  position: fixed;
  inset: 0;
  z-index: 1300;
  background: #09090b;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: imm-in 0.35s ease;
}
@keyframes imm-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
.imm-ambient {
  position: absolute;
  inset: 0;
  background-size: cover;
  background-position: center;
  filter: blur(80px) brightness(0.38) saturate(0.7);
  transform: scale(1.3);
  pointer-events: none;
}
.imm-exit {
  position: absolute;
  top: 16px;
  left: 18px;
  z-index: 2;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(20, 20, 24, 0.55);
  color: #eceae5;
  font-size: 19px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}
.imm-main {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: clamp(32px, 6vw, 96px);
  padding: 70px 40px 10px;
}
.imm-disc {
  position: relative;
  flex: none;
  width: min(380px, 38vw);
  aspect-ratio: 1;
}
.imm-disc-img {
  width: 100%;
  height: 100%;
  display: block;
}
.imm-disc.spinning .imm-disc-img,
.imm-disc.spinning .imm-disc-cover {
  animation: imm-spin 24s linear infinite;
}
@keyframes imm-spin {
  to { transform: rotate(360deg); }
}
.imm-disc-cover {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 55%;
  height: 55%;
  margin: -27.5% 0 0 -27.5%;
  border-radius: 50%;
  object-fit: cover;
}
.imm-side {
  min-width: 0;
  max-width: 560px;
  text-align: left;
}
.imm-title {
  margin: 0 0 10px;
  font-size: 31px;
  font-weight: 700;
  color: #fff;
  display: flex;
  align-items: center;
  gap: 10px;
}
.imm-badge {
  flex: none;
  font-size: 11px;
  font-weight: 600;
  color: #7ee2a0;
  border: 1px solid rgba(126, 226, 160, 0.5);
  border-radius: 5px;
  padding: 2px 6px;
}
.imm-sub {
  margin: 0 0 34px;
  font-size: 14.5px;
  color: rgba(236, 234, 229, 0.66);
}
.imm-lyrics {
  display: flex;
  flex-direction: column;
  gap: 15px;
}
.imm-line {
  margin: 0;
  font-size: 18px;
  color: rgba(236, 234, 229, 0.42);
  cursor: pointer;
  transition: color 0.25s ease, font-size 0.25s ease;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.imm-line.far { color: rgba(236, 234, 229, 0.22); }
.imm-line.active {
  font-size: 26px;
  font-weight: 700;
  color: #fff;
  cursor: pointer;
}
.imm-line.dim { cursor: default; }
.imm-trans {
  display: block;
  font-size: 14px;
  font-weight: 400;
  color: rgba(236, 234, 229, 0.55);
  margin-top: 5px;
}
.imm-foot {
  position: relative;
  padding: 8px clamp(20px, 4vw, 56px) calc(20px + env(safe-area-inset-bottom));
}
.imm-times {
  display: flex;
  justify-content: space-between;
  font-size: 12.5px;
  color: rgba(236, 234, 229, 0.6);
  margin-bottom: 7px;
  font-variant-numeric: tabular-nums;
}
.imm-progress {
  position: relative;
  height: 5px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.16);
  cursor: pointer;
}
.imm-progress-fill {
  height: 100%;
  border-radius: 3px;
  background: #eceae5;
}
.imm-knob {
  position: absolute;
  top: 50%;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: #fff;
  transform: translate(-50%, -50%);
  box-shadow: 0 1px 5px rgba(0, 0, 0, 0.5);
}
.imm-controls {
  margin-top: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 20px;
}
.imm-volume {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 14px;
}
.imm-volume input {
  width: 84px;
  accent-color: #e5484d;
}
.imm-btn {
  background: none;
  border: none;
  color: #eceae5;
  font-size: 19px;
  cursor: pointer;
  min-width: 40px;
  min-height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  border-radius: 50%;
}
.imm-btn:hover { background: rgba(255, 255, 255, 0.08); }
.imm-btn.on { color: #e5484d; }
.imm-btn.play {
  width: 58px;
  height: 58px;
  font-size: 21px;
  background: rgba(255, 255, 255, 0.1);
}
.imm-queue {
  font-size: 12.5px;
  color: rgba(236, 234, 229, 0.5);
}
@media (max-width: 767px) {
  .imm-main {
    flex-direction: column;
    gap: 26px;
    padding: 64px 22px 6px;
  }
  .imm-disc { width: min(230px, 62vw); }
  .imm-side { text-align: center; max-width: 100%; }
  .imm-title { font-size: 24px; justify-content: center; }
  .imm-line { font-size: 15.5px; text-align: center; }
  .imm-line.active { font-size: 21px; }
  .imm-volume { display: none; }
  .imm-controls { gap: 12px; }
}
</style>

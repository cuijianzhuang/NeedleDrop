<script setup lang="ts">
// Listen Together — the room panel. It reuses the player panel's
// shell position (right side, same top/width language as the
// tracks/lyrics panel) with two tabs for this batch: the shared
// queue and the member list with the owner's room settings.
// Queue rows borrow openmusic's row language: the current item is
// highlighted with a dancing equalizer, every row credits who
// requested it, and controllers get row-end actions.
import { computed, onBeforeUnmount, ref } from 'vue'
import { useTogetherStore } from '../store/togetherStore'

const together = useTogetherStore()

const nowTick = ref(Date.now())
const ticker = setInterval(() => {
  nowTick.value = Date.now()
}, 1000)
onBeforeUnmount(() => clearInterval(ticker))

const progressPct = computed(() => {
  void nowTick.value
  const p = together.playback
  if (!p?.durationSec) return 0
  return Math.min(100, (together.expectedPosition() / p.durationSec) * 100)
})

function fmt(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec)) return '--:--'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

const currentTimeText = computed(() => {
  void nowTick.value
  return fmt(together.expectedPosition())
})

// Drag reorder (owner only), mirroring the admin track drag.
const dragId = ref<string | null>(null)
function onDragStart(itemId: string): void {
  if (together.isOwner) dragId.value = itemId
}
function onDrop(toIndex: number): void {
  if (dragId.value) together.moveSong(dragId.value, toIndex)
  dragId.value = null
}

function canRemove(item: { requestedBy: { guestId: string } }): boolean {
  return together.isOwner || item.requestedBy.guestId === together.selfId
}
</script>

<template>
  <aside v-if="together.active && together.panelOpen" class="together-panel">
    <div class="tp-progress"><span :style="{ width: `${progressPct}%` }" /></div>
    <header class="tp-head">
      <div class="tp-title">
        <strong>{{ together.roomName }}</strong>
        <span class="tp-code">{{ together.code }}</span>
      </div>
      <button class="tp-close" aria-label="关闭面板" @click="together.panelOpen = false">×</button>
    </header>
    <nav class="tp-tabs">
      <button :class="{ active: together.panelTab === 'queue' }" @click="together.panelTab = 'queue'">
        队列 · {{ together.queue.length }}
      </button>
      <button :class="{ active: together.panelTab === 'members' }" @click="together.panelTab = 'members'">
        成员 · {{ together.onlineCount }}/{{ together.members.length }}
      </button>
    </nav>

    <section v-if="together.panelTab === 'queue'" class="tp-body">
      <p class="tp-now">
        <span v-if="together.currentItem">正在播放：{{ together.currentItem.title }}</span>
        <span v-else>房间空闲，点一首歌开始</span>
        <span v-if="together.playback?.durationSec" class="tp-time">
          {{ currentTimeText }} / {{ fmt(together.playback.durationSec) }}
        </span>
      </p>
      <ul class="tp-queue">
        <li
          v-for="(item, i) in together.queue"
          :key="item.id"
          class="tp-row"
          :class="{ current: item.id === together.playback?.itemId }"
          :draggable="together.isOwner"
          @dragstart="onDragStart(item.id)"
          @dragover.prevent
          @drop="onDrop(i)"
          @click="together.intentPlayItem(item.id)"
        >
          <span class="tp-idx">
            <span v-if="item.id === together.playback?.itemId" class="tp-eq" :class="{ paused: !together.playback?.isPlaying }">
              <i /><i /><i />
            </span>
            <span v-else>{{ i + 1 }}</span>
          </span>
          <img v-if="item.cover" :src="item.cover" alt="" class="tp-cover" />
          <span v-else class="tp-cover tp-cover-empty">♪</span>
          <span class="tp-song">
            <span class="tp-song-title">{{ item.title }}</span>
            <span class="tp-song-meta">{{ item.artist }} · {{ item.requestedBy.name }} 点的歌</span>
          </span>
          <span class="tp-dur">{{ fmt(item.durationSec) }}</span>
          <span class="tp-actions" @click.stop>
            <button
              v-if="together.isOwner && item.id !== together.playback?.itemId"
              title="置顶为下一首"
              @click="together.moveSong(item.id, (together.queue.findIndex(q => q.id === together.playback?.itemId) + 1))"
            >⚡</button>
            <button v-if="canRemove(item)" title="移除" @click="together.removeSong(item.id)">🗑</button>
          </span>
        </li>
      </ul>
      <p v-if="!together.queue.length" class="tp-empty">队列是空的，去搜索页或曲库里点歌吧</p>
    </section>

    <section v-else class="tp-body">
      <ul class="tp-members">
        <li v-for="m in together.members" :key="m.guestId" class="tp-member">
          <span class="tp-avatar" :class="{ offline: !m.online }">{{ (m.name || '客').slice(0, 1) }}</span>
          <span class="tp-member-name">
            {{ m.name }}
            <span v-if="m.guestId === together.selfId" class="tp-self">（我）</span>
          </span>
          <span v-if="m.role === 'owner'" class="tp-owner-badge">房主</span>
          <span class="tp-online" :class="{ on: m.online }">{{ m.online ? '在线' : '离线' }}</span>
        </li>
      </ul>

      <div v-if="together.isOwner" class="tp-settings">
        <h4>房间设置</h4>
        <label class="tp-switch">
          <span>成员可直接控制播放</span>
          <input
            type="checkbox"
            :checked="together.settings.allowGuestControl"
            @change="together.updateSettings({ allowGuestControl: ($event.target as HTMLInputElement).checked })"
          />
        </label>
        <label class="tp-switch">
          <span>仅房主点歌</span>
          <input
            type="checkbox"
            :checked="together.settings.ownerOnlyRequest"
            @change="together.updateSettings({ ownerOnlyRequest: ($event.target as HTMLInputElement).checked })"
          />
        </label>
        <div class="tp-mode">
          <span>播放模式</span>
          <div class="tp-mode-btns">
            <button :class="{ active: together.playback?.mode === 'loop' }" @click="together.updateSettings({ mode: 'loop' })">队列循环</button>
            <button :class="{ active: together.playback?.mode === 'stop' }" @click="together.updateSettings({ mode: 'stop' })">播完停</button>
            <button :class="{ active: together.playback?.mode === 'single' }" @click="together.updateSettings({ mode: 'single' })">单曲循环</button>
          </div>
        </div>
      </div>
    </section>
  </aside>
</template>

<style scoped>
.together-panel {
  position: fixed;
  top: 88px;
  right: 18px;
  width: min(400px, 92vw);
  max-height: calc(100vh - 206px);
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  background: linear-gradient(160deg, rgba(24, 23, 28, 0.92), rgba(12, 12, 15, 0.94));
  border: 1px solid rgba(255, 255, 255, 0.09);
  backdrop-filter: blur(18px);
  color: #eceae5;
  z-index: 1100;
  overflow: hidden;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.5);
}
.tp-progress {
  height: 2px;
  background: rgba(255, 255, 255, 0.08);
  flex: none;
}
.tp-progress span {
  display: block;
  height: 100%;
  background: #e5484d;
  transition: width 1s linear;
}
.tp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px 8px;
}
.tp-title { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.tp-title strong {
  font-size: 15px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tp-code {
  font-family: ui-monospace, monospace;
  color: #ff5a52;
  font-size: 12px;
  letter-spacing: 0.08em;
}
.tp-close {
  background: none;
  border: none;
  color: rgba(236, 234, 229, 0.6);
  font-size: 20px;
  cursor: pointer;
  line-height: 1;
  padding: 2px 4px;
}
.tp-tabs {
  display: flex;
  gap: 6px;
  padding: 0 16px 10px;
}
.tp-tabs button {
  flex: 1;
  padding: 6px 0;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(255, 255, 255, 0.04);
  color: rgba(236, 234, 229, 0.75);
  font-size: 13px;
  cursor: pointer;
}
.tp-tabs button.active {
  background: rgba(229, 72, 77, 0.18);
  border-color: rgba(229, 72, 77, 0.45);
  color: #fff;
}
.tp-body {
  overflow-y: auto;
  padding: 0 10px 12px;
}
.tp-now {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  margin: 2px 6px 10px;
  font-size: 12.5px;
  color: rgba(236, 234, 229, 0.65);
}
.tp-time { font-variant-numeric: tabular-nums; flex: none; }
.tp-queue, .tp-members { list-style: none; margin: 0; padding: 0; }
.tp-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 8px;
  border-radius: 10px;
  cursor: pointer;
}
.tp-row:hover { background: rgba(255, 255, 255, 0.05); }
.tp-row.current { background: rgba(229, 72, 77, 0.12); }
.tp-row.current .tp-song-title { color: #ff6b6f; }
.tp-idx {
  width: 18px;
  flex: none;
  text-align: center;
  font-size: 12px;
  color: rgba(236, 234, 229, 0.5);
  font-variant-numeric: tabular-nums;
}
.tp-eq { display: inline-flex; align-items: flex-end; gap: 1.5px; height: 12px; }
.tp-eq i {
  width: 3px;
  background: #e5484d;
  animation: eq-bounce 0.9s ease-in-out infinite;
}
.tp-eq i:nth-child(1) { height: 60%; animation-delay: 0s; }
.tp-eq i:nth-child(2) { height: 100%; animation-delay: 0.25s; }
.tp-eq i:nth-child(3) { height: 45%; animation-delay: 0.5s; }
.tp-eq.paused i { animation-play-state: paused; }
@keyframes eq-bounce {
  0%, 100% { transform: scaleY(0.5); }
  50% { transform: scaleY(1.15); }
}
.tp-cover {
  width: 40px;
  height: 40px;
  border-radius: 7px;
  object-fit: cover;
  flex: none;
  background: #26262c;
}
.tp-cover-empty {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.35);
  font-size: 17px;
}
.tp-song { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.tp-song-title {
  font-size: 13.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tp-song-meta {
  font-size: 11.5px;
  color: rgba(236, 234, 229, 0.5);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tp-dur {
  font-size: 11.5px;
  color: rgba(236, 234, 229, 0.45);
  font-variant-numeric: tabular-nums;
  flex: none;
}
.tp-actions { display: inline-flex; gap: 2px; flex: none; }
.tp-actions button {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 13px;
  padding: 4px;
  opacity: 0.75;
}
.tp-actions button:hover { opacity: 1; }
.tp-empty {
  margin: 18px 6px;
  font-size: 13px;
  color: rgba(236, 234, 229, 0.5);
  text-align: center;
}
.tp-member {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
}
.tp-avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: #3a3f4a;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: #fff;
  flex: none;
}
.tp-avatar.offline { opacity: 0.45; }
.tp-member-name { flex: 1; font-size: 13.5px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tp-self { color: rgba(236, 234, 229, 0.45); font-size: 12px; }
.tp-owner-badge {
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid rgba(240, 200, 90, 0.65);
  color: #f0c85a;
  font-size: 11px;
  flex: none;
}
.tp-online { font-size: 11.5px; color: rgba(236, 234, 229, 0.4); flex: none; }
.tp-online.on { color: #3ecf6e; }
.tp-settings {
  margin-top: 14px;
  padding: 12px 8px 4px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.tp-settings h4 { margin: 0 0 10px; font-size: 13px; color: rgba(236, 234, 229, 0.8); }
.tp-switch {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13px;
  padding: 6px 0;
  cursor: pointer;
}
.tp-mode { margin-top: 8px; font-size: 13px; }
.tp-mode-btns { display: flex; gap: 6px; margin-top: 7px; }
.tp-mode-btns button {
  flex: 1;
  padding: 5px 0;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.04);
  color: rgba(236, 234, 229, 0.75);
  font-size: 12px;
  cursor: pointer;
}
.tp-mode-btns button.active {
  background: rgba(229, 72, 77, 0.18);
  border-color: rgba(229, 72, 77, 0.45);
  color: #fff;
}
@media (max-width: 767px) {
  .together-panel {
    top: auto;
    bottom: 0;
    right: 0;
    width: 100vw;
    max-height: 62vh;
    border-radius: 16px 16px 0 0;
  }
}
</style>

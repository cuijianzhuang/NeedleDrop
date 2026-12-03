<script setup lang="ts">
// Middle column: the room queue (OPENMUSIC-REPLICA §3.4). Rows carry
// the current-item EQ, source badge, requester credit and the hover
// actions; clicking a row plays it through the room intents.
import { nextTick, watch } from 'vue'
import { useTogetherStore, type RoomQueueItem } from '../store/togetherStore'
import { roomSourceBadge } from '../services/togetherService'

const together = useTogetherStore()

function fmt(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec)) return ''
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

function canRemove(item: RoomQueueItem): boolean {
  return together.isOwner || item.requestedBy.guestId === together.selfId
}

function openRequest(): void {
  together.panelTab = 'queue'
  together.panelOpen = true
  // The legacy panel owns the request view in batch 1; its own
  // "+ 点歌" toggle sits in the panel header.
}

watch(
  () => together.playback?.itemId,
  async (id) => {
    if (!id) return
    await nextTick()
    document
      .querySelector(`[data-qid="${id}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  },
)
</script>

<template>
  <section class="room-panel rq">
    <header class="rp-head">
      <span class="rp-title">播放队列</span>
      <span class="rp-count">{{ together.queue.length }} 首</span>
      <span class="rp-spacer"></span>
      <button class="rp-add" @click="openRequest">+ 点歌</button>
    </header>
    <ul class="rq-list">
      <li
        v-for="(item, i) in together.queue"
        :key="item.id"
        class="rq-row"
        :data-qid="item.id"
        :class="{ current: item.id === together.playback?.itemId }"
        @click="together.intentPlayItem(item.id)"
      >
        <span class="rq-idx">
          <span
            v-if="item.id === together.playback?.itemId"
            class="rq-eq"
            :class="{ paused: !together.playback?.isPlaying }"
          ><i></i><i></i><i></i></span>
          <template v-else>{{ i + 1 }}</template>
        </span>
        <img v-if="item.cover" :src="item.cover" alt="" class="rq-cover" />
        <span v-else class="rq-cover rq-cover-empty">♪</span>
        <span class="rq-song">
          <span class="rq-song-title">{{ item.title }}</span>
          <span class="rq-song-meta">
            {{ item.artist || '未知歌手' }} · {{ item.requestedBy.name }} 点的
          </span>
        </span>
        <span v-if="roomSourceBadge(item.ref)" class="rq-badge">{{ roomSourceBadge(item.ref) }}</span>
        <span class="rq-dur">{{ fmt(item.durationSec) }}</span>
        <span class="rq-actions" @click.stop>
          <button
            v-if="together.isOwner && item.id !== together.playback?.itemId"
            title="置顶为下一首"
            @click="together.moveSong(item.id, (together.queue.findIndex((q) => q.id === together.playback?.itemId) + 1))"
          >⚡</button>
          <button v-if="canRemove(item)" title="移除" @click="together.removeSong(item.id)">🗑</button>
        </span>
      </li>
    </ul>
    <p v-if="!together.queue.length" class="rp-empty">队列是空的，点右上角「+ 点歌」加几首</p>
  </section>
</template>

<style scoped>
.room-panel {
  background: #18181d;
  border: 1px solid #2b2b33;
  border-radius: 16px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  text-align: left;
}
.rp-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 13px 16px 11px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}
.rp-title {
  font-size: 14px;
  font-weight: 700;
  color: #eceae5;
}
.rp-count {
  font-size: 11.5px;
  color: #a1a1aa;
}
.rp-spacer {
  flex: 1;
}
.rp-add {
  background: #e5484d;
  border: none;
  color: #fff;
  border-radius: 999px;
  padding: 5px 13px;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.rp-empty {
  margin: 0;
  padding: 26px 16px;
  text-align: center;
  font-size: 12.5px;
  color: #a1a1aa;
}
.rq-list {
  list-style: none;
  margin: 0;
  padding: 6px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
}
.rq-row {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 7px 9px;
  border-radius: 10px;
  cursor: pointer;
}
.rq-row:hover {
  background: #202026;
}
.rq-row.current {
  background: rgba(229, 72, 77, 0.08);
}
.rq-row.flash {
  animation: rq-flash 1.4s ease;
}
@keyframes rq-flash {
  0%, 60% { background: rgba(229, 72, 77, 0.28); }
}
.rq-idx {
  width: 20px;
  flex: none;
  text-align: center;
  font-size: 12px;
  color: #a1a1aa;
  font-variant-numeric: tabular-nums;
}
.rq-eq {
  display: inline-flex;
  align-items: flex-end;
  gap: 1.5px;
  height: 12px;
}
.rq-eq i {
  width: 3px;
  background: #e5484d;
  animation: rq-eq-bounce 0.7s ease-in-out infinite alternate;
}
.rq-eq i:nth-child(1) { height: 60%; animation-delay: 0s; }
.rq-eq i:nth-child(2) { height: 100%; animation-delay: 0.2s; }
.rq-eq i:nth-child(3) { height: 45%; animation-delay: 0.35s; }
.rq-eq.paused i {
  animation-play-state: paused;
}
@keyframes rq-eq-bounce {
  from { transform: scaleY(0.4); }
  to { transform: scaleY(1); }
}
.rq-cover {
  width: 44px;
  height: 44px;
  border-radius: 8px;
  object-fit: cover;
  flex: none;
  background: #202026;
}
.rq-cover-empty {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #a1a1aa;
  font-size: 17px;
}
.rq-song {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.rq-song-title {
  font-size: 13.5px;
  color: #eceae5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rq-row.current .rq-song-title {
  color: #ff6b62;
  font-weight: 600;
}
.rq-song-meta {
  font-size: 11.5px;
  color: #a1a1aa;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rq-badge {
  flex: none;
  font-size: 10px;
  color: rgba(236, 234, 229, 0.75);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 5px;
  padding: 1px 5px;
}
.rq-dur {
  flex: none;
  font-size: 11.5px;
  color: #a1a1aa;
  font-variant-numeric: tabular-nums;
}
.rq-actions {
  flex: none;
  display: inline-flex;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.rq-row:hover .rq-actions {
  opacity: 1;
}
.rq-actions button {
  background: none;
  border: none;
  font-size: 13px;
  cursor: pointer;
  padding: 4px;
  opacity: 0.85;
}
@media (hover: none) {
  .rq-actions {
    opacity: 0.75;
  }
}
</style>

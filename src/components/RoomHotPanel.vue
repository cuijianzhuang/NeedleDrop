<script setup lang="ts">
// Left column: hot songs (OPENMUSIC-REPLICA §3.3) with the two tabs —
// the NetEase chart (playlist 3778678, top 30) and this room's own
// chart (server-counted hotSongs). Clicking a row requests the song.
import { onMounted, ref } from 'vue'
import { useTogetherStore } from '../store/togetherStore'
import { neteaseApi, type NeteaseSongItem } from '../services/neteaseService'
import { fetchPlatformHot, type PlatformHotSong } from '../services/togetherService'

const together = useTogetherStore()
const tab = ref<'netease' | 'platform' | 'room'>('netease')
const chart = ref<NeteaseSongItem[]>([])
const chartState = ref<'idle' | 'loading' | 'ok' | 'failed'>('idle')

async function loadChart(): Promise<void> {
  if (chartState.value === 'loading' || chartState.value === 'ok') return
  chartState.value = 'loading'
  try {
    const data = await neteaseApi.playlist(3778678)
    chart.value = (data.songs ?? []).slice(0, 30)
    chartState.value = 'ok'
  } catch {
    chartState.value = 'failed'
  }
}

const platform = ref<PlatformHotSong[]>([])
const platformState = ref<'idle' | 'loading' | 'ok' | 'failed'>('idle')

async function loadPlatform(): Promise<void> {
  if (platformState.value === 'loading' || platformState.value === 'ok') return
  platformState.value = 'loading'
  platform.value = await fetchPlatformHot()
  platformState.value = platform.value.length ? 'ok' : 'failed'
}

function setTab(next: 'netease' | 'platform' | 'room'): void {
  tab.value = next
  if (next === 'netease') void loadChart()
  if (next === 'platform') void loadPlatform()
}

function addPlatform(song: PlatformHotSong): void {
  together.addSongs([
    { ref: song.ref, title: song.title, artist: song.artist, cover: song.cover },
  ])
}

function addNetease(song: NeteaseSongItem): void {
  together.addSongs([
    {
      ref: `netease:${song.id}`,
      title: song.name,
      artist: song.artists,
      cover: song.cover,
      durationSec: song.duration,
    },
  ])
}

function reAdd(song: { ref: string; title: string; artist: string }): void {
  together.addSongs([{ ref: song.ref, title: song.title, artist: song.artist }])
}

onMounted(() => void loadChart())
</script>

<template>
  <section class="room-panel rh-panel">
    <header class="rp-head">
      <span class="rp-title">热歌榜</span>
      <span class="rp-spacer"></span>
      <div class="rh-tabs">
        <button :class="{ on: tab === 'netease' }" @click="setTab('netease')">网易热榜</button>
        <button :class="{ on: tab === 'platform' }" @click="setTab('platform')">平台热榜</button>
        <button :class="{ on: tab === 'room' }" @click="setTab('room')">本房间</button>
      </div>
    </header>

    <template v-if="tab === 'platform'">
      <ul class="rh-list">
        <li
          v-for="(song, i) in platform"
          :key="song.ref"
          class="rh-row"
          @click="addPlatform(song)"
        >
          <span class="rh-rank" :class="{ top: i < 3 }">{{ i + 1 }}</span>
          <img v-if="song.cover" :src="song.cover" alt="" class="rh-cover" />
          <span v-else class="rh-cover rh-cover-empty">♪</span>
          <span class="rh-song">
            <span class="rh-song-title">{{ song.title }}</span>
            <span class="rh-song-meta">{{ song.artist }}</span>
          </span>
          <span class="rh-count">点过 {{ song.count }} 次</span>
          <span class="rh-add">点歌</span>
        </li>
      </ul>
      <p v-if="platformState === 'loading'" class="rp-empty">平台热榜加载中…</p>
      <p v-else-if="platformState === 'failed'" class="rp-empty">还没有跨房间的点歌记录</p>
    </template>

    <template v-if="tab === 'netease'">
      <ul class="rh-list">
        <li
          v-for="(song, i) in chart"
          :key="song.id"
          class="rh-row"
          @click="addNetease(song)"
        >
          <span class="rh-rank" :class="{ top: i < 3 }">{{ i + 1 }}</span>
          <img v-if="song.cover" :src="song.cover" alt="" class="rh-cover" />
          <span v-else class="rh-cover rh-cover-empty">♪</span>
          <span class="rh-song">
            <span class="rh-song-title">{{ song.name }}</span>
            <span class="rh-song-meta">{{ song.artists }}</span>
          </span>
          <span class="rh-add">点歌</span>
        </li>
      </ul>
      <p v-if="chartState === 'loading'" class="rp-empty">热榜加载中…</p>
      <p v-else-if="chartState === 'failed'" class="rp-empty">热榜暂时加载失败</p>
      <p v-else-if="chartState === 'ok' && !chart.length" class="rp-empty">热榜是空的</p>
    </template>

    <template v-if="tab === 'room'">
      <ul class="rh-list">
        <li
          v-for="(song, i) in together.hotSongs"
          :key="song.ref"
          class="rh-row"
          @click="reAdd(song)"
        >
          <span class="rh-rank" :class="{ top: i < 3 }">{{ i + 1 }}</span>
          <span class="rh-song">
            <span class="rh-song-title">{{ song.title }}</span>
            <span class="rh-song-meta">{{ song.artist || '未知歌手' }}</span>
          </span>
          <span class="rh-count-n">点过 {{ song.count }} 次</span>
          <span class="rh-add">点歌</span>
        </li>
      </ul>
      <p v-if="!together.hotSongs.length" class="rp-empty">
        还没有热门歌曲，点过的歌会在这里排行
      </p>
    </template>
  </section>
</template>

<style scoped>
.room-panel {
  background: rgba(24, 24, 29, 0.86);
  backdrop-filter: blur(14px);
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
.rp-spacer {
  flex: 1;
}
.rp-empty {
  margin: 0;
  padding: 26px 16px;
  text-align: center;
  font-size: 12.5px;
  color: #a1a1aa;
}
.rh-tabs {
  display: flex;
  background: rgba(255, 255, 255, 0.05);
  border-radius: 999px;
  padding: 2px;
}
.rh-tabs button {
  background: none;
  border: none;
  color: #a1a1aa;
  font-size: 11.5px;
  padding: 4px 11px;
  border-radius: 999px;
  cursor: pointer;
}
.rh-tabs button.on {
  background: rgba(229, 72, 77, 0.85);
  color: #fff;
}
.rh-list {
  list-style: none;
  margin: 0;
  padding: 6px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
}
.rh-row {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 7px 9px;
  border-radius: 10px;
  cursor: pointer;
}
.rh-row:hover {
  background: #202026;
}
.rh-rank {
  width: 20px;
  flex: none;
  text-align: center;
  font-size: 13px;
  font-weight: 700;
  color: #a1a1aa;
  font-variant-numeric: tabular-nums;
}
.rh-rank.top {
  color: #ff5a52;
}
.rh-cover {
  width: 40px;
  height: 40px;
  border-radius: 8px;
  object-fit: cover;
  flex: none;
  background: #202026;
}
.rh-cover-empty {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #a1a1aa;
  font-size: 15px;
}
.rh-song {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.rh-song-title {
  font-size: 13.5px;
  color: #eceae5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rh-song-meta {
  font-size: 11.5px;
  color: #a1a1aa;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rh-count-n {
  flex: none;
  font-size: 11px;
  color: #a1a1aa;
}
.rh-count {
  flex: none;
  font-size: 10.5px;
  color: rgba(236, 234, 229, 0.42);
}
.rh-add {
  flex: none;
  font-size: 11.5px;
  color: #ff6b62;
  border: 1px solid rgba(229, 72, 77, 0.45);
  border-radius: 999px;
  padding: 3px 10px;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.rh-row:hover .rh-add {
  opacity: 1;
}
@media (hover: none) {
  .rh-add {
    opacity: 1;
  }
}
</style>

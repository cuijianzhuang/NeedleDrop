<script setup lang="ts">
// Left column: hot songs (OPENMUSIC-REPLICA §3.3). Batch 1 carries
// the room's own chart (server-counted hotSongs); the NetEase chart
// tab joins in batch 2. Clicking a row requests the song again.
import { useTogetherStore } from '../store/togetherStore'

const together = useTogetherStore()

function reAdd(song: { ref: string; title: string; artist: string }): void {
  together.addSongs([{ ref: song.ref, title: song.title, artist: song.artist }])
}
</script>

<template>
  <section class="room-panel rh-panel">
    <header class="rp-head">
      <span class="rp-title">热歌榜</span>
      <span class="rp-count">本房间热门</span>
    </header>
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
.rp-empty {
  margin: 0;
  padding: 26px 16px;
  text-align: center;
  font-size: 12.5px;
  color: #a1a1aa;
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
  padding: 8px 9px;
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

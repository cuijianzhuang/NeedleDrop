<script setup lang="ts">
// Middle column (OPENMUSIC-REPLICA §3.4): an always-visible search
// zone (sources / types / shortcut chips) over a body that switches
// between the queue, search results and the local play history —
// searching replaces the queue in the same scroll area, like the
// reference. All adds go through the room's addSongs.
import { computed, nextTick, ref, watch } from 'vue'
import { useTogetherStore, type RoomQueueItem } from '../store/togetherStore'
import { useUserStore } from '../store/userStore'
import { useLibraryStore } from '../store/libraryStore'
import { useSiteStore } from '../store/siteStore'
import { loadRecentPlays, roomSourceBadge, type RecentPlay } from '../services/togetherService'
import {
  neteaseApi,
  parseNeteaseLink,
  type NeteaseSongItem,
} from '../services/neteaseService'
import {
  sourceApi,
  SOURCE_LABELS,
  SOURCE_SERVERS,
  type SourceServer,
  type SourceSongItem,
} from '../services/sourceService'

const together = useTogetherStore()
const userStore = useUserStore()
const libraryStore = useLibraryStore()
const siteStore = useSiteStore()

interface PickSong {
  ref: string
  title: string
  artist: string
  album?: string
  cover?: string
  durationSec?: number | null
}
interface PickCollection {
  key: string
  title: string
  sub: string
  cover?: string
  open: () => Promise<void>
}

type SourceId = 'netease' | 'library' | SourceServer

const query = ref('')
const inputRef = ref<HTMLInputElement | null>(null)
const source = ref<SourceId>('netease')
const searchType = ref<'songs' | 'playlists'>('songs')
const searching = ref(false)
const searchError = ref('')
const songResults = ref<PickSong[]>([])
const collectionResults = ref<PickCollection[]>([])
const expanded = ref<{ title: string; songs: PickSong[] } | null>(null)
const addedRefs = ref<Set<string>>(new Set())

// In-queue filter: rows hide with v-show so playback indices and
// row actions keep referring to the real queue positions.
const filterOpen = ref(false)
const queueFilter = ref('')
function toggleFilter(): void {
  filterOpen.value = !filterOpen.value
  if (!filterOpen.value) queueFilter.value = ''
}
function queueMatches(item: { title: string; artist: string }): boolean {
  const q = queueFilter.value.trim().toLowerCase()
  if (!q) return true
  return item.title.toLowerCase().includes(q) || (item.artist || '').toLowerCase().includes(q)
}
const queueFilterEmpty = computed(
  () =>
    !!queueFilter.value.trim() &&
    !together.queue.some((item) => queueMatches(item)),
)
const history = ref<RecentPlay[]>([])

const metingReady = computed(() => !!siteStore.config.metingApiUrl)
const sources = computed<Array<{ id: SourceId; label: string }>>(() => [
  { id: 'netease', label: '网易云' },
  ...(metingReady.value
    ? SOURCE_SERVERS.map((s) => ({ id: s as SourceId, label: SOURCE_LABELS[s] }))
    : []),
  { id: 'library', label: '曲库' },
])

function fmt(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec)) return ''
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

function canRemove(item: RoomQueueItem): boolean {
  return together.isOwner || item.requestedBy.guestId === together.selfId
}

function addPick(song: PickSong): void {
  together.addSongs([
    {
      ref: song.ref,
      title: song.title,
      artist: song.artist,
      cover: song.cover,
      durationSec: song.durationSec ?? null,
    },
  ])
  addedRefs.value = new Set(addedRefs.value).add(song.ref)
}

function neSong(song: NeteaseSongItem): PickSong {
  return {
    ref: `netease:${song.id}`,
    title: song.name,
    artist: song.artists,
    album: song.album,
    cover: song.cover,
    durationSec: song.duration,
  }
}

function srcSong(server: SourceServer, song: SourceSongItem): PickSong {
  return {
    ref: `${server}:${song.id}`,
    title: song.name,
    artist: song.artists,
    cover: song.cover,
    durationSec: song.duration,
  }
}

async function openNeteaseCollection(kind: 'album' | 'playlist', id: number): Promise<void> {
  const data = kind === 'album' ? await neteaseApi.album(id) : await neteaseApi.playlist(id)
  expanded.value = { title: data.name, songs: (data.songs ?? []).map(neSong) }
}

async function runSearch(): Promise<void> {
  const kw = query.value.trim()
  if (!kw) {
    together.queueView = 'queue'
    return
  }
  together.queueView = 'search'
  expanded.value = null
  songResults.value = []
  collectionResults.value = []
  searchError.value = ''

  // A pasted NetEase link wins over keyword search on any source tab.
  if (source.value !== 'library') {
    const link = parseNeteaseLink(kw)
    if (link) {
      searching.value = true
      try {
        await openNeteaseCollection(link.kind, link.id)
      } catch {
        searchError.value = '链接解析失败，换个关键词试试'
      } finally {
        searching.value = false
      }
      return
    }
  }

  searching.value = true
  try {
    if (source.value === 'library') {
      const needle = kw.toLowerCase()
      collectionResults.value = libraryStore.albums
        .filter(
          (a) =>
            a.title.toLowerCase().includes(needle) || a.artist.toLowerCase().includes(needle),
        )
        .map((a) => ({
          key: `lib-${a.id}`,
          title: a.title,
          sub: `${a.artist} · ${a.songs.length} 首`,
          cover: a.coverSrc,
          open: async () => {
            expanded.value = {
              title: a.title,
              songs: a.songs.map((s) => ({
                ref: `library:${a.id}:${s.track}`,
                title: s.title,
                artist: a.artist,
                cover: s.coverSrc || a.coverSrc,
              })),
            }
          },
        }))
    } else if (source.value === 'netease') {
      if (searchType.value === 'songs') {
        const data = await neteaseApi.searchSongs(kw)
        songResults.value = (data.songs ?? []).map(neSong)
      } else {
        const data = await neteaseApi.searchPlaylists(kw)
        collectionResults.value = (data.playlists ?? []).map((c) => ({
          key: `ne-${c.id}`,
          title: c.name,
          sub: `${c.artist || ''} · ${c.trackCount ?? 0} 首`,
          cover: c.cover,
          open: () => openNeteaseCollection('playlist', c.id),
        }))
      }
    } else {
      const server = source.value
      if (searchType.value === 'songs') {
        const data = await sourceApi.searchSongs(server, kw)
        songResults.value = (data.songs ?? []).map((s) => srcSong(server, s))
      } else {
        const data = await sourceApi.searchPlaylists(server, kw)
        collectionResults.value = (data.playlists ?? []).map((c) => ({
          key: `${server}-${c.id}`,
          title: c.name,
          sub: `${c.artist || ''} · ${c.trackCount ?? 0} 首`,
          cover: c.cover,
          open: async () => {
            const full = await sourceApi.playlist(server, String(c.id))
            expanded.value = {
              title: full.name,
              songs: (full.songs ?? []).map((s) => srcSong(server, s)),
            }
          },
        }))
      }
    }
  } catch {
    searchError.value = '搜索失败，稍后再试'
  } finally {
    searching.value = false
  }
}

function setSource(next: SourceId): void {
  source.value = next
  if (together.queueView === 'search' && query.value.trim()) void runSearch()
}

function setType(next: 'songs' | 'playlists'): void {
  searchType.value = next
  if (together.queueView === 'search' && query.value.trim()) void runSearch()
}

function openFavorites(): void {
  together.queueView = 'favorites'
  void userStore.fetchFavorites()
}

async function onFavorite(item: { ref: string; title: string; artist: string; cover: string }): Promise<void> {
  const ok = await userStore.toggleFavorite(item)
  if (!ok) userStore.openLogin()
}

function openHistory(): void {
  history.value = loadRecentPlays()
  together.queueView = 'history'
}

function flashHot(): void {
  const el = document.querySelector('.col-hot')
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  el.classList.remove('flash-panel')
  void (el as HTMLElement).offsetWidth
  el.classList.add('flash-panel')
}

function importHint(): void {
  if (source.value === 'library') source.value = 'netease'
  together.queueView = 'search'
  together.toast('把网易云歌单 / 专辑链接粘贴到搜索框，回车即可导入')
  void nextTick(() => inputRef.value?.focus())
}

watch(
  () => together.queueView,
  (view) => {
    if (view === 'search') void nextTick(() => inputRef.value?.focus())
    if (view === 'history') history.value = loadRecentPlays()
  },
)

watch(
  () => together.playback?.itemId,
  async (id) => {
    if (!id || together.queueView !== 'queue') return
    await nextTick()
    document
      .querySelector(`[data-qid="${id}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  },
)
</script>

<template>
  <section class="room-panel rq">
    <div class="rq-zone">
      <div class="rq-search-box">
        <span class="rq-search-icon">🔍</span>
        <input
          ref="inputRef"
          v-model="query"
          placeholder="搜歌曲、歌单，或粘贴链接"
          @keyup.enter="runSearch"
        />
        <button
          v-if="together.queueView !== 'queue'"
          class="rq-back"
          @click="together.queueView = 'queue'"
        >← 队列</button>
        <button class="rq-go" @click="runSearch">搜索</button>
      </div>
      <div class="rq-tabs-row">
        <div class="rq-tabs">
          <button
            v-for="s in sources"
            :key="s.id"
            :class="{ on: source === s.id }"
            @click="setSource(s.id)"
          >{{ s.label }}</button>
        </div>
        <div v-if="source !== 'library'" class="rq-tabs">
          <button :class="{ on: searchType === 'songs' }" @click="setType('songs')">歌曲</button>
          <button :class="{ on: searchType === 'playlists' }" @click="setType('playlists')">歌单</button>
        </div>
      </div>
      <div class="rq-chips">
        <button @click="openHistory">播放历史</button>
        <button @click="flashHot">热榜歌单</button>
        <button @click="openFavorites">我的收藏</button>
        <button @click="importHint">导入歌单</button>
      </div>
    </div>

    <!-- search results -->
    <template v-if="together.queueView === 'search'">
      <div v-if="expanded" class="rq-expanded-head">
        <button class="rq-back" @click="expanded = null">← 返回</button>
        <span class="rq-expanded-title">{{ expanded.title }}</span>
        <span class="rq-count">{{ expanded.songs.length }} 首</span>
      </div>
      <ul class="rq-list">
        <template v-if="expanded">
          <li v-for="song in expanded.songs" :key="song.ref" class="rq-row static">
            <img v-if="song.cover" :src="song.cover" alt="" class="rq-cover" />
            <span v-else class="rq-cover rq-cover-empty">♪</span>
            <span class="rq-song">
              <span class="rq-song-title">{{ song.title }}</span>
              <span class="rq-song-meta">{{ song.artist }}</span>
            </span>
            <span class="rq-dur">{{ fmt(song.durationSec) }}</span>
            <button
              class="rq-add-btn"
              :disabled="addedRefs.has(song.ref)"
              @click="addPick(song)"
            >{{ addedRefs.has(song.ref) ? '已点' : '点歌' }}</button>
          </li>
        </template>
        <template v-else>
          <li
            v-for="c in collectionResults"
            :key="c.key"
            class="rq-row"
            @click="c.open()"
          >
            <img v-if="c.cover" :src="c.cover" alt="" class="rq-cover" />
            <span v-else class="rq-cover rq-cover-empty">♪</span>
            <span class="rq-song">
              <span class="rq-song-title">{{ c.title }}</span>
              <span class="rq-song-meta">{{ c.sub }}</span>
            </span>
            <span class="rq-dur">▸</span>
          </li>
          <li v-for="song in songResults" :key="song.ref" class="rq-row static">
            <img v-if="song.cover" :src="song.cover" alt="" class="rq-cover" />
            <span v-else class="rq-cover rq-cover-empty">♪</span>
            <span class="rq-song">
              <span class="rq-song-title">{{ song.title }}</span>
              <span class="rq-song-meta">{{ song.artist }}<template v-if="song.album"> · {{ song.album }}</template></span>
            </span>
            <span class="rq-dur">{{ fmt(song.durationSec) }}</span>
            <button
              class="rq-add-btn"
              :disabled="addedRefs.has(song.ref)"
              @click="addPick(song)"
            >{{ addedRefs.has(song.ref) ? '已点' : '点歌' }}</button>
          </li>
        </template>
      </ul>
      <p v-if="searching" class="rp-empty">搜索中…</p>
      <p v-else-if="searchError" class="rp-empty">{{ searchError }}</p>
      <p
        v-else-if="!expanded && !songResults.length && !collectionResults.length"
        class="rp-empty"
      >没有结果，换个关键词试试</p>
    </template>

    <!-- local play history -->
    <template v-else-if="together.queueView === 'history'">
      <ul class="rq-list">
        <li v-for="song in history" :key="song.ref" class="rq-row static">
          <img v-if="song.cover" :src="song.cover" alt="" class="rq-cover" />
          <span v-else class="rq-cover rq-cover-empty">♪</span>
          <span class="rq-song">
            <span class="rq-song-title">{{ song.title }}</span>
            <span class="rq-song-meta">{{ song.artist || '未知歌手' }}</span>
          </span>
          <button
            class="rq-add-btn"
            :disabled="addedRefs.has(song.ref)"
            @click="addPick(song)"
          >{{ addedRefs.has(song.ref) ? '已点' : '点歌' }}</button>
        </li>
      </ul>
      <p v-if="!history.length" class="rp-empty">还没有播放历史，在房间里点过的歌会记在这里</p>
    </template>

    <!-- my favorites (account batch 4) -->
    <template v-else-if="together.queueView === 'favorites'">
      <header class="rp-head">
        <span class="rp-title">我的收藏</span>
        <span class="rp-count">{{ userStore.favorites.length }} 首</span>
      </header>
      <template v-if="!userStore.user">
        <p class="rp-empty">登录后收藏会跟着账号走，在任何设备都能点</p>
        <p class="rp-empty"><button class="rq-login-link" @click="userStore.openLogin()">去登录</button></p>
      </template>
      <ul v-else class="rq-list">
        <li v-for="song in userStore.favorites" :key="song.ref" class="rq-row static">
          <img v-if="song.cover" :src="song.cover" alt="" class="rq-cover" />
          <span v-else class="rq-cover rq-cover-empty">♪</span>
          <span class="rq-song">
            <span class="rq-song-title">{{ song.title }}</span>
            <span class="rq-song-meta">{{ song.artist || '未知歌手' }}</span>
          </span>
          <button
            class="rq-add-btn"
            :disabled="addedRefs.has(song.ref)"
            @click="addPick(song)"
          >{{ addedRefs.has(song.ref) ? '已点' : '点歌' }}</button>
        </li>
      </ul>
      <p v-if="userStore.user && !userStore.favorites.length" class="rp-empty">还没有收藏，在队列或播放页点 ♡ 就会存到这里</p>
    </template>

    <!-- the queue itself -->
    <template v-else>
      <header class="rp-head">
        <span class="rp-title">播放队列</span>
        <span class="rp-count">{{ together.queue.length }} 首</span>
        <span class="rp-spacer"></span>
        <input
          v-if="filterOpen"
          v-model="queueFilter"
          class="rq-filter-input"
          placeholder="筛选歌名/歌手…"
        />
        <button class="rq-filter-btn" title="筛选队列" @click="toggleFilter">🔍</button>
      </header>
      <p v-if="queueFilterEmpty" class="rp-empty">队列里没有匹配「{{ queueFilter }}」的歌</p>
      <ul class="rq-list">
        <li
          v-for="(item, i) in together.queue"
          v-show="queueMatches(item)"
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
              class="rq-fav"
              :class="{ on: userStore.isFavorite(item.ref) }"
              :title="userStore.isFavorite(item.ref) ? '取消收藏' : '收藏'"
              @click="onFavorite(item)"
            >{{ userStore.isFavorite(item.ref) ? '♥' : '♡' }}</button>
            <button
              class="rq-like"
              :class="{ on: item.likes.includes(together.selfId) }"
              title="点赞"
              @click="together.likeSong(item.id)"
            >👍<span v-if="item.likes.length" class="rq-like-n">{{ item.likes.length }}</span></button>
            <button
              v-if="together.isOwner && item.id !== together.playback?.itemId"
              title="置顶为下一首"
              @click="together.moveSong(item.id, (together.queue.findIndex((q) => q.id === together.playback?.itemId) + 1))"
            >⚡</button>
            <button v-if="canRemove(item)" title="移除" @click="together.removeSong(item.id)">🗑</button>
          </span>
        </li>
      </ul>
      <p v-if="!together.queue.length" class="rp-empty">队列是空的，在上方搜索或点歌单加几首</p>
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
.rp-spacer { flex: 1; }
.rq-filter-btn {
  background: none;
  border: none;
  font-size: 13px;
  cursor: pointer;
  opacity: 0.75;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  min-width: 26px;
  min-height: 26px;
  border-radius: 8px;
}
.rq-filter-btn:hover { opacity: 1; background: rgba(255, 255, 255, 0.06); }
.rq-filter-input {
  width: 130px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 8px;
  color: #eceae5;
  font-size: 12px;
  padding: 5px 9px;
  outline: none;
}
.rq-filter-input:focus { border-color: rgba(229, 72, 77, 0.55); }
.rq-zone {
  flex: none;
  padding: 12px 14px 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.rq-search-box {
  display: flex;
  align-items: center;
  gap: 8px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 12px;
  padding: 0 6px 0 12px;
}
.rq-search-box:focus-within {
  border-color: rgba(229, 72, 77, 0.55);
}
.rq-search-icon {
  font-size: 13px;
  opacity: 0.7;
}
.rq-search-box input {
  flex: 1;
  min-width: 0;
  background: none;
  border: none;
  outline: none;
  color: #eceae5;
  font-size: 13.5px;
  padding: 10px 0;
}
.rq-go {
  flex: none;
  background: #e5484d;
  border: none;
  color: #fff;
  border-radius: 9px;
  padding: 6px 14px;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.rq-back {
  flex: none;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: rgba(236, 234, 229, 0.85);
  border-radius: 999px;
  padding: 4px 11px;
  font-size: 12px;
  cursor: pointer;
}
.rq-tabs-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.rq-tabs {
  display: flex;
  gap: 2px;
  background: rgba(255, 255, 255, 0.04);
  border-radius: 999px;
  padding: 2px;
}
.rq-tabs button {
  background: none;
  border: none;
  color: #a1a1aa;
  font-size: 11.5px;
  padding: 4px 11px;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
}
.rq-tabs button.on {
  background: rgba(255, 255, 255, 0.13);
  color: #fff;
}
.rq-chips {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.rq-chips button {
  background: none;
  border: none;
  color: rgba(236, 234, 229, 0.75);
  font-size: 11.5px;
  padding: 4px 9px;
  border-radius: 8px;
  cursor: pointer;
  white-space: nowrap;
}
.rq-chips button:hover {
  background: rgba(255, 255, 255, 0.09);
  color: #fff;
}
.rp-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 12px 16px 9px;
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
.rq-expanded-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px 4px;
}
.rq-expanded-title {
  font-size: 13.5px;
  font-weight: 600;
  color: #eceae5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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
.rq-row.static {
  cursor: default;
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
.rq-add-btn {
  flex: none;
  background: rgba(229, 72, 77, 0.14);
  border: 1px solid rgba(229, 72, 77, 0.5);
  color: #ff8a80;
  border-radius: 999px;
  padding: 4px 12px;
  font-size: 12px;
  cursor: pointer;
}
.rq-add-btn:disabled {
  background: rgba(255, 255, 255, 0.05);
  border-color: rgba(255, 255, 255, 0.1);
  color: #a1a1aa;
  cursor: default;
}
.rq-fav { color: rgba(236, 234, 229, 0.75); font-size: 14px !important; }
.rq-fav.on { color: #e5484d !important; opacity: 1 !important; }
.rq-like { color: rgba(236, 234, 229, 0.75); }
.rq-like.on { opacity: 1 !important; background: rgba(229, 72, 77, 0.16); border-radius: 8px; }
.rq-like-n { font-size: 10.5px; margin-left: 2px; }
.rq-login-link {
  background: none;
  border: 1px solid rgba(229, 72, 77, 0.55);
  color: #ff8a8d;
  border-radius: 999px;
  padding: 5px 16px;
  font-size: 12.5px;
  cursor: pointer;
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
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  /* Row actions sit side by side; 26px keeps touch targets apart. */
  min-width: 26px;
  min-height: 26px;
}
@media (hover: none) {
  .rq-actions {
    opacity: 0.75;
  }
}
:global(.col-hot.flash-panel) {
  animation: rq-panel-flash 1.2s ease;
}
@keyframes rq-panel-flash {
  0%, 55% { border-color: rgba(229, 72, 77, 0.8); }
}
</style>

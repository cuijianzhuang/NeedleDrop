<script setup lang="ts">
// NetEase search & play: songs play as a queue, albums and playlists
// open as transient albums in the normal player (vinyl / iPod skins).
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { getSiteConfig } from '../config/site'
import {
  collectionToAlbum,
  neteaseApi,
  songsToQueueAlbum,
  type NeteaseCollectionItem,
  type NeteaseSongItem,
} from '../services/neteaseService'
import {
  SOURCE_LABELS,
  SOURCE_SERVERS,
  sourceApi,
  sourceCollectionToAlbum,
  sourceSongsToQueueAlbum,
  type SourceCollectionItem,
  type SourceServer,
  type SourceSongItem,
} from '../services/sourceService'
import { useLibraryStore } from '../store/libraryStore'
import { usePlayerStore } from '../store/playerStore'

type Tab = 'songs' | 'albums' | 'playlists'

const router = useRouter()
const libraryStore = useLibraryStore()
const playerStore = usePlayerStore()

const keywords = ref('')
const tab = ref<Tab>('songs')
const busy = ref(false)
const error = ref('')
const songs = ref<NeteaseSongItem[]>([])
const collections = ref<NeteaseCollectionItem[]>([])
const searched = ref(false)

// Multi-source (Meting-API): QQ / Qishui / Kugou ride the same
// page when the owner has configured a Meting service.
const source = ref<'netease' | SourceServer>('netease')
const metingReady = computed(() => !!getSiteConfig().metingApiUrl)
const srcSongs = ref<SourceSongItem[]>([])
const srcCollections = ref<SourceCollectionItem[]>([])

interface SongRow { id: string; name: string; artists: string; album: string; cover: string; duration: number }
interface CollectionRow { id: string; name: string; artist: string; cover: string; trackCount: number }
const viewSongs = computed<SongRow[]>(() =>
  source.value === 'netease'
    ? songs.value.map((s) => ({ id: String(s.id), name: s.name, artists: s.artists, album: s.album, cover: s.cover, duration: s.duration }))
    : srcSongs.value.map((s) => ({ id: s.id, name: s.name, artists: s.artists, album: s.album, cover: s.cover, duration: s.duration })),
)
const viewCollections = computed<CollectionRow[]>(() =>
  source.value === 'netease'
    ? collections.value.map((c) => ({ id: String(c.id), name: c.name, artist: c.artist, cover: c.cover, trackCount: c.trackCount }))
    : srcCollections.value.map((c) => ({ id: c.id, name: c.name, artist: c.artist, cover: c.cover, trackCount: c.trackCount })),
)

async function search() {
  const q = keywords.value.trim()
  if (!q || busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (source.value !== 'netease') {
      if (tab.value === 'songs') {
        srcSongs.value = (await sourceApi.searchSongs(source.value, q)).songs
      } else {
        srcCollections.value = (await sourceApi.searchPlaylists(source.value, q)).playlists
      }
    } else if (tab.value === 'songs') {
      songs.value = (await neteaseApi.searchSongs(q)).songs
    } else if (tab.value === 'albums') {
      collections.value = (await neteaseApi.searchAlbums(q)).albums
    } else {
      collections.value = (await neteaseApi.searchPlaylists(q)).playlists
    }
    searched.value = true
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

function switchTab(next: Tab) {
  tab.value = next
  if (keywords.value.trim()) void search()
}

function switchSource(next: 'netease' | SourceServer) {
  source.value = next
  if (next !== 'netease' && tab.value === 'albums') tab.value = 'songs'
  searched.value = false
  if (keywords.value.trim()) void search()
}

function playSong(index: number) {
  const album =
    source.value === 'netease'
      ? songsToQueueAlbum(songs.value, `网易云搜索 · ${keywords.value.trim()}`)
      : sourceSongsToQueueAlbum(source.value, srcSongs.value, `${SOURCE_LABELS[source.value]}搜索 · ${keywords.value.trim()}`)
  libraryStore.registerExternalAlbum(album)
  playerStore.loadAlbum(album)
  playerStore.selectTrack(index)
  playerStore.play()
  void router.push('/playing')
}

async function openCollection(item: CollectionRow) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const album =
      source.value === 'netease'
        ? collectionToAlbum(
            tab.value === 'albums'
              ? await neteaseApi.album(Number(item.id))
              : await neteaseApi.playlist(Number(item.id)),
          )
        : sourceCollectionToAlbum(source.value, await sourceApi.playlist(source.value, item.id))
    libraryStore.registerExternalAlbum(album)
    playerStore.loadAlbum(album)
    playerStore.selectTrack(0)
    playerStore.play()
    void router.push('/playing')
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

function formatDuration(seconds: number): string {
  if (!seconds) return ''
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
</script>

<template>
  <div class="netease">
    <header class="ne-head">
      <RouterLink to="/" class="ne-back">← 返回</RouterLink>
      <h2>音乐搜索</h2>
      <span class="ne-sub">{{ SOURCE_LABELS[source] }} · 在线播放</span>
    </header>

    <form class="ne-search" @submit.prevent="search">
      <input v-model="keywords" placeholder="搜歌曲、专辑、歌单，如：李志" autofocus />
      <button type="submit" :disabled="busy">搜索</button>
    </form>

    <nav v-if="metingReady" class="ne-tabs ne-sources">
      <button :class="{ active: source === 'netease' }" @click="switchSource('netease')">网易云</button>
      <button
        v-for="s in SOURCE_SERVERS"
        :key="s"
        :class="{ active: source === s }"
        @click="switchSource(s)"
      >{{ SOURCE_LABELS[s] }}</button>
    </nav>

    <nav class="ne-tabs">
      <button :class="{ active: tab === 'songs' }" @click="switchTab('songs')">单曲</button>
      <button v-if="source === 'netease'" :class="{ active: tab === 'albums' }" @click="switchTab('albums')">专辑</button>
      <button :class="{ active: tab === 'playlists' }" @click="switchTab('playlists')">歌单</button>
    </nav>

    <p v-if="error" class="ne-error">{{ error }}</p>
    <p v-else-if="busy" class="ne-hint">加载中…</p>
    <p v-else-if="searched && tab === 'songs' && !viewSongs.length" class="ne-hint">没有找到单曲</p>
    <p v-else-if="searched && tab !== 'songs' && !viewCollections.length" class="ne-hint">没有找到结果</p>

    <ul v-if="tab === 'songs'" class="ne-songs">
      <li v-for="(song, index) in viewSongs" :key="song.id">
        <button class="ne-song" @click="playSong(index)">
          <img v-if="song.cover" :src="song.cover" alt="" loading="lazy" />
          <span class="ne-song-main">
            <span class="ne-song-name">{{ song.name }}</span>
            <span class="ne-song-meta">{{ song.artists }}<span v-if="song.album"> · {{ song.album }}</span></span>
          </span>
          <span class="ne-song-dur">{{ formatDuration(song.duration) }}</span>
          <span class="ne-play">▶</span>
        </button>
      </li>
    </ul>

    <div v-else class="ne-grid">
      <button v-for="item in viewCollections" :key="item.id" class="ne-card" @click="openCollection(item)">
        <img v-if="item.cover" :src="item.cover" alt="" loading="lazy" />
        <span class="ne-card-name">{{ item.name }}</span>
        <span class="ne-card-meta">{{ item.artist }}<span v-if="item.trackCount"> · {{ item.trackCount }} 首</span></span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.netease {
  position: fixed;
  inset: 0;
  overflow-y: auto;
  background: #0a0a0c;
  color: #ececf0;
  padding: 96px clamp(16px, 5vw, 56px) 90px;
  box-sizing: border-box;
  z-index: 5;
}
.ne-head { max-width: 860px; margin: 0 auto 20px; display: flex; align-items: baseline; gap: 14px; }
.ne-back { color: #9a9aa5; text-decoration: none; font-size: 14px; }
.ne-back:hover { color: #fff; }
.ne-head h2 { font-family: 'Noto Serif SC', Georgia, serif; font-size: 26px; font-weight: 700; }
.ne-sub { color: #76767f; font-size: 13px; }
.ne-search { max-width: 860px; margin: 0 auto 14px; display: flex; gap: 8px; }
.ne-search input {
  flex: 1; background: #141417; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 12px;
  color: #f4f4f6; padding: 12px 16px; font-size: 15px;
}
.ne-search input:focus { outline: none; border-color: rgba(229, 45, 39, 0.65); box-shadow: 0 0 0 3px rgba(229, 45, 39, 0.18); }
.ne-search button {
  background: #d42a24; border: none; color: #fff; font-weight: 600; border-radius: 12px;
  padding: 0 22px; cursor: pointer; font-size: 15px;
}
.ne-search button:disabled { opacity: 0.5; }
.ne-tabs { max-width: 860px; margin: 0 auto 16px; display: flex; gap: 4px; }
.ne-sources { margin-bottom: 8px; }
.ne-tabs button {
  background: transparent; border: 1px solid rgba(255, 255, 255, 0.12); color: #9a9aa5;
  border-radius: 999px; padding: 6px 18px; cursor: pointer; font-size: 14px;
}
.ne-tabs button.active { background: #ececf0; color: #111; border-color: #ececf0; font-weight: 600; }
.ne-error { max-width: 860px; margin: 0 auto; color: #fca5a5; }
.ne-hint { max-width: 860px; margin: 0 auto; color: #76767f; }
.ne-songs { max-width: 860px; margin: 0 auto; list-style: none; padding: 0; }
.ne-song {
  display: flex; align-items: center; gap: 13px; width: 100%; text-align: left;
  background: transparent; border: none; border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  padding: 10px 8px; cursor: pointer; color: inherit;
}
.ne-song:hover { background: rgba(255, 255, 255, 0.045); }
.ne-song img { width: 46px; height: 46px; border-radius: 8px; object-fit: cover; flex: none; }
.ne-song-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ne-song-name { font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ne-song-meta { color: #8b8b95; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ne-song-dur { color: #76767f; font-size: 13px; }
.ne-play { color: #e52d27; font-size: 13px; }
.ne-grid { max-width: 860px; margin: 0 auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 16px; }
.ne-card { background: transparent; border: none; color: inherit; text-align: left; cursor: pointer; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.ne-card img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 12px; box-shadow: 0 10px 24px rgba(0, 0, 0, 0.45); }
.ne-card:hover img { transform: translateY(-2px); }
.ne-card img { transition: transform 0.15s ease; }
.ne-card-name { font-size: 14px; font-weight: 600; line-height: 1.35; }
.ne-card-meta { color: #8b8b95; font-size: 12px; }
</style>

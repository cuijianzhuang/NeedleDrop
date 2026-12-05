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
import { useUserStore } from '../store/userStore'

type Tab = 'songs' | 'albums' | 'playlists'

const router = useRouter()
const libraryStore = useLibraryStore()
const playerStore = usePlayerStore()
const userStore = useUserStore()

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

function searchSongRef(song: { id: string | number }): string {
  return source.value === 'netease' ? `netease:${song.id}` : `${source.value}:${song.id}`
}

async function onSearchFav(song: { id: string | number; name: string; artists: string; cover: string }): Promise<void> {
  const ok = await userStore.toggleFavorite({
    ref: searchSongRef(song),
    title: song.name,
    artist: song.artists,
    cover: song.cover,
  })
  if (!ok) userStore.openLogin()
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

// 私人漫游 (Personal FM): batches are tiny (1-3 songs), so a
// rail is built by merging several calls, de-duped by id.
const fmSongs = ref<NeteaseSongItem[]>([])
const fmBusy = ref(false)
async function loadFm() {
  if (fmBusy.value || source.value !== 'netease') return
  fmBusy.value = true
  try {
    const seen = new Set<number>()
    const merged: NeteaseSongItem[] = []
    for (let i = 0; i < 4 && merged.length < 10; i++) {
      const { songs: batch } = await neteaseApi.fm()
      for (const s of batch) {
        if (!seen.has(s.id)) {
          seen.add(s.id)
          merged.push(s)
        }
      }
    }
    if (merged.length) fmSongs.value = merged
  } catch {
    // FM needs the owner's account; stay hidden when unavailable.
  } finally {
    fmBusy.value = false
  }
}
function playFm(index: number) {
  const album = songsToQueueAlbum(fmSongs.value, '私人漫游', 'netease-fm')
  libraryStore.registerExternalAlbum(album)
  playerStore.loadAlbum(album)
  playerStore.selectTrack(index)
  playerStore.play()
  void router.push('/playing')
}
void loadFm()

const SUGGESTIONS = ['李志', '周杰伦', '陈奕迅', '五月天', '林俊杰']
function suggest(q: string) {
  keywords.value = q
  void search()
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

    <nav class="ne-tabs ne-types">
      <button :class="{ active: tab === 'songs' }" @click="switchTab('songs')">单曲</button>
      <button v-if="source === 'netease'" :class="{ active: tab === 'albums' }" @click="switchTab('albums')">专辑</button>
      <button :class="{ active: tab === 'playlists' }" @click="switchTab('playlists')">歌单</button>
    </nav>

    <section v-if="source === 'netease' && fmSongs.length" class="fm">
      <div class="fm-head">
        <h3 class="ne-sec-title">私人漫游</h3>
        <span class="fm-sub">按你的口味推荐</span>
        <span class="spacer"></span>
        <button class="fm-more" :disabled="fmBusy" @click="loadFm">{{ fmBusy ? '加载中…' : '换一批' }}</button>
      </div>
      <div class="fm-rail">
        <button v-for="(song, index) in fmSongs" :key="song.id" class="fm-card" @click="playFm(index)">
          <span class="fm-cover">
            <img v-if="song.cover" :src="song.cover" alt="" loading="lazy" />
            <span class="fm-play">▶</span>
          </span>
          <span class="fm-name">{{ song.name }}</span>
          <span class="fm-artist">{{ song.artists }}</span>
        </button>
      </div>
    </section>

    <div v-if="!searched" class="ne-suggest">
      <span class="ne-suggest-label">试试：</span>
      <button v-for="q in SUGGESTIONS" :key="q" class="ne-chip" @click="suggest(q)">{{ q }}</button>
    </div>

    <p v-if="error" class="ne-error">{{ error }}</p>
    <p v-else-if="busy" class="ne-hint">加载中…</p>
    <p v-else-if="searched && tab === 'songs' && !viewSongs.length" class="ne-hint">没有找到单曲</p>
    <p v-else-if="searched && tab !== 'songs' && !viewCollections.length" class="ne-hint">没有找到结果</p>

    <ul v-if="tab === 'songs' && viewSongs.length" class="ne-songs">
      <li v-for="(song, index) in viewSongs" :key="song.id">
        <button class="ne-song" @click="playSong(index)">
          <img v-if="song.cover" :src="song.cover" alt="" loading="lazy" />
          <span class="ne-song-main">
            <span class="ne-song-name">{{ song.name }}</span>
            <span class="ne-song-meta">{{ song.artists }}<span v-if="song.album"> · {{ song.album }}</span></span>
          </span>
          <span class="ne-song-dur">{{ formatDuration(song.duration) }}</span>
          <span
            class="ne-fav"
            :class="{ on: userStore.isFavorite(searchSongRef(song)) }"
            :title="userStore.isFavorite(searchSongRef(song)) ? '取消收藏' : '收藏'"
            @click.stop="onSearchFav(song)"
          >{{ userStore.isFavorite(searchSongRef(song)) ? '♥' : '♡' }}</span>
          <span class="ne-play">▶</span>
        </button>
      </li>
    </ul>

    <div v-else-if="viewCollections.length" class="ne-grid">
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
  background:
    radial-gradient(1100px 560px at 50% -10%, rgba(229, 45, 39, 0.18), transparent 62%),
    radial-gradient(760px 520px at 88% 112%, rgba(229, 45, 39, 0.05), transparent 60%),
    #0a0a0c;
  color: #ececf0;
  padding: 64px clamp(16px, 5vw, 56px) 90px;
  box-sizing: border-box;
  z-index: 5;
}
.spacer { flex: 1; }
.ne-sec-title {
  font-size: 17px;
  font-weight: 700;
  color: #f5eeda;
  border-left: 3px solid #e52d27;
  padding-left: 10px;
  margin: 0;
}
.fm { max-width: 1060px; margin: 4px auto 22px; }
.fm-head { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
.fm-sub { color: #76767f; font-size: 12.5px; }
.fm-more {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: #ececf0;
  border-radius: 999px;
  padding: 6px 16px;
  cursor: pointer;
  font-size: 13px;
}
.fm-more:hover { background: rgba(255, 255, 255, 0.12); }
.fm-more:disabled { opacity: 0.5; }
.fm-rail {
  display: flex;
  gap: 16px;
  overflow-x: auto;
  padding: 4px 2px 12px;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
  mask-image: linear-gradient(90deg, #000 94%, transparent 100%);
}
.fm-rail::-webkit-scrollbar { display: none; }
.fm-card {
  flex: none;
  width: 148px;
  background: transparent;
  border: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.fm-cover {
  position: relative;
  display: grid;
  place-items: center;
  width: 148px;
  height: 148px;
  border-radius: 14px;
  overflow: hidden;
  background: linear-gradient(160deg, #26262c, #131316);
  box-shadow: 0 12px 26px rgba(0, 0, 0, 0.5);
  transition: transform 0.18s ease;
}
.fm-cover::before {
  content: '♪';
  color: rgba(255, 255, 255, 0.22);
  font-size: 36px;
}
.fm-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.fm-card:hover .fm-cover { transform: translateY(-4px); }
.fm-play {
  z-index: 2;
  position: absolute;
  right: 8px;
  bottom: 8px;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: #d42a24;
  color: #fff;
  display: grid;
  place-items: center;
  font-size: 11px;
  opacity: 0;
  transform: translateY(4px);
  transition: opacity 0.18s ease, transform 0.18s ease;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.5);
}
.fm-card:hover .fm-play { opacity: 1; transform: translateY(0); }
.fm-name {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.fm-artist {
  color: #8b8b95;
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ne-suggest {
  max-width: 1060px;
  margin: 0 auto 18px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ne-suggest-label { color: #76767f; font-size: 13px; }
.ne-chip {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: #c9c9d1;
  border-radius: 999px;
  padding: 5px 14px;
  cursor: pointer;
  font-size: 13px;
}
.ne-chip:hover { background: rgba(255, 255, 255, 0.11); color: #fff; }
.ne-head { max-width: 1060px; margin: 0 auto 24px; display: flex; align-items: center; gap: 16px; }
.ne-back {
  color: #c9c9d1; text-decoration: none; font-size: 13.5px; flex: none;
  border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 999px;
  padding: 6px 14px; background: rgba(255, 255, 255, 0.04);
}
.ne-back:hover { color: #fff; background: rgba(255, 255, 255, 0.1); }
.ne-head h2 { font-family: 'Noto Serif SC', Georgia, serif; font-size: 34px; font-weight: 700; letter-spacing: 0.02em; }
.ne-sub { color: #9a9aa5; font-size: 13px; }
.ne-search { max-width: 1060px; margin: 0 auto 14px; display: flex; gap: 8px; }
.ne-search input {
  flex: 1; background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 14px;
  color: #f4f4f6; padding: 13px 18px; font-size: 15px;
  backdrop-filter: blur(8px);
}
.ne-search input:focus { outline: none; border-color: rgba(229, 45, 39, 0.65); box-shadow: 0 0 0 3px rgba(229, 45, 39, 0.18); }
.ne-search button {
  background: #d42a24; border: none; color: #fff; font-weight: 600; border-radius: 14px;
  box-shadow: 0 8px 20px rgba(212, 42, 36, 0.25);
  padding: 0 22px; cursor: pointer; font-size: 15px;
}
.ne-search button:disabled { opacity: 0.5; }
.ne-tabs { max-width: 1060px; margin: 0 auto 16px; display: flex; gap: 4px; }
.ne-sources, .ne-types {
  display: flex;
  width: fit-content;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 999px;
  padding: 4px;
  gap: 2px;
}
.ne-sources button, .ne-types button { border-color: transparent; }
.ne-sources button.active, .ne-types button.active { border-color: transparent; box-shadow: 0 2px 10px rgba(0, 0, 0, 0.4); }
.ne-tabs button {
  background: transparent; border: 1px solid rgba(255, 255, 255, 0.12); color: #9a9aa5;
  border-radius: 999px; padding: 6px 18px; cursor: pointer; font-size: 14px;
}
.ne-tabs button.active { background: #ececf0; color: #111; border-color: #ececf0; font-weight: 600; }
.ne-error { max-width: 1060px; margin: 0 auto; color: #fca5a5; }
.ne-hint { max-width: 1060px; margin: 0 auto; color: #76767f; }
.ne-songs {
  max-width: 1060px;
  margin: 0 auto;
  list-style: none;
  padding: 6px;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 16px;
}
.ne-song {
  display: flex; align-items: center; gap: 13px; width: 100%; text-align: left;
  background: transparent; border: none; border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  padding: 11px 10px; cursor: pointer; color: inherit; border-radius: 10px;
  box-sizing: border-box;
}
.ne-songs li:last-child .ne-song { border-bottom: none; }
.ne-song:hover { background: rgba(255, 255, 255, 0.05); }
.ne-song img { width: 48px; height: 48px; border-radius: 10px; object-fit: cover; flex: none; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4); }
.ne-song-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ne-song-name { font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ne-song-meta { color: #8b8b95; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ne-song-dur { color: #76767f; font-size: 13px; }
.ne-fav {
  flex: none;
  font-size: 15px;
  color: rgba(236, 234, 229, 0.55);
  padding: 4px 6px;
  cursor: pointer;
}
.ne-fav:hover { color: #fff; }
.ne-fav.on { color: #e5484d; }
.ne-play { color: #e52d27; font-size: 13px; }
.ne-grid { max-width: 1060px; margin: 0 auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 16px; }
.ne-card { background: transparent; border: none; color: inherit; text-align: left; cursor: pointer; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.ne-card img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 14px; box-shadow: 0 12px 26px rgba(0, 0, 0, 0.5); }
.ne-card:hover img { transform: translateY(-3px); }
.ne-card img { transition: transform 0.15s ease; }
.ne-card-name {
  font-size: 14px; font-weight: 600; line-height: 1.35;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.ne-card-meta { color: #8b8b95; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>

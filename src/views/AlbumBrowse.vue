<template>
  <div v-if="!isMobileViewport" class="browse">
    <!-- Toolbar: search + view toggle, always available so a
         specific song can be found from either view. -->
    <div class="browse-toolbar">
      <input
        v-model="query"
        type="search"
        class="browse-search"
        placeholder="搜索专辑 / 艺人 / 曲目"
        aria-label="Search albums, artists or tracks"
      />
      <div class="view-toggle" role="group" aria-label="View mode">
        <button :class="{ active: view === 'flow' }" @click="setView('flow')">封面流</button>
        <button :class="{ active: view === 'grid' }" @click="setView('grid')">网格</button>
      </div>
    </div>

    <!-- Now playing pill -->
    <button
      v-if="playerStore.currentSong"
      class="now-playing-pill"
      :title="`返回正在播放：${playerStore.currentSong.title}`"
      @click="router.push('/playing')"
    >
      <span class="pill-disc" :class="{ spinning: playerStore.isPlaying }" aria-hidden="true">
        <img :src="miniRecord" alt="" class="pill-disc-img" />
      </span>
      <span class="pill-title">{{ playerStore.currentSong.title }}</span>
    </button>

    <div v-if="libraryStore.isLoading" class="browse-message">Loading music library...</div>
    <div v-else-if="libraryStore.error" class="browse-message error">
      Failed to load: {{ libraryStore.error }}
    </div>
    <div v-else-if="hits.length === 0" class="browse-message">No albums found.</div>

    <!-- Cover Flow view -->
    <CoverFlow
      v-else-if="view === 'flow'"
      ref="coverFlowRef"
      :albums="hitAlbums"
      @select="openAlbum"
    />

    <!-- Grid view, grouped by artist -->
    <div v-else class="grid-scroll">
      <section v-if="query.trim() && songHits.length" class="song-results">
        <h2 class="artist-heading">歌曲</h2>
        <button
          v-for="hit in songHits"
          :key="`${hit.album.id}:${hit.trackIndex}`"
          class="song-row"
          @click="openAlbumAtTrack(hit.album, hit.trackIndex)"
        >
          <img :src="hit.album.coverSrc" alt="" class="song-thumb" @error="handleImageError" />
          <span class="song-main">
            <span class="song-title">{{ hit.title }}</span>
            <span class="song-sub">{{ hit.album.artist }} · 《{{ hit.album.title }}》</span>
          </span>
          <span class="song-play" aria-hidden="true">▶</span>
        </button>
      </section>
      <section v-for="group in groups" :key="group.artist" class="artist-group">
        <h2 class="artist-heading">{{ group.artist }}</h2>
        <div class="album-row">
          <div
            v-for="album in group.albums"
            :key="album.id"
            class="album-card"
            @click="openAlbum(album)"
          >
            <img
              :src="album.coverSrc"
              :alt="`${album.title} cover`"
              class="album-cover"
              @error="handleImageError"
            />
            <div class="album-details">
              <h3 class="truncate" :title="album.title">{{ album.title }}</h3>
              <p class="album-year">{{ album.year }}<span v-if="trackHint(album)"> · {{ trackHint(album) }}</span></p>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import CoverFlow from '../components/CoverFlow.vue'
import miniRecord from '../assets/now-playing-record.svg'
import { useLibraryStore } from '../store/libraryStore'
import { usePlayerStore } from '../store/playerStore'
import { groupAlbumsByArtist, searchAlbums, searchSongs, type SearchHit } from '../utils/libraryView'
import type { Album } from '../services/musicService'
import { flyOutOfBrowse, pageTransition, prefersReducedMotion } from '../utils/pageTransition'

const VIEW_KEY = 'needledrop:browseView'

const router = useRouter()
const route = useRoute()
const libraryStore = useLibraryStore()
const playerStore = usePlayerStore()

// Mobile gets no browse page at all: on a small viewport the
// app shows only the iPod theme, so landing or returning here
// forwards straight to the iPod player (which carries its own
// menu, album list and Cover Flow inside the click-wheel UI).
// Same predicate AlbumPlayer uses to pick the iPod skin; the
// template below renders nothing while it matches, so the
// desktop Cover Flow never flashes on a phone.
const mobileQuery = window.matchMedia('(max-width: 768px), (max-height: 500px)')
const isMobileViewport = ref(mobileQuery.matches)
function leaveBrowseForIpod() {
  if (isMobileViewport.value) router.replace('/playing')
}
function onMobileViewportChange(e: MediaQueryListEvent) {
  isMobileViewport.value = e.matches
  leaveBrowseForIpod()
}
mobileQuery.addEventListener('change', onMobileViewportChange)
onUnmounted(() => mobileQuery.removeEventListener('change', onMobileViewportChange))

const coverFlowRef = ref<InstanceType<typeof CoverFlow> | null>(null)
const query = ref('')
const view = ref<'flow' | 'grid'>(
  route.query.view === 'grid'
    ? 'grid'
    : route.query.view === 'flow'
      ? 'flow'
      : (localStorage.getItem(VIEW_KEY) as 'flow' | 'grid') || 'flow',
)

function setView(next: 'flow' | 'grid') {
  view.value = next
  try {
    localStorage.setItem(VIEW_KEY, next)
  } catch { /* storage unavailable */ }
}

const hits = computed<SearchHit[]>(() => searchAlbums(libraryStore.getAllAlbums, query.value))
const songHits = computed(() => searchSongs(libraryStore.getAllAlbums, query.value))

// Searching from the Cover Flow switches to the grid, where
// the matches (albums and individual songs) can actually be
// picked — the flow itself only flips album by album.
watch(query, (q) => {
  if (q.trim() && view.value === 'flow') setView('grid')
})
const hitAlbums = computed(() => hits.value.map((h) => h.album))
const groups = computed(() => groupAlbumsByArtist(hitAlbums.value))

const hitByAlbumId = computed(() => new Map(hits.value.map((h) => [h.album.id, h])))

function trackHint(album: Album): string {
  const hit = hitByAlbumId.value.get(album.id)
  if (hit && hit.matchedTrackIndex !== null) {
    return `含《${album.songs[hit.matchedTrackIndex].title}》`
  }
  return ''
}

async function openAlbum(
  album: Album,
  rect?: { left: number; top: number; width: number; height: number },
) {
  const hit = hitByAlbumId.value.get(album.id)
  const track = hit?.matchedTrackIndex
  // Desktop only, the reference's choreography: the other covers
  // scatter, the clicked cover flies to the viewport centre, and
  // only then does the route change — the player lands the flyer
  // on its own cover. Mobile / reduced motion go straight in.
  if (rect && window.innerWidth > 768 && window.innerHeight > 500 && !prefersReducedMotion()) {
    const parts = coverFlowRef.value?.flightParts()
    if (parts) await flyOutOfBrowse(parts, album.coverSrc, rect)
  }
  pushAlbum(album, track ?? null)
}

function pushAlbum(album: Album, track: number | null) {
  router.push({
    path: `/album/${album.id}`,
    query: track !== null ? { track: String(track + 1) } : {},
  })
}

/** Open an album at one specific song (search result row). */
function openAlbumAtTrack(album: Album, trackIndex: number) {
  pushAlbum(album, trackIndex)
}

// Returning from the player: once the exit flight ends the
// transition, fade the covers back in; if we reappear with no
// flight in progress, clear any scatter a cancelled flight left.
watch(
  () => pageTransition.phase,
  (phase, prev) => {
    if (phase === 'idle' && prev === 'to-browse') coverFlowRef.value?.fadeInItems()
  },
)
onActivated(() => {
  leaveBrowseForIpod()
  // Returning (cover click, back button, the exit flight):
  // the flow sits on the currently playing album, wherever
  // it was left — the exit flight lands on that centre.
  coverFlowRef.value?.centerOnAlbum(playerStore.currentAlbum?.id)
  if (pageTransition.phase === 'idle') coverFlowRef.value?.resetItems()
})

function handleImageError(event: Event) {
  const img = event.target as HTMLImageElement
  img.alt = 'Cover failed to load'
  img.style.border = '1px solid rgba(255,255,255,0.25)'
}

onMounted(async () => {
  leaveBrowseForIpod()
  if (!libraryStore.isLoaded) await libraryStore.fetchLibrary()
  await nextTick()
  coverFlowRef.value?.centerOnAlbum(playerStore.currentAlbum?.id)
})
</script>

<style scoped>
.browse {
  /* Full-bleed: the browse stage covers the whole viewport in black
     (title and footer float above it), matching the reference site.
     Other routes keep the framed layout. */
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  /* Transparent: the Cover Flow's blurred-cover backdrop
     (CoverBackdrop) is the stage background, as in the
     reference — not a flat black box. */
}
.browse-toolbar {
  position: absolute;
  top: 96px;
  left: 0;
  right: 0;
  z-index: 20;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 12px;
  padding: 0 16px;
  pointer-events: none;
}
.browse-search {
  pointer-events: auto;
  width: min(360px, 58vw);
  padding: 8px 14px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(20, 20, 20, 0.72);
  color: #fff;
  backdrop-filter: blur(8px);
  outline: none;
}
.browse-search:focus {
  border-color: rgba(255, 255, 255, 0.55);
}
.view-toggle {
  pointer-events: auto;
  display: flex;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 999px;
  overflow: hidden;
  background: rgba(20, 20, 20, 0.72);
  backdrop-filter: blur(8px);
}
.view-toggle button {
  padding: 8px 14px;
  background: transparent;
  border: none;
  color: rgba(255, 255, 255, 0.7);
  font-size: 0.85rem;
  cursor: pointer;
}
.view-toggle button.active {
  background: rgba(255, 255, 255, 0.9);
  color: #111;
}
/* The reference's now-playing indicator, values copied from
   its stylesheet: a grooved mini disc (spinning while playing)
   and the song title — no state glyph, the disc says it. */
.now-playing-pill {
  position: absolute;
  top: 16px;
  right: 16px;
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  max-width: min(360px, 40vw);
  padding: 7px 12px 7px 8px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(20, 20, 20, 0.68);
  color: #e8e8e8;
  font-family: 'Noto Serif SC', serif;
  font-size: 13px;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  cursor: pointer;
  transition: background 0.2s ease, border-color 0.2s ease;
}
.now-playing-pill:hover {
  background: rgba(40, 40, 40, 0.86);
  border-color: rgba(255, 255, 255, 0.26);
}
.pill-disc {
  position: relative;
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 50%;
  background:
    radial-gradient(circle at center, transparent 0 18%, rgba(255, 255, 255, 0.08) 19% 21%, transparent 22% 38%, rgba(255, 255, 255, 0.06) 39% 41%, transparent 42%),
    #080808;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.7);
}
.pill-disc-img {
  width: 25px;
  height: 25px;
  object-fit: contain;
}
.pill-disc.spinning {
  animation: pill-spin 3s linear infinite;
}
@keyframes pill-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .pill-disc.spinning { animation: none; }
}
.pill-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.browse-message {
  margin: auto;
  color: #f3f3f3;
  font-family: 'Noto Serif SC', serif;
}
.browse-message.error {
  color: #ffdddd;
}
.song-results {
  margin-bottom: 28px;
}
.song-row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  max-width: 760px;
  padding: 8px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #fff;
  cursor: pointer;
  text-align: left;
}
.song-row:hover {
  background: rgba(255, 255, 255, 0.08);
}
.song-thumb {
  width: 42px;
  height: 42px;
  border-radius: 4px;
  object-fit: cover;
  flex: none;
}
.song-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.song-title {
  font-size: 0.95rem;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.song-sub {
  color: rgba(255, 255, 255, 0.55);
  font-size: 0.78rem;
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.song-play {
  margin-left: auto;
  color: rgba(255, 255, 255, 0.6);
  font-size: 0.8rem;
  flex: none;
}
.grid-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 156px 30px 72px;
}
.artist-group {
  margin-bottom: 28px;
}
.artist-heading {
  color: #fff;
  font-size: 1.05rem;
  font-weight: 600;
  margin-bottom: 12px;
  text-align: left;
}
.album-row {
  display: flex;
  gap: 22px;
  overflow-x: auto;
  padding-bottom: 10px;
}
.album-card {
  flex: none;
  width: 180px;
  cursor: pointer;
  text-align: left;
}
.album-cover {
  width: 180px;
  height: 180px;
  object-fit: cover;
  border-radius: 4px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.5);
  transition: transform 0.2s ease;
}
.album-card:hover .album-cover {
  transform: translateY(-8px);
}
.album-details {
  color: #fff;
  padding-top: 8px;
}
.album-details h3 {
  font-size: 0.92rem;
  font-weight: 600;
}
.album-year {
  color: rgba(255, 255, 255, 0.55);
  font-size: 0.78rem;
  margin-top: 2px;
}
</style>

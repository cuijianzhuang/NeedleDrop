<script setup lang="ts">
console.log('--- AlbumPlayer.vue script setup started ---'); // Add log at the very top

import { ref, computed, watch, watchEffect, nextTick, onActivated, onMounted, onUnmounted } from 'vue';
import { useRoute, useRouter , onBeforeRouteLeave } from 'vue-router';
import { useLibraryStore } from '@/store/libraryStore';
import { usePlayerStore, readLastPlayed } from '@/store/playerStore'; // Import the player store
import { useSiteStore } from '@/store/siteStore';
import { useTogetherStore } from '@/store/togetherStore';
import { useUserStore } from '@/store/userStore';
import { resolvePlayerSkin } from '@/config/site';
import IpodPlayer from '@/components/IpodPlayer.vue'
import CoverBackdrop from '../components/CoverBackdrop.vue';;
import { angleFromCenter, deltaAngle } from '@/utils/ipodWheel';
import {
  angleFromMatrix,
  spinDelayForAngle, scrubTargetTime } from '@/utils/recordSpin';
import { PLAY_MODE_LABELS } from '@/utils/libraryView';
import type { Album, Song } from '@/services/musicService';

// Import SVG assets
import nextButtonSvg from '@/assets/NEXT.svg';
import prevButtonSvg from '@/assets/PREV.svg';
import playButtonSvg from '@/assets/Start Stop Button.svg';
import playButtonOuterSvg from '@/assets/start stop outer.svg';
import infoOuterSvg from '@/assets/info outer.svg';

// Define component props
const props = defineProps<{
  albumId?: string
}>();

const route = useRoute();
const router = useRouter(); // Add router instance
const libraryStore = useLibraryStore();
const playerStore = usePlayerStore(); // Get instance of player store
const siteStore = useSiteStore();
const together = useTogetherStore();
const userStore = useUserStore();
// Mobile viewports always default to the iPod skin (config still wins
// on larger screens; config 'ipod' shows iPod everywhere). Short
// screens count as mobile too: a landscape phone is wide but only
// ~390px tall, where the desktop deck's controls fall off-screen.
const mobileQuery = window.matchMedia('(max-width: 768px), (max-height: 500px)');
const isMobileViewport = ref(mobileQuery.matches);
function onMobileQueryChange(event: MediaQueryListEvent) {
  isMobileViewport.value = event.matches;
}
onMounted(() => mobileQuery.addEventListener('change', onMobileQueryChange));
onUnmounted(() => mobileQuery.removeEventListener('change', onMobileQueryChange));
const isIpodSkin = computed(
  () => resolvePlayerSkin(siteStore.config.playerSkin, isMobileViewport.value) === 'ipod',
);

// The iPod page is just the device on the page background (like the
// reference): hide the site title while the iPod skin is active.
watch(isIpodSkin, (on) => {
  document.body.classList.toggle('ipod-mode', on);
}, { immediate: true });
onUnmounted(() => document.body.classList.remove('ipod-mode'));


// Prioritize albumId from props, otherwise use the route parameter
const albumId = computed(() => props.albumId || route.params.albumId as string);
const localCurrentAlbum = ref<Album | null>(null); // Keep a local ref for initial load

// Cover shown on stage: the current song's own cover when the
// source provides one (playlists!), else the album cover.
const displayCoverSrc = computed(
  () => playerStore.currentCoverSrc || (localCurrentAlbum.value || currentAlbumFromStore.value)?.coverSrc || '',
);

// Tracks if playback has started, to prevent the tone arm from jumping back to the start when changing tracks
const hasStartedPlaying = ref(false);
// Stores the index of the previous track to detect song changes
const previousTrackIndex = ref(0);

// Responsive design - detect if the device is mobile
const isMobile = ref(false);

// Function to check the device type
const checkDeviceType = () => {
  isMobile.value = window.innerWidth < 768;
  console.log('[AlbumPlayer] Device type checked, isMobile:', isMobile.value);
};

// --- Store-based computed properties ---
const currentAlbumFromStore = computed(() => playerStore.currentAlbum);
const currentTrackIndex = computed(() => playerStore.currentTrackIndex);
const isPlaying = computed(() => playerStore.isPlaying);
const currentSong = computed(() => playerStore.currentSong);
const totalTracks = computed(() => playerStore.currentAlbum?.songs.length ?? 0);

// --- Tone arm rotation computed property ---
const toneArmRotation = computed(() => {
  // If there's no album or track, return the initial angle
  if (!playerStore.currentAlbum || !playerStore.currentSong || totalTracks.value === 0) {
    return -15; // Initial angle, tone arm is away from the record
  }
  
  // If not playing, keep it at the initial angle
  if (!playerStore.isPlaying) {
    return -15;
  }
  
  // Only return the starting playback position when playback begins for the first time
  if (!hasStartedPlaying.value && playerStore.currentTime < 0.5) {
    // Mark as started to avoid jumping back on track change
    hasStartedPlaying.value = true;
    previousTrackIndex.value = currentTrackIndex.value;
    return -5; // Starting playback position
  }
  
  // The needle tracks the groove of the CURRENT track: it
  // drops at the record's edge (-5deg) when a track starts
  // and walks to the run-out (33deg) by the track's end, then
  // swings back for the next track. The previous mapping
  // spread the walk over the whole album side, which moved
  // the arm only ~4deg per track — imperceptible next to the
  // spinning record, so the arm read as frozen while playing.
  const trackProgress = Math.min(1, Math.max(0,
    playerStore.currentTime / (playerStore.duration || 1)));

  // Rotation: -5deg (edge) to 33deg (run-out), 38deg of travel.
  return -5 + (trackProgress * 38);
});

// --- Page-transition choreography (the reference's, 1:1) ----------
// Browse -> player: the browse flew the cover to the viewport
// centre (see pageTransition.flyOutOfBrowse); here we land the
// flyer on our cover's unrotated box (350ms), then run the entry
// set-piece — record slides out of the sleeve (400ms), tone arm
// swings in from -30deg (300ms), controls fade up (200ms).
// Direct entry keeps the CSS keyframes for cover + record and
// does arm + controls in WAAPI, like the reference. The exit
// (onBeforeRouteLeave below) dips the cover, swings the arm
// away, fades the controls, sleeves the record at +260ms, then
// swaps the cover for a flyer back to the browse centre.
const coverImgRef = ref<HTMLImageElement | null>(null);
// A dead cover URL otherwise paints the browser's broken-image icon
// and blue alt text across the stage. Swap to a neutral placeholder.
const coverBroken = ref(false);
watch(displayCoverSrc, () => { coverBroken.value = false; });
const coverWrapRef = ref<HTMLElement | null>(null);
const recordRef = ref<HTMLElement | null>(null);
const armRef = ref<HTMLElement | null>(null);
const controlsRef = ref<HTMLElement | null>(null);
const enterAnim = ref(false);
const flightActive = computed(() => pageTransition.phase === 'to-player');
let lastEnterAt = 0;

function unrotatedCoverBox(): RectLike | null {
  const el = coverImgRef.value;
  if (!el || !el.offsetWidth) return null;
  const r = el.getBoundingClientRect();
  return {
    left: r.left + r.width / 2 - el.offsetWidth / 2,
    top: r.top + r.height / 2 - el.offsetHeight / 2,
    width: el.offsetWidth,
    height: el.offsetHeight,
  };
}

/** WAAPI fills and the cover's forced-hidden state survive on
 *  the kept-alive elements while deactivated; clear them before
 *  any entrance so a stale exit pose never flashes. */
function clearStaleAnimations() {
  for (const el of [coverWrapRef.value, recordRef.value, armRef.value, controlsRef.value]) {
    el?.getAnimations().forEach((a) => a.cancel());
  }
  if (recordRef.value) recordRef.value.style.visibility = '';
  if (coverWrapRef.value) coverWrapRef.value.style.zIndex = '';
  if (coverImgRef.value) coverImgRef.value.style.visibility = '';
}

function animateArmIn(duration: number, delay: number) {
  const arm = armRef.value;
  if (!arm) return;
  arm.getAnimations().forEach((a) => a.cancel());
  const anim = arm.animate(
    [{ transform: 'rotate(-30deg)' }, { transform: `rotate(${toneArmRotation.value}deg)` }],
    { duration, delay, easing: 'ease-out', fill: 'backwards' },
  );
  anim.finished.then(() => anim.cancel()).catch(() => {});
}

function fadeUpControls() {
  const ctl = controlsRef.value;
  ctl?.getAnimations().forEach((a) => a.cancel());
  ctl?.animate(
    [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'translateY(0px)' }],
    { duration: 200, easing: 'ease-out' },
  );
}

/** The reference presets the set-piece the moment the player
 *  page renders under the landing flyer: record tucked into
 *  the sleeve (-120px), arm swung away (-30deg), controls
 *  invisible — so nothing is ever seen in its final pose
 *  before its cue. Without this, our record sat fully out,
 *  the arm parked and the controls lit during the landing,
 *  then all three snapped back and replayed their entrances
 *  when the set-piece started. Held with fill:'forwards'
 *  until the set-piece animations replace them. */
function presetEntryPoses() {
  // The record assembly (disc + arm) is not merely tucked:
  // like the reference, it stays invisible for the whole
  // landing and is revealed already tucked at the preset
  // moment, so no sliver of disc peeks beside the flyer.
  if (recordRef.value) recordRef.value.style.visibility = 'hidden';
  recordRef.value?.animate([{ transform: 'translateX(-120px)' }], { duration: 0, fill: 'forwards' });
  armRef.value?.animate([{ transform: 'rotate(-30deg)' }], { duration: 0, fill: 'forwards' });
  controlsRef.value?.animate([{ opacity: 0 }], { duration: 0, fill: 'forwards' });
}

async function playEntrySetPiece() {
  const rec = recordRef.value;
  if (rec) rec.style.visibility = '';
  rec?.getAnimations().forEach((a) => a.cancel());
  const slide = rec?.animate(
    [{ transform: 'translateX(-120px)' }, { transform: 'translateX(0px)' }],
    { duration: 400, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
  );
  animateArmIn(300, 0);
  // The reference fades the controls up only after the
  // record's slide completes — arm and record move together,
  // controls come last.
  try { await slide?.finished; } catch { /* cancelled */ }
  fadeUpControls();
}

async function playEnterAnimation() {
  if (isIpodSkin.value) return;
  const now = Date.now();
  if (now - lastEnterAt < 150) return; // onMounted + onActivated both fire
  lastEnterAt = now;
  clearStaleAnimations();
  if (pageTransition.phase === 'to-player' && getFlyer()) {
    await nextTick();
    const box = unrotatedCoverBox();
    if (!box) {
      forceCleanupFlyer();
      endTransition();
      return;
    }
    presetEntryPoses();
    await landFlyer(box);
    endTransition();
    await playEntrySetPiece();
    return;
  }
  enterAnim.value = false;
  requestAnimationFrame(() => {
    enterAnim.value = true;
    animateArmIn(400, 300);
    fadeUpControls();
    setTimeout(() => { enterAnim.value = false; }, 800);
  });
}
onMounted(playEnterAnimation);
onActivated(playEnterAnimation);

// Leaving back to the browse: the reference's exit — arm swings
// away (300ms), controls fade (200ms), the record sleeves away
// at +260ms, and the cover dips left and back (400ms, the dip
// bottoming at 35%). After the dip the real cover hides under a
// flyer that carries it home to the browse centre cover.
let exitRunning = false;
onBeforeRouteLeave(async (to) => {
  if (pageTransition.phase === 'to-player') {
    forceCleanupFlyer();
    endTransition();
  }
  if (isIpodSkin.value || to.path !== '/' || exitRunning || prefersReducedMotion()) return true;
  exitRunning = true;
  pageTransition.phase = 'to-browse';
  pageTransition.coverSrc = (localCurrentAlbum.value || currentAlbumFromStore.value)?.coverSrc ?? '';
  const arm = armRef.value;
  arm?.getAnimations().forEach((a) => a.cancel());
  arm?.animate(
    [{ transform: `rotate(${toneArmRotation.value}deg)` }, { transform: 'rotate(-30deg)' }],
    { duration: 300, easing: 'ease-out', fill: 'forwards' },
  );
  controlsRef.value?.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 200,
    easing: 'ease-out',
    fill: 'forwards',
  });
  setTimeout(() => {
    recordRef.value?.animate(
      [
        { transform: 'translate(0px, 0px)', opacity: 1 },
        { transform: 'translate(-100px, -10px)', opacity: 0 },
      ],
      { duration: 200, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' },
    );
  }, 260);
  const wrap = coverWrapRef.value;
  let dip: Promise<void> = Promise.resolve();
  if (wrap) {
    wrap.style.zIndex = '4';
    dip = wrap
      .animate(
        [
          { transform: 'translateX(0px)', easing: 'ease-in', offset: 0 },
          { transform: 'translateX(-120px)', easing: 'ease-in-out', offset: 0.35 },
          { transform: 'translateX(0px)', offset: 1 },
        ],
        { duration: 400 },
      )
      .finished.then(() => {})
      .catch(() => {});
  }
  await dip;
  const box = unrotatedCoverBox();
  if (box && pageTransition.coverSrc) {
    createFlyer(box, pageTransition.coverSrc, -5);
    if (coverImgRef.value) coverImgRef.value.style.visibility = 'hidden';
  }
  exitRunning = false;
  void finishExitFlight();
  return true;
});

async function finishExitFlight() {
  await nextTick();
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  await flyToBrowseCenter();
  endTransition();
}

// The audio elements live in App.vue (session-level, never
// routed away — see utils/audioElements for why); this view
// only borrows them through the shared refs.
import { audioRef, scratchSoundRef } from '../utils/audioElements';
import { neteaseApi } from '../services/neteaseService'
import { parseSourceRef, sourceApi } from '../services/sourceService';
import {
  createFlyer,
  endTransition,
  flyToBrowseCenter,
  forceCleanupFlyer,
  getFlyer,
  landFlyer,
  pageTransition,
  prefersReducedMotion,
  type RectLike,
} from '../utils/pageTransition';
import { activeLyricIndex, parseLyrics, type LyricLine } from '../utils/lyrics';

// --- Lyrics (NetEase tracks) ---
// Lyric lines live in playerStore so the iPod skin can show them too.
// One floating panel with two tabs: the track list and the
// lyrics share the right-side card instead of towering over
// both sides of the turntable.
const panelTab = ref<'tracks' | 'lyrics' | null>(null);
const lyricsOpen = computed(() => panelTab.value === 'lyrics');
function togglePanel(tab: 'tracks' | 'lyrics') {
  panelTab.value = panelTab.value === tab ? null : tab;
}
watch(() => playerStore.lyricLines.length, (n) => {
  if (panelTab.value === 'lyrics' && n === 0) panelTab.value = 'tracks';
});
const tracksPanel = ref<HTMLElement | null>(null);
function scrollActiveTrack() {
  requestAnimationFrame(() => {
    tracksPanel.value?.querySelector('.track-row.active')?.scrollIntoView({ block: 'center' });
  });
}
watch(panelTab, (tab) => { if (tab === 'tracks') scrollActiveTrack(); });
watch(() => playerStore.currentTrackIndex, () => { if (panelTab.value === 'tracks') scrollActiveTrack(); });
function pickTrack(index: number) {
  if (together.active) {
    together.intentPickIndex(index);
    return;
  }
  playerStore.selectTrack(index);
  playerStore.play();
}
function onPrevTrack() {
  if (together.active) {
    together.intentPrev();
    return;
  }
  playerStore.previousTrack();
}
function onNextTrack() {
  if (together.active) {
    together.intentSkip();
    return;
  }
  playerStore.nextTrack();
}
const currentSongFavorited = computed(() => {
  const song = playerStore.currentSong;
  return song ? userStore.isFavorite(song.src) : false;
});

async function onToggleFavorite(): Promise<void> {
  const song = playerStore.currentSong;
  if (!song) return;
  const ok = await userStore.toggleFavorite({
    ref: song.src,
    title: song.title,
    artist: playerStore.currentAlbum?.artist ?? '',
    cover: playerStore.currentCoverSrc || playerStore.currentAlbum?.coverSrc || '',
  });
  if (!ok) userStore.openLogin();
}

function onTogetherToggle() {
  // The room lives on its own page now (OPENMUSIC-REPLICA batch 3):
  // the toggle is the door to it, from anywhere.
  if (!together.active || !together.code) {
    void router.push('/together');
    return;
  }
  panelTab.value = null;
  void router.push(`/together/${together.code}`);
}
const lyricCache = new Map<string, LyricLine[]>();
async function loadLyricsForSong(song: Song | null) {
  const src = song?.src ?? '';
  const isNetease = src.startsWith('netease:');
  const sourceRef = isNetease ? null : parseSourceRef(src);
  if (!isNetease && !sourceRef) {
    playerStore.setLyricLines([]);
    return;
  }
  const cached = lyricCache.get(src);
  if (cached) {
    playerStore.setLyricLines(cached);
    return;
  }
  try {
    const data = isNetease
      ? await neteaseApi.lyric(Number(src.slice('netease:'.length)))
      : await sourceApi.lyric(sourceRef!.server, sourceRef!.id);
    const lines = parseLyrics(data.lyric, data.tlyric);
    lyricCache.set(src, lines);
    if (playerStore.currentSong?.src === src) playerStore.setLyricLines(lines);
  } catch {
    if (playerStore.currentSong?.src === src) playerStore.setLyricLines([]);
  }
}
watch(() => playerStore.currentSong, loadLyricsForSong);
const activeLine = computed(() => activeLyricIndex(playerStore.lyricLines, playerStore.currentTime));
const currentLyric = computed(() => {
  const index = activeLine.value;
  return index >= 0 ? playerStore.lyricLines[index] : null;
});
const lyricsPanel = ref<HTMLElement | null>(null);
// Lyrics follow: while the lyrics tab is open, ease the panel's
// scroll position every frame so the active line stays centred —
// it rolls continuously with the progress (and follows scrub
// jumps) instead of hopping once per line. A manual scroll
// (wheel / touch) holds the follow off for a few seconds so the
// user can look around; clicking a line still seeks as before.
let lyricFollowRaf: number | null = null;
let lyricHoldUntil = 0;
function holdLyricFollow() {
  lyricHoldUntil = performance.now() + 4000;
}
function stopLyricFollow() {
  if (lyricFollowRaf !== null) cancelAnimationFrame(lyricFollowRaf);
  lyricFollowRaf = null;
}
function runLyricFollow() {
  stopLyricFollow();
  const tick = () => {
    lyricFollowRaf = requestAnimationFrame(tick);
    const box = lyricsPanel.value;
    if (!box || performance.now() < lyricHoldUntil) return;
    const line = box.querySelector('.lyric-line.active');
    if (!line) return;
    const target =
      box.scrollTop +
      (line.getBoundingClientRect().top - box.getBoundingClientRect().top) -
      box.clientHeight / 2 +
      line.clientHeight / 2;
    const diff = target - box.scrollTop;
    box.scrollTop = Math.abs(diff) < 0.6 ? target : box.scrollTop + diff * 0.16;
  };
  lyricFollowRaf = requestAnimationFrame(tick);
}
watch(lyricsOpen, (open) => {
  if (open) runLyricFollow();
  else stopLyricFollow();
});
onUnmounted(stopLyricFollow);
function seekToLine(line: LyricLine) {
  if (audioRef.value) audioRef.value.currentTime = line.time;
  playerStore.seek(line.time);
}

// NetEase tracks carry a `netease:<songId>` ref instead of a URL; the
// playable URL is signed and short-lived, so resolve it at the moment
// the track becomes current. Guarded by re-checking the store's
// current song after the await, so a slow lookup for a skipped track
// never overwrites the new track's source.
async function resolvePlayableSrc(src: string): Promise<string> {
  const sourceRef = parseSourceRef(src)
  if (!src.startsWith('netease:') && !sourceRef) return src
  try {
    const result = src.startsWith('netease:')
      ? await neteaseApi.songUrl(Number(src.slice('netease:'.length)))
      : await sourceApi.songUrl(sourceRef!.server, sourceRef!.id)
    if (result?.cover) playerStore.setResolvedCover(src, result.cover)
    if (result?.url) {
      unavailableStreak = 0
      playerStore.markCoverChecked(src)
      return result.url
    }
  } catch (error) {
    console.error('[AlbumPlayer] URL resolution failed:', error)
  }
  playerStore.markCoverChecked(src)
  return ''
}

// Consecutive unavailable tracks; if a whole album is unplayable
// (e.g. all VIP with no login) stop instead of skipping forever.
let unavailableStreak = 0

// One-shot restore/anchor state for the current route
const appliedRouteKey = ref('');

// --- Load Album Data --- (Runs when albumId changes or library is loaded)
watchEffect(async () => {
  const explicitId = route.params.albumId as string | undefined;
  let id = albumId.value;
  // /playing has no album id: it means "whatever is playing now".
  // If the store already holds an album — e.g. a NetEase search queue
  // or collection the user just picked — keep it; only when nothing
  // is queued fall back to the last played album, else the first.
  if (!explicitId && !id) {
    if (currentAlbumFromStore.value) {
      localCurrentAlbum.value = currentAlbumFromStore.value;
      return;
    }
    id = readLastPlayed()?.albumId || 'first';
  }

  // Ensure the music library is loaded
  if (!libraryStore.isLoaded) {
    console.log('[AlbumPlayer] watchEffect: Library not loaded, fetching...');
    await libraryStore.fetchLibrary();
  }
  
  // If the ID is 'first', load the first album
  if (id === 'first' && libraryStore.isLoaded) {
    console.log('[AlbumPlayer] watchEffect: Loading first album');
    const albums = libraryStore.getAllAlbums;
    if (albums.length > 0) {
      const firstAlbum = albums[0];
      console.log(`[AlbumPlayer] watchEffect: First album found: ${firstAlbum.title} (${firstAlbum.id})`);
      localCurrentAlbum.value = firstAlbum;
      if (!currentAlbumFromStore.value || currentAlbumFromStore.value.id !== firstAlbum.id) {
        console.log("[AlbumPlayer] watchEffect: Calling playerStore.loadAlbum with first album");
        playerStore.loadAlbum(firstAlbum);
      }
    } else {
      console.log('[AlbumPlayer] watchEffect: No albums found in library');
    }
  } 
  // If there's another ID, try to load the album by ID
  else if (id && id !== 'first' && libraryStore.isLoaded) {
    console.log(`[AlbumPlayer] watchEffect: Loading album data for ID: ${id}`);
    const albumData = await libraryStore.getAlbumById(id);
    if (albumData) {
      localCurrentAlbum.value = albumData; // Set local ref first for template display
      if (!currentAlbumFromStore.value || currentAlbumFromStore.value.id !== albumData.id) {
          console.log("[AlbumPlayer] watchEffect: Calling playerStore.loadAlbum");
          playerStore.loadAlbum(albumData); // Load album into the player store
      }
    } else if (explicitId) {
      // A shared /album/:albumId link with an unknown id goes back home
      // (DESIGN.md §5.1) instead of silently playing something else.
      console.log(`[AlbumPlayer] watchEffect: Album with ID ${id} not found, redirecting home`);
      router.replace('/');
    } else {
      console.log(`[AlbumPlayer] watchEffect: Album with ID ${id} not found, loading first album instead`);
      const albums = libraryStore.getAllAlbums;
      if (albums.length > 0) {
        const firstAlbum = albums[0];
        localCurrentAlbum.value = firstAlbum;
        playerStore.loadAlbum(firstAlbum);
      }
    }
  }
});

// Apply the ?track=n anchor or restore the last-played position, once per
// route, after the album lands in the player store. Never autoplays.
watch([() => playerStore.currentAlbum, () => route.fullPath], () => {
  const album = playerStore.currentAlbum;
  if (!album) return;
  const key = `${route.fullPath}::${album.id}`;
  if (appliedRouteKey.value === key) return;
  appliedRouteKey.value = key;

  const trackParam = Number(route.query.track);
  if (Number.isInteger(trackParam) && trackParam >= 1) {
    playerStore.selectTrack(trackParam - 1);
    return;
  }
  if (!route.params.albumId) {
    // Returning to /playing mid-session (the now-playing pill):
    // on the reference this is a pure route change, so when a
    // track is already loaded the saved record must NOT be
    // re-applied — re-selecting/re-seeking here restarts the
    // song (a NetEase track even re-resolves its signed URL)
    // and can pause it outright. The restore below is only
    // for cold landings, with nothing loaded yet this session.
    if (playerStore.isTrackLoaded) return;
    const last = readLastPlayed();
    if (last && last.albumId === album.id) {
      playerStore.selectTrack(last.trackIndex);
      playerStore.seek(last.currentTime);
    }
  }
});

// Keep the last-played record fresh as tracks change
watch(() => playerStore.currentTrackIndex, () => playerStore.saveLastPlayed());

// --- Sync Audio Element with Store State ---

// Sync the audio element when the current song changes. Also
// called once on mount: a song queued BEFORE this view mounted
// (e.g. picked on the NetEase search page, then routed here)
// never trips the watcher.
async function syncAudioToSong(newSong: Song | null) {
  if (audioRef.value && newSong?.src) {
    const playableSrc = await resolvePlayableSrc(newSong.src)
    if (!playableSrc) {
      if (together.active) {
        // The room decides: enough members failing moves everyone on.
        together.reportPlayError();
        return;
      }
      // Unavailable (VIP without login, removed, or lookup failed):
      // skip forward instead of sitting on a dead source — unless the
      // whole album is unavailable, in which case stop.
      console.warn('[AlbumPlayer] Track unavailable, skipping:', newSong.src)
      unavailableStreak++
      const trackCount = playerStore.currentAlbum?.songs.length ?? 0
      if (playerStore.currentSong?.src === newSong.src) {
        if (trackCount > 0 && unavailableStreak >= trackCount) {
          unavailableStreak = 0
          playerStore.pause()
        } else {
          playerStore.nextTrack()
        }
      }
      return
    }
    if (playerStore.currentSong?.src !== newSong.src) return // superseded while resolving
    console.log(`[AlbumPlayer] watch currentSong: Setting audio src to ${playableSrc}`);
    const newSrcUrl = new URL(playableSrc, window.location.origin).toString();
    if (!audioRef.value.src || audioRef.value.src !== newSrcUrl) {
        // Check if the track has changed
        if (previousTrackIndex.value !== currentTrackIndex.value) {
          // Update the previous track index
          previousTrackIndex.value = currentTrackIndex.value;
          // Don't reset hasStartedPlaying on track change, to keep the tone arm from jumping back to the start
        }
        
        audioRef.value.src = playableSrc;
        audioRef.value.load(); // Important: load the new source
        console.log('[AlbumPlayer] Audio source loaded:', playableSrc);
        
        // Delay playback slightly to ensure the audio has loaded
        if (playerStore.isPlaying) {
            setTimeout(() => {
                if (audioRef.value && playerStore.isPlaying) {
                    console.log('[AlbumPlayer] Attempting to play after source change');
                    audioRef.value.play().catch(error => {
                        console.error("Audio play failed after src change:", error);
                        // If playback fails, update the state
                        playerStore.pause();
                    });
                }
            }, 100); // A short delay to ensure the audio is ready
        }
    }
  } else if (audioRef.value && !newSong) {
      // If no song, clear src and pause
      audioRef.value.removeAttribute('src');
      audioRef.value.pause();
      console.log("[AlbumPlayer] watch currentSong: No song, cleared audio src.");
  }
}

watch(() => playerStore.currentSong, syncAudioToSong);

// Watch for changes in the playing state from the store
watch(isPlaying, (newIsPlaying) => {
  if (audioRef.value) {
    if (newIsPlaying) {
      console.log('[AlbumPlayer] watch isPlaying: Calling audio.play()');
      
      // Ensure the audio source is set
      if (playerStore.currentSong?.src && !playerStore.currentSong.src.startsWith('netease:') && (!audioRef.value.src || audioRef.value.src === '')) {
        console.log('[AlbumPlayer] Setting missing audio src before playing');
        audioRef.value.src = playerStore.currentSong.src;
        audioRef.value.load();
      }
      
      // Check if the audio is ready to play
      if (audioRef.value.readyState >= 2) { // HAVE_CURRENT_DATA or higher
        // Audio is ready, can play
        audioRef.value.play().catch(error => {
          console.error("Audio play failed:", error);
          playerStore.pause();
        });
      } else {
        // Audio is not ready yet, add an event listener to wait for it to be ready
        console.log('[AlbumPlayer] Audio not ready, waiting for canplay event');
        const canPlayHandler = () => {
          if (playerStore.isPlaying) { // Check again if playback is still needed
            audioRef.value?.play().catch(error => {
              console.error("Audio play failed after canplay:", error);
              playerStore.pause();
            });
          }
          // Remove the event listener
          audioRef.value?.removeEventListener('canplay', canPlayHandler);
        };
        audioRef.value.addEventListener('canplay', canPlayHandler);
      }
    } else {
      console.log('[AlbumPlayer] watch isPlaying: Calling audio.pause()');
      audioRef.value.pause();
      // If playback is paused, don't reset hasStartedPlaying, so it won't jump back to the start on resume
    }
  }
});

// Watch for changes in the volume from the store
// --- Volume control (vinyl skin) --------------------------------
const volumePct = computed(() => Math.round(playerStore.volume * 100));
const volumeSliderStyle = computed(() => ({
  background: `linear-gradient(90deg, #e8e2d4 ${volumePct.value}%, rgba(255, 255, 255, 0.16) ${volumePct.value}%)`,
}));
let volumeBeforeMute = 0.8;
function onVolumeInput(event: Event) {
  playerStore.setVolume(Number((event.target as HTMLInputElement).value) / 100);
}
function toggleMute() {
  if (playerStore.volume > 0) {
    volumeBeforeMute = playerStore.volume;
    playerStore.setVolume(0);
  } else {
    playerStore.setVolume(volumeBeforeMute || 0.8);
  }
}

watch(() => playerStore.volume, (newVolume) => {
    if (audioRef.value) {
        console.log(`[AlbumPlayer] watch volume: Setting audio volume to ${newVolume}`);
        audioRef.value.volume = newVolume;
    }
});

// --- Audio Element Event Handlers ---

const lastSavedSecond = ref(-1);
const handleTimeUpdate = () => {
  if (audioRef.value) {
    playerStore.updateCurrentTime(audioRef.value.currentTime);
    // Persist the resume point roughly every 5 seconds of playback
    const second = Math.floor(audioRef.value.currentTime);
    if (second % 5 === 0 && second !== lastSavedSecond.value) {
      lastSavedSecond.value = second;
      playerStore.saveLastPlayed();
    }
  }
};

const handleLoadedMetadata = () => {
  if (audioRef.value) {
    console.log(`[AlbumPlayer] handleLoadedMetadata: Duration is ${audioRef.value.duration}`);
    playerStore.updateDuration(audioRef.value.duration);
    if (together.active) together.reportDuration(audioRef.value.duration);
  }
};

const handleEnded = () => {
  if (together.active) {
    together.reportFinish();
    return;
  }
  console.log('[AlbumPlayer] handleEnded: Advancing per play mode', playerStore.playMode);
  const wasRepeatOne = playerStore.playMode === 'repeat-one';
  const advanced = playerStore.advanceOnEnded();
  playerStore.saveLastPlayed();
  // Repeat-one keeps the same song, so the currentSong watcher will not
  // reload the audio element — restart it manually.
  if (advanced && wasRepeatOne && audioRef.value) {
    audioRef.value.currentTime = 0;
    audioRef.value.play().catch(() => { /* autoplay policies */ });
  }
};

const handlePlay = () => {
    if (!playerStore.isPlaying) {
        console.log('[AlbumPlayer] handlePlay: Syncing store state to playing');
        playerStore.play(); // Sync store if play is triggered externally/automatically
    }
};

const handlePause = () => {
    if (playerStore.isPlaying) {
        console.log('[AlbumPlayer] handlePause: Syncing store state to paused');
        playerStore.pause(); // Sync store if pause is triggered externally
    }
};

const handleError = (event: Event) => {
  console.error("[AlbumPlayer] handleError: Audio error occurred", event);
  // Optionally pause the store state if an error occurs
  playerStore.pause();
};

// Handle play button click: play the needle scratch sound and toggle playback state
const handlePlayButtonClick = () => {
  // Listen Together: the press goes to the room (directly for
  // controllers, as a toast otherwise); local playback follows the
  // room state via the sync engine.
  if (together.active) {
    together.intentTogglePlay();
    return;
  }
  // Play the needle scratch sound effect
  if (scratchSoundRef.value) {
    // Reset the sound effect's playback position to ensure it starts from the beginning every time
    scratchSoundRef.value.currentTime = 0;
    // Set the volume
    scratchSoundRef.value.volume = 1.0;
    // Play the sound effect and log to console for debugging
    console.log("Playing scratch sound effect...");
    scratchSoundRef.value.play().then(() => {
      console.log("Scratch sound played successfully!");
    }).catch(error => {
      console.error("Scratch sound play failed:", error);
    });
  } else {
    console.error("Scratch sound reference is null");
  }
  
  // Ensure the current song is loaded
  if (playerStore.currentSong && audioRef.value) {
    // Ensure the audio source is set
    if (playerStore.currentSong?.src && (!audioRef.value.src || audioRef.value.src === '')) {
      console.log('[AlbumPlayer] Setting audio src before playing:', playerStore.currentSong.src);
      audioRef.value.src = playerStore.currentSong.src;
      audioRef.value.load(); // Load the audio source
    }
  }
  
  // Toggle playback state
  playerStore.togglePlayPause();
};

// Navigate to the album browse page (home is the browser now)
const navigateToAlbumBrowse = () => {
  console.log('[AlbumPlayer] Navigating to album browse');
  router.push('/');
};

// Handle record click event
const handleRecordClick = () => {
  if (suppressRecordClick) {
    suppressRecordClick = false;
    return;
  }
  console.log('[AlbumPlayer] Record clicked, isMobile:', isMobile.value);
  if (isMobile.value) {
    navigateToAlbumBrowse();
  } else {
    console.log('[AlbumPlayer] Desktop mode, calling handlePlayButtonClick');
    handlePlayButtonClick();
  }
};

// --- Drag the record to scrub: grab it and rotate — the disc
// follows the hand and the playhead follows the disc (12s per
// revolution, either direction). Inertia decays the disc after
// release, then control hands back to the CSS spin in sync. ---
const recordEl = ref<HTMLElement | null>(null);
const manualSpin = ref(false);
const manualAngle = ref(0);
const spinDelay = ref(0);
const recordSpinStyle = computed(
  () =>
    ({
      '--manual-angle': `${manualAngle.value}deg`,
      '--spin-delay': `${spinDelay.value}s`,
    }) as Record<string, string>,
);
let spinPointer: {
  cx: number; cy: number; last: number; lastT: number;
  vel: number; total: number; startedAt: number;
  scrubStart: number; scrubDeg: number; scrubAppliedAt: number;
} | null = null;

/** Move the playhead to where the hand has dragged the record:
 *  the element seeks and the store time follows, so the info
 *  box, the lyrics and the tonearm (all progress-driven) track
 *  the scrub live. */
function applyScrub(p: NonNullable<typeof spinPointer>, force = false) {
  const audio = audioRef.value;
  if (!audio) return;
  const now = performance.now();
  if (!force && now - p.scrubAppliedAt < 30) return;
  p.scrubAppliedAt = now;
  const target = scrubTargetTime(p.scrubStart, p.scrubDeg, audio.duration);
  if (together.active) {
    // The disc still spins under the hand; the room hears about the
    // drop point only, and playback lands there via the anchor.
    if (force && Number.isFinite(target)) together.intentSeek(target);
    return;
  }
  if (Math.abs(target - audio.currentTime) < 0.05) return;
  audio.currentTime = target;
  playerStore.seek(target);
}
let spinRaf: number | null = null;
let suppressRecordClick = false;

function stopSpinRaf() {
  if (spinRaf !== null) cancelAnimationFrame(spinRaf);
  spinRaf = null;
}

function handSpinBackToCss() {
  stopSpinRaf();
  spinDelay.value = spinDelayForAngle(manualAngle.value);
  if (audioRef.value) {
    audioRef.value.playbackRate = 1;
    audioRef.value.preservesPitch = true;
  }
  // Drop manual mode next frame: the CSS animation restarts at
  // --spin-delay, which is exactly the angle the hand left it at.
  requestAnimationFrame(() => {
    manualSpin.value = false;
  });
}

function onRecordPointerDown(event: PointerEvent) {
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  const el = recordEl.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  stopSpinRaf();
  if (!manualSpin.value) {
    const label = el.querySelector('.record-album-title');
    manualAngle.value = label ? angleFromMatrix(getComputedStyle(label).transform) : 0;
    manualSpin.value = true;
  }
  spinPointer = {
    cx, cy,
    last: angleFromCenter(event.clientX, event.clientY, cx, cy),
    lastT: performance.now(),
    vel: 0, total: 0, startedAt: performance.now(),
    scrubStart: audioRef.value?.currentTime ?? 0,
    scrubDeg: 0,
    scrubAppliedAt: 0,
  };
  el.setPointerCapture(event.pointerId);
}

function onRecordPointerMove(event: PointerEvent) {
  const p = spinPointer;
  if (!p) return;
  const now = performance.now();
  const angle = angleFromCenter(event.clientX, event.clientY, p.cx, p.cy);
  const d = deltaAngle(p.last, angle);
  const dt = Math.max(1, now - p.lastT);
  p.last = angle;
  p.lastT = now;
  manualAngle.value += d;
  p.total += Math.abs(d);
  p.vel = p.vel * 0.65 + ((d / dt) * 1000) * 0.35;
  // Rotating the record scrubs the song: the playhead follows
  // the accumulated drag angle (either direction, playing or
  // paused — cueing works too).
  p.scrubDeg += d;
  applyScrub(p);
}

function onRecordPointerUp() {
  const p = spinPointer;
  if (!p) return;
  spinPointer = null;
  const wasClick = p.total < 6 && performance.now() - p.startedAt < 300;
  if (wasClick) {
    handSpinBackToCss();
    return; // the click event that follows performs the usual action
  }
  suppressRecordClick = true;
  applyScrub(p, true); // land the playhead exactly where the hand stopped
  // Inertia: the disc keeps the hand's velocity and decays
  // visually; the audio stays where the scrub left it, and once
  // the disc settles the CSS spin takes over again.
  let vel = p.vel;
  let lastT = performance.now();
  const tick = () => {
    const now = performance.now();
    const dt = Math.min(50, now - lastT);
    lastT = now;
    vel *= Math.exp(-dt / 380);
    manualAngle.value += (vel * dt) / 1000;
    if (playerStore.isPlaying) {
      if (Math.abs(vel) <= 200) {
        handSpinBackToCss();
        return;
      }
    } else if (Math.abs(vel) < 8) {
      spinRaf = null;
      return;
    }
    spinRaf = requestAnimationFrame(tick);
  };
  spinRaf = requestAnimationFrame(tick);
}

// If playback starts while the disc sits at a hand-left angle, resume
// the CSS spin from that angle.
watch(
  () => playerStore.isPlaying,
  (playing) => {
    if (playing && manualSpin.value && !spinPointer && spinRaf === null) {
      handSpinBackToCss();
    }
  },
);

// The shared audio element's events, wired imperatively now
// that the element itself is rendered by App.vue. The handlers
// must stay attached while this view is deactivated (browse
// page): timeupdate/pause/ended keep the store honest while
// the song plays on across pages.
const audioEventBindings: Array<[string, EventListener]> = [
  ['timeupdate', handleTimeUpdate as EventListener],
  ['loadedmetadata', handleLoadedMetadata as EventListener],
  ['ended', handleEnded as EventListener],
  ['play', handlePlay as EventListener],
  ['pause', handlePause as EventListener],
  ['error', handleError as EventListener],
];

// --- Component Lifecycle Hooks ---
onMounted(() => {
  console.log('[AlbumPlayer] Component Mounted');
  if (audioRef.value) {
      for (const [type, handler] of audioEventBindings) {
          audioRef.value.addEventListener(type, handler);
      }
      // Initial volume sync
      audioRef.value.volume = playerStore.volume;
  }
  // A song queued before this view mounted never trips the
  // currentSong watchers — load it explicitly.
  if (playerStore.currentSong && audioRef.value && !audioRef.value.src) {
      void syncAudioToSong(playerStore.currentSong);
      void loadLyricsForSong(playerStore.currentSong);
  }
  
  // Check device type
  checkDeviceType();
  // Listen for window resize events
  window.addEventListener('resize', checkDeviceType);
});

onUnmounted(() => {
  console.log('[AlbumPlayer] Component Unmounted');
  if (audioRef.value) {
      for (const [type, handler] of audioEventBindings) {
          audioRef.value.removeEventListener(type, handler);
      }
  }
  // Remove window resize listener
  window.removeEventListener('resize', checkDeviceType);
  // Consider if we should reset the player state when leaving the page
  // playerStore.resetPlayer(); // Uncomment if desired
});

</script>

<template>
  <!-- iPod skin (site.json playerSkin: "ipod", DESIGN.md §5.1b batch 3b).
       The audio elements live in App.vue and serve both skins. -->
  <IpodPlayer v-if="isIpodSkin" />

  <!-- Body area: use specified container and styles -->
  <div v-else class="body-container flex items-center justify-center overflow-visible pt-[120px] pl-[60px] pr-[60px] pb-[60px]">
    <CoverBackdrop :src="displayCoverSrc" />
    <!-- Loading state -->
    <div v-if="!localCurrentAlbum && !currentAlbumFromStore" class="loading-state">
      <p>Loading Album...</p>
    </div>
    
    <!-- Content area - inside the body container -->
    <div v-else class="player-content" :class="{ 'enter-anim': enterAnim, 'skip-enter': flightActive }" style="overflow: visible;">
      <!-- Outer container: player-all -->
      <div class="player-all">
        <!-- Player view container: player-view -->
        <div class="player-view" style="overflow: visible;">
          <!-- Album cover container: cover -->
          <div ref="coverWrapRef" class="cover" style="overflow: visible;">
            <router-link to="/" class="cover-link">
              <img
                v-show="!coverBroken"
                :src="displayCoverSrc"
                :alt="(localCurrentAlbum || currentAlbumFromStore)?.title"
                class="album-cover"
                ref="coverImgRef"
                @error="coverBroken = true"
              >
              <div v-if="coverBroken" class="album-cover album-cover-fallback" aria-hidden="true">♪</div>
            </router-link>
          </div>

          <!-- Record and tone arm container: player-record -->
          <div ref="recordRef" class="player-record" :class="{ 'playing': playerStore.isPlaying }"
               :style="{ '--album-cover-url': `url('${displayCoverSrc}')` }">
            <!-- Record combination container -->
            <div
              class="record-container"
              ref="recordEl"
              :class="{ 'manual-spin': manualSpin }"
              :style="recordSpinStyle"
              @click="handleRecordClick"
              @pointerdown="onRecordPointerDown"
              @pointermove="onRecordPointerMove"
              @pointerup="onRecordPointerUp"
              @pointercancel="onRecordPointerUp"
            >
              <img src="@/assets/record.svg" alt="Vinyl Record" class="vinyl-svg" draggable="false" />
              <!-- The light spot lives in its own layer and never
                   rotates: on a real turntable the reflection is
                   fixed by the room light while the grooves turn
                   underneath it. -->
              <img src="@/assets/record-gloss.svg" alt="" aria-hidden="true" class="vinyl-gloss" draggable="false" />
              <!-- Record label area -->
              <div class="record-album-title">
                <div class="record-label-top">
                  <span class="album-title-text">{{ (localCurrentAlbum || currentAlbumFromStore)?.title }}</span>
                </div>
                <div class="record-label-bottom">
                  <span class="album-year-text">{{ (localCurrentAlbum || currentAlbumFromStore)?.year }}</span>
                </div>
              </div>
              <!-- Record spindle -->
              <div class="record-axis"></div>
            </div>
            <div ref="armRef" class="tone-arm" 
              :style="{ transform: `rotate(${toneArmRotation}deg)` }" 
              @click.stop="handlePlayButtonClick"
              title="Click to Play/Pause">
              <img src="@/assets/Tone Arm.svg" alt="Tone Arm" class="tone-arm-svg" />
            </div>
          </div>
        </div>

        <!-- Playback control buttons container: player-button -->
        <div ref="controlsRef" class="player-button">
          <!-- Center Play/Pause button -->
          <button 
            @click="handlePlayButtonClick" 
            :disabled="totalTracks === 0" 
            class="play-button">
            <img :src="playButtonSvg" width="75" height="60" alt="Play/Pause Button">
          </button>

          <!-- Track info container -->
          <div class="info-container" title="选择曲目" @click="panelTab = panelTab === 'tracks' ? null : 'tracks'">
            <!-- Outer frame SVG -->
            <img :src="infoOuterSvg" class="info-frame" width="160" height="70" alt="Info Frame">
            
            <div class="info">
              <p class="track-number">Track: {{ currentTrackIndex + 1 }}/{{ totalTracks }}</p>
              <h2 class="track-title">
                {{ currentSong?.title ?? 'No Track Loaded' }}
              </h2>
            </div>
          </div>

          <!-- Previous/Next buttons container -->
          <div class="nav-buttons-container">
            <!-- Outer frame SVG -->
            <img :src="playButtonOuterSvg" class="nav-buttons-frame" width="75" height="60" alt="Button Frame">
            
            <!-- Previous button -->
            <button 
              @click="onPrevTrack" 
              :disabled="totalTracks === 0" 
              class="prev-button">
              <img :src="prevButtonSvg" width="67" height="25" alt="Previous Button" style="width: 100%; height: 100%; object-fit: contain;">
            </button>
            
            <!-- Next button -->
            <button 
              @click="onNextTrack" 
              :disabled="totalTracks === 0" 
              class="next-button">
              <img :src="nextButtonSvg" width="67" height="25" alt="Next Button" style="width: 100%; height: 100%; object-fit: contain;">
            </button>
          </div>

          <!-- Play mode toggle: 顺序 / 单曲循环 / 随机. Framed with
               the same hardware plate as the other controls so it
               reads as part of the deck, not an overlay pill. -->
          <div class="mode-container">
            <img :src="playButtonOuterSvg" class="mode-frame" width="75" height="60" alt="" aria-hidden="true">
            <button
              @click="playerStore.cyclePlayMode"
              class="play-mode-button"
              :title="'播放模式：' + PLAY_MODE_LABELS[playerStore.playMode]">
              <span class="mode-caption">MODE</span>
              <span class="mode-label">{{ PLAY_MODE_LABELS[playerStore.playMode] }}</span>
            </button>
          </div>

          <!-- Volume: mute toggle + slider. Writes playerStore.volume,
               the same store the iPod wheel drives; AlbumPlayer's
               watcher applies it to the audio element. -->
          <div class="volume-control">
            <button class="volume-icon" @click="toggleMute" :title="playerStore.volume === 0 ? '取消静音' : '静音'" aria-label="静音切换">
              <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
                <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" />
                <path v-if="playerStore.volume === 0" d="M16 9l6 6M22 9l-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none" />
                <path v-else-if="playerStore.volume < 0.5" d="M16.5 8.5a5 5 0 0 1 0 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none" />
                <template v-else>
                  <path d="M16.5 8.5a5 5 0 0 1 0 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none" />
                  <path d="M19 6a8.5 8.5 0 0 1 0 12" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none" />
                </template>
              </svg>
            </button>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              :value="volumePct"
              :style="volumeSliderStyle"
              @input="onVolumeInput"
              class="volume-slider"
              aria-label="音量"
            />
            <span class="volume-pct">{{ volumePct }}%</span>
          </div>
        </div>

        <!-- Current lyric line, always visible when the track has
             synced lyrics (the full panel stays behind the toggle). -->
        <div v-if="playerStore.lyricLines.length" class="now-lyric-slot">
          <div v-if="currentLyric" class="now-lyric">
            <p>{{ currentLyric.text }}</p>
            <small v-if="currentLyric.translation">{{ currentLyric.translation }}</small>
          </div>
        </div>
      </div>
    </div>
  </div> <!-- End body-container -->

  <!-- The audio elements are rendered by App.vue (session-level);
       this view borrows them via utils/audioElements. -->

  <!-- Track list + lyrics: deck-style toggles, bottom right.
       Both live in ONE tabbed panel on the right; its height
       hugs the content instead of stretching full-screen. -->
  <div v-if="!isIpodSkin" class="player-toggles">
    <button
      class="lyrics-toggle"
      :class="{ active: panelTab === 'tracks' }"
      @click="togglePanel('tracks')"
    >曲目</button>
    <button
      v-if="playerStore.lyricLines.length"
      class="lyrics-toggle"
      :class="{ active: panelTab === 'lyrics' }"
      @click="togglePanel('lyrics')"
    >歌词</button>
    <button
      class="lyrics-toggle"
      :class="{ active: currentSongFavorited }"
      :title="currentSongFavorited ? '取消收藏' : '收藏这首'"
      @click="onToggleFavorite"
    >{{ currentSongFavorited ? '♥ 已收藏' : '♡ 收藏' }}</button>
    <button
      v-if="siteStore.config.togetherEnabled"
      class="lyrics-toggle"
      :class="{ active: together.active }"
      @click="onTogetherToggle"
    >{{ together.active ? `一起听 · ${together.onlineCount}人` : '一起听' }}</button>
  </div>
  <aside v-if="panelTab !== null && !isIpodSkin" class="lyrics-panel">
    <div v-if="playerStore.lyricLines.length" class="panel-tabs">
      <button :class="{ active: panelTab === 'tracks' }" @click="panelTab = 'tracks'">曲目</button>
      <button :class="{ active: panelTab === 'lyrics' }" @click="panelTab = 'lyrics'">歌词</button>
    </div>
    <template v-if="panelTab === 'tracks'">
      <div class="lyrics-head">
        <p class="lyrics-title">{{ playerStore.currentAlbum?.title }}</p>
        <p class="lyrics-sub">{{ playerStore.currentAlbum?.artist }} · 共 {{ playerStore.currentAlbum?.songs.length ?? 0 }} 首</p>
      </div>
      <div ref="tracksPanel" class="tracks-scroll">
        <button
          v-for="(song, index) in playerStore.currentAlbum?.songs ?? []"
          :key="index"
          class="track-row"
          :class="{ active: index === playerStore.currentTrackIndex }"
          @click="pickTrack(index)"
        >
          <span class="track-no">{{ index === playerStore.currentTrackIndex ? '▶' : index + 1 }}</span>
          <span class="track-name">{{ song.title }}</span>
        </button>
      </div>
    </template>
    <template v-else>
      <div class="lyrics-head">
        <p class="lyrics-title">{{ playerStore.currentSong?.title }}</p>
        <p class="lyrics-sub">{{ playerStore.currentAlbum?.artist }}<span v-if="playerStore.currentAlbum?.title"> · {{ playerStore.currentAlbum.title }}</span></p>
      </div>
      <div ref="lyricsPanel" class="lyrics-scroll" @wheel="holdLyricFollow" @touchmove="holdLyricFollow">
        <button
          v-for="(line, index) in playerStore.lyricLines"
          :key="index"
          class="lyric-line"
          :class="{ active: index === activeLine }"
          @click="seekToLine(line)"
        >
          <span>{{ line.text }}</span>
          <small v-if="line.translation">{{ line.translation }}</small>
        </button>
      </div>
    </template>
  </aside>

</template>

<style scoped>

/* Body container styles */
.body-container {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  /* No extra padding-top needed, as pt-[130px] is already added in the template */
}

/* Correct the layout inside the body container */
.player-content {
  /* Above the CoverBackdrop wash (z-index 0). */
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  position: relative; /* Add relative positioning for child element positioning */
  min-width: 725px; /* Ensure the content area is wide enough */
}

/* Album cover container */
.cover {
  position: absolute;
  z-index: 1; /* Lower z-index than the player */
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  left: -30px; /* The reference's cover offset within the stage */
  top: -10px;
  cursor: pointer; /* Show hand cursor on hover */
}

.cover-link {
  display: block;
  cursor: pointer; /* Show hand cursor on hover */
}

/* Add album cover hover effect */
.cover-link:hover .album-cover {
  transform: rotate(-5deg) translateY(-15px); /* Maintain rotation angle, move up 15px */
  box-shadow: 0 16px 24px rgba(0, 0, 0, 0.4); /* Enhance shadow effect */
  filter: brightness(1.1); /* Increase brightness */
  opacity: 1; /* Increase opacity */
}
.album-cover-fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(145deg, #2a2a2e, #17171a);
  color: rgba(255, 255, 255, 0.35);
  font-size: 96px;
}

/* Album cover */
.album-cover {
  /* The reference's player cover is 380x380 — the same size as
     the flyer's centre pose, so the landing is a pure glide
     and rotation with no shrink at touchdown. */
  width: 380px;
  height: 380px;
  object-fit: cover;
  border-radius: 2px;
  box-shadow: 0 8px 16px rgba(0, 0, 0, 0.3);
  margin-bottom: 0; /* Remove bottom margin */
  transform: rotate(-5deg) translateY(0); /* Rotate 5 degrees counter-clockwise, initial position not shifted up */
  transition: all 0.2s ease; /* Add transition effect, extend duration for smoother animation */
}

/* Direct-entry choreography, ported from the reference player
   (coverSlideIn/coverRotateIn + slideOutOfSleeve, .6s
   ease-in-out). The browse<->player flights and the exit are
   WAAPI in the script above, as in the reference. */
.enter-anim .cover { animation: nd-cover-enter 0.6s ease-in-out; }
.enter-anim .player-record { animation: nd-sleeve-out 0.6s ease-in-out; }
@keyframes nd-cover-enter {
  from { transform: translateX(200px) rotate(5deg); }
  to { transform: translateX(0) rotate(0deg); }
}
@keyframes nd-sleeve-out {
  from { transform: translate(-140px, -10px); }
  to { transform: translate(0, 0); }
}
/* While the browse cover is flying here, the real cover waits
   invisible underneath the overlay. */
.skip-enter .album-cover { visibility: hidden; }

/* Album title removed */

/* Player view container */
.player-view {
  display: flex;
  position: relative;
  width: 725px; /* Increase width to accommodate overlapping cover and record */
  height: 380px;
  align-items: center;
  justify-content: center;
  z-index: 2; /* Ensure player is above the cover */
}

/* Outer container: entire player */
.player-all {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  margin: 0 auto; /* Horizontally center */
  width: 100%; /* Full width */
}

/* Inner container: record and tone arm */
.player-record {
  position: absolute;
  right: 0; /* Position the record container on the right */
  width: 450px; /* Width remains unchanged */
  height: 380px;
  border-radius: 8px;
  padding: 10px;
  z-index: 3; /* Ensure record is above the cover */
}

/* Record combination container styles */
.record-container {
  position: relative;
  width: 380px;
  height: 380px;
  margin: 0 auto;
  display: flex;
  justify-content: center;
  align-items: center;
  /* Remove container's rotation animation */
  cursor: pointer; /* Indicates clickable */
  touch-action: none; /* Pointer drags spin the record instead of scrolling */
  user-select: none;
  -webkit-user-select: none;
  transition: transform 0.2s ease, filter 0.2s ease; /* Add transition effect */
}

/* Native image dragging would cancel the pointer gesture (pointercancel). */
.record-container img {
  -webkit-user-drag: none;
}

/* Drag-to-spin: while the hand drives the record, the CSS animation
   is off and the disc follows --manual-angle exactly. */
.record-container.manual-spin .vinyl-svg,
.record-container.manual-spin .record-album-title {
  animation: none;
  transition: none;
  transform: rotate(var(--manual-angle, 0deg));
}

/* Desktop mode vinyl record hover effect */
@media (min-width: 768px) {
  .record-container:hover .vinyl-svg {
    filter: drop-shadow(-15px 10px 20px rgba(0, 0, 0, 0.8)) brightness(1.1); /* Highlight effect */
  }
}

.vinyl-gloss {
  position: absolute;
  width: 380px;
  height: 380px;
  z-index: 3; /* above the grooves, below the label (z 4) */
  pointer-events: none;
  -webkit-user-drag: none;
}

.vinyl-svg {
  position: absolute;
  width: 380px;
  height: 380px;
  filter: drop-shadow(-15px 10px 20px rgba(0, 0, 0, 0.8)); /* Add double shadow effect */
  transition: transform 0.2s ease, filter 0.2s ease; /* Add transition effect */
  /* The disc itself turns — it previously had no animation
     at all, so only the label spun and the grooves/sheen
     sat still. Same 20s cycle, same --spin-delay phase
     hand-off as the label, so the two stay in lockstep
     (including after a drag-to-spin release). */
  animation: rotate 20s linear infinite;
  animation-delay: var(--spin-delay, 0s);
  animation-play-state: paused;
}

/* Record label area styles */
.record-album-title {
  position: absolute;
  width: 120px;
  height: 120px;
  border-radius: 50%;
  background-color: #f3f3f3;
  z-index: 4; /* Positioned above the record */
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  align-items: center;
  text-align: center;
  padding: 0;
  overflow: hidden;
  animation: rotate 20s linear infinite;
  animation-delay: var(--spin-delay, 0s);
  animation-play-state: paused;
}

/* Top label area (Album Title) */
.record-label-top {
  width: 72%;
  padding: 5px;
  margin-top: 20px;
}

/* Bottom label area (Year) */
.record-label-bottom {
  width: 100%;
  padding: 5px;
  margin-bottom: 15px;
}

/* Album title text styles */
.album-title-text {
  font-family: 'Noto Serif SC', serif;
  font-size: 10px;
  font-weight: 600;
  color: #000;
  line-height: 1.2;
  display: -webkit-box;
  display: box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
  max-height: 30px;
}

/* Year text styles */
.album-year-text {
  font-family: 'Noto Serif SC', serif;
  font-size: 10px;
  font-weight: 600;
  color: #000;
  line-height: 1.2;
  display: inline-block;
  transform: rotate(180deg); /* Rotate 180 degrees to invert the text */
}

/* Record spindle styles */
.record-axis {
  position: absolute;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background-color: #000000;
  z-index: 5; /* Positioned above the record label area */
  /* Spindle does not rotate */
  animation: none !important;
}

/* Control rotation animation of the record label area */
.player-record.playing .record-album-title,
.player-record.playing .vinyl-svg {
  animation-play-state: running;
}

@keyframes rotate {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.tone-arm {
  position: absolute;
  top: 10px;
  right: 20px; /* Adjust position to be clearly inside the container */
  transform-origin: 78.82% 20.28%; /* Set rotation origin to the right side of the tone arm (red arrow position) */
  z-index: 6; /* Ensure tone arm is above all other elements */
  transition: transform 0.5s ease, filter 0.2s ease; /* Add smooth transition effect */
  display: inline-block; /* Make container fit its content size */
  line-height: 0; /* Remove line-height gap */
  font-size: 0; /* Remove text gap */
  cursor: pointer; /* Cursor becomes pointer, indicating it's clickable */
}

.tone-arm-svg {
  width: 85px; /* 180px * 0.4 = 72px */
  height: auto;
  display: block; /* Remove image bottom gap */
}

/* Tone arm hover effect */
.tone-arm:hover {
  filter: brightness(1.1) drop-shadow(0 0 3px rgba(255, 255, 255, 0.047)); /* Highlight effect */
}

/* Track info container */
.info {
  display: flex;
  flex-direction: column;
  align-items: flex-start; /* Left align */
  justify-content: center;
  width: 160px; /* Fixed width */
  height: 60px; /* Fixed height */
  /* Center position */
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  background-color: rgba(0, 0, 0, 0.7); /* Black background */
  border-radius: 5px; /* Rounded corners */
  box-sizing: border-box; /* Ensure padding doesn't change element size */
}

/* Track info container */
.info-container {
  position: relative;
  width: 160px;
  height: 60px;
  display: flex;
  justify-content: center;
  align-items: center;
}

/* Outer frame styles */
.info-frame {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  z-index: 1;
  pointer-events: none;
}

/* Track info */
.info {
  position: absolute;
  z-index: 2;
  padding: 0 0 0 15px; /* 10px from the left of the container */
  width: 156px;
  height: 56px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: flex-start; /* Left align */
  text-align: left;
}

.track-number {
  color: #9ca3af;
  margin: 2px 0;
  font-size: 14px;
  font-family: 'WenQuanYiBitmapSong', monospace; /* WenQuanYi Bitmap Song font */
  width: 100%;
  text-align: left;
  letter-spacing: 0.5px; /* Increase letter spacing for a more pixelated feel */
}

.track-title {
  color: white;
  font-size: 14px; /* Reduce font size, same as track */
  font-weight: 600;
  margin: 2px 0;
  text-align: left; /* Left align */
  max-width: 140px; /* Adjust to fit the new container */
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-family: 'WenQuanYiBitmapSong', monospace; /* WenQuanYi Bitmap Song font */
  width: 100%;
  letter-spacing: 0.5px; /* Increase letter spacing for a more pixelated feel */
}

/* Inner container: playback control buttons */
.player-button {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  /* Aligned to the stage above (725px) with the five clusters
     spread edge to edge — but NO backing plate: the clusters
     float on the backdrop like the reference deck, so the
     rotated cover's corner can dip into the gaps and the blurred
     backdrop shows through instead of hitting a solid bar.
     The seam is 18px: the cover's corner dips only ~6px below
     the stage box in the reference geometry — a stray inline
     padding-top: 25px on the cover wrapper (initial-commit
     leftover, not in the reference) used to push it 25px lower,
     31px past the stage, and straight into this deck. */
  width: 725px;
  max-width: 94vw;
  gap: 8px 12px;
  padding: 0;
  margin-top: 18px;
  box-sizing: border-box;
  position: relative; /* Provide a reference point for absolutely positioned inner elements */
  min-height: 60px; /* Ensure height is sufficient to contain the info container */
}
@media (max-width: 980px) {
  /* Too narrow for one row: wrap centred instead of spreading. */
  .player-button { justify-content: center; }
}
.player-button > * { flex: none; }

/* Skeuomorphic play/pause button */
.play-button {
  margin: 0;
  width: 75px; /* Calculated based on original ratio: (60/66)*82 is approx 75 */
  height: 60px; /* Adjust to 60px */
  border: none;
  cursor: pointer;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
  padding: 0;
  outline: none;
  align-self: flex-end; /* Align to the bottom of the parent container */
}

.play-button:hover {
  opacity: 0.9;
}

.play-button:active {
  transform: translateY(1px);
}

.play-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.play-icon, .pause-icon {
  width: 40px;
  height: 40px;
  fill: white;
}

/* Play mode + volume: part of the hardware deck. Both sit on the
   same dark plates (#232323, rx 5, inner shadow) as the START/STOP
   and PREV/NEXT frames instead of floating pills. */
.mode-container {
  position: relative;
  width: 75px;
  height: 60px;
  margin: 0;
  align-self: flex-end;
  flex: none;
}
.mode-frame {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 1;
  pointer-events: none;
}
.play-mode-button {
  position: relative;
  z-index: 2;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  background: transparent;
  border: none;
  cursor: pointer;
  color: #e8e2d4;
  transition: opacity 0.2s ease;
}
.play-mode-button:hover { opacity: 0.88; }
.play-mode-button:active { transform: translateY(1px); }
.mode-caption {
  font-size: 8px;
  letter-spacing: 0.22em;
  color: rgba(232, 226, 212, 0.55);
  margin-left: 0.22em;
}
.mode-label {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.08em;
  white-space: nowrap;
}

.volume-control {
  align-self: flex-end;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 60px;
  margin: 0;
  padding: 0 14px;
  box-sizing: border-box;
  border-radius: 5px;
  background: #232323;
  box-shadow: inset 0 2px 6px rgba(0, 0, 0, 0.75), inset 0 -1px 0 rgba(255, 255, 255, 0.08), 0 1px 3px rgba(0, 0, 0, 0.4);
  color: #e8e2d4;
}
.volume-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: none;
  color: #e8e2d4;
  cursor: pointer;
  padding: 2px;
  /* 21px was a fiddly target; 28px keeps the glyph, grows the hit area. */
  min-width: 28px;
  min-height: 28px;
}
.volume-icon:hover { color: #fff; }
/* Mixer-style linear fader: a rectangular metal slider with a
   centre notch, not a round web thumb. */
.volume-slider {
  -webkit-appearance: none;
  appearance: none;
  width: 110px;
  height: 4px;
  border-radius: 2px;
  box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.8);
  outline: none;
  cursor: pointer;
}
.volume-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 13px;
  height: 24px;
  border-radius: 2px;
  background: linear-gradient(90deg, #c9c9c9 0%, #f4f4f4 42%, #5a5a5a 50%, #f4f4f4 58%, #b5b5b5 100%);
  border: 1px solid rgba(0, 0, 0, 0.65);
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.55);
}
.volume-slider::-moz-range-thumb {
  width: 13px;
  height: 24px;
  border-radius: 2px;
  background: linear-gradient(90deg, #c9c9c9 0%, #f4f4f4 42%, #5a5a5a 50%, #f4f4f4 58%, #b5b5b5 100%);
  border: 1px solid rgba(0, 0, 0, 0.65);
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.55);
}
.volume-pct {
  font-family: 'WenQuanYiBitmapSong', monospace;
  font-size: 0.78rem;
  color: #e8e2d4;
  min-width: 36px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.now-lyric-slot { min-height: 52px; display: flex; align-items: flex-start; justify-content: center; margin-top: 16px; }
.now-lyric { text-align: center; font-family: 'WenQuanYiBitmapSong', monospace; color: #f5eeda; text-shadow: 0 2px 10px rgba(0, 0, 0, 0.55); }
.now-lyric p { font-size: 1.02rem; line-height: 1.5; }
.now-lyric small { display: block; font-size: 0.82rem; color: rgba(245, 238, 218, 0.72); margin-top: 2px; }


/* Navigation buttons container */
.nav-buttons-container {
  position: relative;
  margin: 0;
  width: 75px; /* Same width as the play button */
  height: 60px; /* Same height as the play button */
  display: flex;
  flex-direction: column; /* Vertical layout */
  justify-content: space-between; /* Space-between to ensure buttons are flush with container edges */
  align-items: center; /* Horizontally center */
  align-self: flex-end; /* Align to the bottom within the parent container */
  padding: 4px 0; /* 4px padding top and bottom */
  box-sizing: border-box; /* Ensure padding is included in total height */
  max-width: 450px; /* Limit max width */
  left: 0; /* Reset potential positioning */
  right: 0; /* Reset potential positioning */
}

/* Outer frame styles */
.nav-buttons-frame {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 1;
  pointer-events: none;
}

/* Previous/Next button styles */
.prev-button, .next-button {
  position: relative;
  z-index: 2;
  background: transparent; /* Remove background color */
  border: none;
  padding: 0;
  margin: 0;
  cursor: pointer;
  width: 67px; /* Same width as container */
  height: 25px; /* Adjust height to fit container */
  display: flex;
  align-items: stretch; /* Ensure child elements stretch to fill the container */
  justify-content: stretch; /* Ensure child elements stretch to fill the container */
  transition: opacity 0.2s ease;
  outline: none;
  overflow: visible; /* Allow content to overflow to show the full SVG */
  border-radius: 0; /* Remove potential border-radius */
}

/* Remove extra margin from buttons, controlled by container padding */
.prev-button, .next-button {
  margin: 0;
}

.prev-button:hover, .next-button:hover {
  opacity: 0.9;
}

.prev-button:active, .next-button:active {
  opacity: 0.8;
  transform: translateY(1px);
}

.prev-button:disabled, .next-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* Loading state */
.loading-state {
  display: flex;
  justify-content: center;
  align-items: center;
  width: 100%;
  height: 300px;
}

.loading-state p {
  color: white;
  font-size: 20px;
}

/* Responsive adjustments */
/* Styles for medium screen devices */
@media (max-width: 767px) {
  .body-container {
    padding-top: 80px;
    padding-left: 0;
    padding-right: 0;
    display: flex;
    justify-content: center;
  }
  
  .player-all {
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: calc((100vh - 580px)/3); /* Add adaptive spacing */
  }
  
  .player-button {
    margin: 0 auto;  /* Horizontally center */
    transform: scale(0.9);
    width: 90%;  /* Adjust width to fit mobile */
    justify-content: center;  /* Center inner elements */
    padding: 10px 0;  /* Remove left/right padding */
    box-sizing: border-box;  /* Ensure padding is included in total width */
    max-width: 500px;  /* Limit max width */
    left: 0;  /* Reset potential positioning */
    right: 0;  /* Reset potential positioning */
  }
  
  /* Adjust inner element margins for a more compact layout */
  .play-button {
    margin: 0 15px;
  }
  
  .info-container {
    margin: 0 15px;
  }
  
  .nav-buttons-container {
    margin: 0 15px;
  }
  
  .player-view {
    width: 450px;
    padding: 0;
    position: relative !important; /* Override absolute positioning from desktop styles */
    right: 0 !important; /* Reset right positioning */
    margin-right: 10vw !important; /* Keep a distance of 10% of the viewport width from the right edge */
  }
  .player-record {
    padding: 0;
  }
  .player-content {
    flex-direction: column;
    gap: 0;
    height: auto;
    min-height: 0;
  }

  .album-cover {
    width: 320px;
    height: 320px;
  }
  
  .album-title {
    max-width: 320px;
  }
  
  .track-title {
    max-width: 320px;
  }
  
  .record-axis {
    display: none;
  }
  
  .vinyl-svg {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    margin: auto;
    width:342px;
    height: 342px;
  }

  /* Adjust tone arm size and position */
  .tone-arm {
    top: 10px;
    right: 35px;
    transform: scale(0.9);
  }

  .tone-arm-svg {
    width: 76.5px;
  }
  
  /* Mobile-specific styles */
  /* Hide album cover container */
  .cover {
    display: none;
  }
  
  /* Hide record center label area */
  .record-album-title {
    display: none;
  }
  
  /* Center player-record on mobile */
  .player-record {
    position: relative;
    right: auto;
    left: auto;
    margin: 0 0;
    display: flex;
    justify-content: center;
    align-items: center;
  }
  
  /* Add album cover to the center of the record */
  .record-container {
    position: relative;
    width: 342px;
    height: 342px;
  }
  
  .record-container::after {
    content: "";
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    margin: auto;
    width: 108px;
    height: 108px;
    border-radius: 50%;
    background-image: var(--album-cover-url);
    background-size: cover;
    background-position: center;
    z-index: 4;
    /* Add black border */
    border: 2px solid #000;
    /* Add dark overlay */
    box-shadow: inset 0 0 20px rgba(0, 0, 0, 0.6);
    /* Slightly reduce brightness, increase contrast */
    filter: brightness(0.8) contrast(1.2);
    /* Rotate with the record */
    animation: rotate 20s linear infinite;
    animation-delay: var(--spin-delay, 0s);
    animation-play-state: paused;
  }

  /* When the record spins, the cover image spins too */
  .player-record.playing .record-container::after {
    animation-play-state: running;
  }

  /* Drag-to-spin drives the cover disc too. */
  .record-container.manual-spin::after {
    animation: none;
    transform: rotate(var(--manual-angle, 0deg));
  }
}

.player-toggles {
  position: fixed;
  right: 18px;
  bottom: 64px;
  z-index: 40;
  display: flex;
  gap: 10px;
}
.lyrics-toggle {
  background: linear-gradient(180deg, #2b2b30, #1c1c20);
  color: #e8e2d4;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  padding: 9px 18px;
  font-size: 14px;
  letter-spacing: 0.12em;
  cursor: pointer;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 6px 18px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(8px);
  transition: background 0.2s ease, color 0.2s ease;
}
.lyrics-toggle.active { background: #e8e2d4; color: #1c1c20; border-color: #e8e2d4; }
.info-container { cursor: pointer; }
.panel-tabs {
  flex: none;
  display: flex;
  gap: 6px;
  padding: 14px 16px 0;
}
.panel-tabs button {
  flex: 1;
  padding: 7px 0;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: transparent;
  color: rgba(236, 236, 240, 0.6);
  font-size: 13.5px;
  letter-spacing: 0.1em;
  cursor: pointer;
}
.panel-tabs button.active {
  background: #e8e2d4;
  border-color: #e8e2d4;
  color: #1c1c20;
  font-weight: 600;
}
.lyrics-scroll, .tracks-scroll { min-height: 0; }
.tracks-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
}
.track-row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 9px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: rgba(236, 236, 240, 0.78);
  font-size: 14.5px;
  cursor: pointer;
  text-align: left;
}
.track-row:hover { background: rgba(255, 255, 255, 0.07); color: #fff; }
.track-row.active { background: rgba(255, 255, 255, 0.06); color: #fff; font-weight: 600; }
.track-no {
  flex: none;
  width: 22px;
  text-align: center;
  font-size: 12px;
  color: rgba(236, 236, 240, 0.45);
}
.track-row.active .track-no { color: #e5483c; font-size: 11px; }
.track-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lyrics-panel {
  position: fixed;
  top: 88px;
  right: 18px;
  max-height: calc(100vh - 206px);
  width: min(400px, 92vw);
  z-index: 39;
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, rgba(26, 26, 31, 0.92), rgba(12, 12, 15, 0.95));
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 14px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.06);
  backdrop-filter: blur(18px);
  overflow: hidden;
  animation: lyrics-in 0.25s ease-out;
}
@keyframes lyrics-in {
  from { opacity: 0; transform: translateX(14px); }
  to { opacity: 1; transform: translateX(0); }
}
.lyrics-head {
  flex: none;
  padding: 18px 22px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  text-align: center;
}
.lyrics-head p { margin: 0; }
.lyrics-title {
  font-size: 17px;
  font-weight: 700;
  color: #f5eeda;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lyrics-sub {
  font-size: 12.5px;
  color: rgba(236, 236, 240, 0.5);
  margin-top: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lyrics-scroll {
  flex: 1;
  overflow-y: auto;
  /* Generous block padding so the first and last lines can also
     reach the centre while the follow-scroll rolls. */
  padding: min(34vh, 300px) 14px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  box-sizing: border-box;
  -webkit-mask-image: linear-gradient(180deg, transparent, #000 36px, #000 calc(100% - 36px), transparent);
  mask-image: linear-gradient(180deg, transparent, #000 36px, #000 calc(100% - 36px), transparent);
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.18) transparent;
}
.lyrics-scroll::-webkit-scrollbar { width: 5px; }
.lyrics-scroll::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.16); border-radius: 3px; }
.lyric-line {
  background: none;
  border: none;
  text-align: center;
  cursor: pointer;
  color: rgba(236, 236, 240, 0.38);
  font-size: 16px;
  line-height: 1.5;
  padding: 7px 12px;
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  transition: color 0.3s ease, background 0.3s ease;
}
.lyric-line:hover { background: rgba(255, 255, 255, 0.05); color: rgba(236, 236, 240, 0.75); }
.lyric-line small { font-size: 13px; color: inherit; opacity: 0.7; line-height: 1.45; }
.lyric-line.active { color: #fff; background: rgba(255, 255, 255, 0.06); font-weight: 600; }
.lyric-line.active span { color: #f5eeda; text-shadow: 0 0 18px rgba(245, 238, 218, 0.35); }
</style>

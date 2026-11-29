import { defineStore } from 'pinia';
import type { Album, Song } from '@/services/musicService';
import type { LyricLine } from '../utils/lyrics';
import { nextIndexOnEnded, PLAY_MODES, type PlayMode } from '@/utils/libraryView';

const PLAY_MODE_KEY = 'needledrop:playMode';
const LAST_PLAYED_KEY = 'needledrop:lastPlayed';

export interface LastPlayed {
  albumId: string;
  trackIndex: number;
  currentTime: number;
}

function readPlayMode(): PlayMode {
  try {
    const value = localStorage.getItem(PLAY_MODE_KEY) as PlayMode | null;
    return value && PLAY_MODES.includes(value) ? value : 'sequence';
  } catch {
    return 'sequence';
  }
}

export function readLastPlayed(): LastPlayed | null {
  try {
    const raw = localStorage.getItem(LAST_PLAYED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LastPlayed;
    return typeof parsed.albumId === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

// Define the state structure for the player
interface PlayerState {
  currentAlbum: Album | null;
  currentTrackIndex: number;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  playMode: PlayMode;
  /** Synced lyric lines for the current track (NetEase tracks),
   *  shared so both skins can render them. */
  lyricLines: LyricLine[];
  /** Per-song covers resolved at play time for online refs
   *  (song src -> cover URL), for library albums whose snapshot
   *  tracks carry no cover of their own. */
  resolvedCovers: Record<string, string>;
  /** Online refs whose cover lookup has finished (hit or miss). */
  coverChecked: Record<string, boolean>;
  /** The last per-song cover actually shown, scoped to an album:
   *  held on screen while the next song's cover is still loading,
   *  so switching tracks in a playlist does not flash the album
   *  cover between every pair of songs. */
  heldCover: { albumId: string; src: string };
}

export const usePlayerStore = defineStore('player', {
  state: (): PlayerState => ({
    currentAlbum: null,
    currentTrackIndex: -1, // Use -1 to indicate no track is loaded/selected initially
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    volume: (() => {
      // Persisted across visits; 0.8 until the listener changes it.
      try {
        const raw = localStorage.getItem('needledrop:volume')
        const saved = raw === null ? NaN : Number(raw)
        if (Number.isFinite(saved) && saved >= 0 && saved <= 1) return saved
      } catch { /* storage unavailable */ }
      return 0.8
    })(),
    playMode: readPlayMode(),
    lyricLines: [],
    resolvedCovers: {},
    coverChecked: {},
    heldCover: { albumId: '', src: '' },
  }),

  getters: {
    // Getter to get the current song object based on the index
    currentSong(state): Song | null {
      if (state.currentAlbum && state.currentTrackIndex >= 0 && state.currentTrackIndex < state.currentAlbum.songs.length) {
        return state.currentAlbum.songs[state.currentTrackIndex];
      }
      return null;
    },
    // The cover to display for the current song: the song's own
    // cover when known (queue albums carry one per song; library
    // online tracks resolve one at play time), else the album's.
    currentCoverSrc(state): string {
      const album = state.currentAlbum;
      if (!album) return '';
      const song =
        state.currentTrackIndex >= 0 && state.currentTrackIndex < album.songs.length
          ? album.songs[state.currentTrackIndex]
          : null;
      if (!song) return album.coverSrc ?? '';
      if (song.coverSrc) return song.coverSrc;
      const resolved = state.resolvedCovers[song.src];
      if (resolved) return resolved;
      // Online track whose cover has not come back yet: keep the
      // previous song's cover up instead of flashing the album
      // cover on every switch.
      if (
        /^(netease|tencent|qishui|kugou):/.test(song.src) &&
        !state.coverChecked[song.src] &&
        state.heldCover.albumId === album.id &&
        state.heldCover.src
      ) {
        return state.heldCover.src;
      }
      return album.coverSrc || '';
    },
    // Getter to check if a track is currently loaded
    isTrackLoaded(state): boolean {
      return state.currentAlbum !== null && state.currentTrackIndex !== -1;
    },
    // Formatted current time (e.g., "01:23")
    formattedCurrentTime(state): string {
      const minutes = Math.floor(state.currentTime / 60);
      const seconds = Math.floor(state.currentTime % 60);
      return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    },
    // Formatted duration (e.g., "03:45")
    formattedDuration(state): string {
      const minutes = Math.floor(state.duration / 60);
      const seconds = Math.floor(state.duration % 60);
      return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    },
  },

  actions: {
    // Action to load a new album and optionally start playing the first track
    loadAlbum(album: Album, startPlaying: boolean = false) {
      console.log(`[PlayerStore] Loading album: ${album.title}`);
      this.currentAlbum = album;
      this.currentTrackIndex = album.songs.length > 0 ? 0 : -1; // Start with the first track if available
      this.isPlaying = startPlaying && this.currentTrackIndex !== -1;
      this.currentTime = 0;
      this.duration = 0; // Reset duration, actual duration comes from the audio element
      // TODO: Trigger actual audio loading here or in the component
    },

    // Action to play the current track
    play() {
      if (this.isTrackLoaded) {
        console.log('[PlayerStore] Play action');
        this.isPlaying = true;
        // TODO: Interact with the audio element to play
      }
    },

    // Action to pause the current track
    pause() {
      if (this.isPlaying) {
        console.log('[PlayerStore] Pause action');
        this.isPlaying = false;
        // TODO: Interact with the audio element to pause
      }
    },

    // Action to toggle play/pause
    togglePlayPause() {
      if (this.isPlaying) {
        this.pause();
      } else {
        this.play();
      }
    },

    // Action to play the next track
    nextTrack() {
      if (!this.currentAlbum || !this.isTrackLoaded) return;
      console.log('[PlayerStore] Next track action');
      const totalTracks = this.currentAlbum.songs.length;
      if (totalTracks > 0) {
        this.currentTrackIndex = (this.currentTrackIndex + 1) % totalTracks;
        this.play(); // Automatically play the next track
      }
    },

    // Cycle 顺序 → 单曲循环 → 随机, persisted across visits
    cyclePlayMode() {
      const idx = PLAY_MODES.indexOf(this.playMode);
      this.playMode = PLAY_MODES[(idx + 1) % PLAY_MODES.length];
      try {
        localStorage.setItem(PLAY_MODE_KEY, this.playMode);
      } catch { /* storage unavailable */ }
    },

    // Jump to a specific track in the current album (e.g. /album/:id?track=n)
    selectTrack(index: number) {
      if (!this.currentAlbum) return;
      if (index < 0 || index >= this.currentAlbum.songs.length) return;
      this.currentTrackIndex = index;
      this.currentTime = 0;
    },

    // Called when a track finishes: apply the play mode.
    // Returns false when playback should stop (sequence mode, album over).
    advanceOnEnded(): boolean {
      if (!this.currentAlbum || !this.isTrackLoaded) return false;
      const next = nextIndexOnEnded(
        this.playMode,
        this.currentTrackIndex,
        this.currentAlbum.songs.length,
      );
      if (next === -1) {
        this.isPlaying = false;
        return false;
      }
      this.currentTrackIndex = next;
      this.currentTime = 0;
      this.play();
      return true;
    },

    // Persist where the listener left off (restored on /playing, never autoplays)
    saveLastPlayed() {
      if (!this.currentAlbum || this.currentTrackIndex < 0) return;
      const data: LastPlayed = {
        albumId: this.currentAlbum.id,
        trackIndex: this.currentTrackIndex,
        currentTime: Math.floor(this.currentTime),
      };
      try {
        localStorage.setItem(LAST_PLAYED_KEY, JSON.stringify(data));
      } catch { /* storage unavailable */ }
    },

    // Action to play the previous track
    previousTrack() {
      if (!this.currentAlbum || !this.isTrackLoaded) return;
      console.log('[PlayerStore] Previous track action');
      const totalTracks = this.currentAlbum.songs.length;
      if (totalTracks > 0) {
        this.currentTrackIndex = (this.currentTrackIndex - 1 + totalTracks) % totalTracks;
        this.play(); // Automatically play the previous track
      }
    },

    // Action to seek to a specific time
    setResolvedCover(src: string, cover: string) {
      if (!cover) return;
      this.resolvedCovers[src] = cover;
      if (this.currentAlbum) this.heldCover = { albumId: this.currentAlbum.id, src: cover };
    },
    markCoverChecked(src: string) {
      this.coverChecked[src] = true;
    },
    seek(time: number) {
      if (this.isTrackLoaded) {
        console.log(`[PlayerStore] Seek action to: ${time}`);
        this.currentTime = time;
        // TODO: Interact with the audio element to set currentTime
      }
    },

    // Action to update the current time (usually called by the audio element's timeupdate event)
    updateCurrentTime(time: number) {
      if (this.isPlaying) { // Only update if playing to avoid unnecessary updates when paused/seeking
          this.currentTime = time;
      }
    },

    // Action to update the duration (usually called when audio metadata is loaded)
    updateDuration(duration: number) {
        console.log(`[PlayerStore] Duration updated: ${duration}`);
        this.duration = duration;
    },

    setLyricLines(lines: LyricLine[]) {
      this.lyricLines = lines;
    },

    // Action to set the volume
    setVolume(volume: number) {
      // Clamp volume between 0 and 1. AlbumPlayer watches this and
      // applies it to the audio element.
      this.volume = Math.max(0, Math.min(1, volume));
      try { localStorage.setItem('needledrop:volume', String(this.volume)) } catch { /* ignore */ }
    },

    // Action to clear the player state (e.g., when leaving the player view)
    resetPlayer() {
      console.log('[PlayerStore] Resetting player state');
      this.pause(); // Ensure audio stops if playing
      this.currentAlbum = null;
      this.currentTrackIndex = -1;
      this.currentTime = 0;
      this.duration = 0;
      // Keep volume setting?
    },
  },
});

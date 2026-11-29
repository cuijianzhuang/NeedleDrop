import type { Album } from '../services/musicService'

export interface ArtistGroup {
  artist: string
  albums: Album[]
}

/** Group albums by artist; artists A→Z, albums by year then title. */
export function groupAlbumsByArtist(albums: Album[]): ArtistGroup[] {
  const byArtist = new Map<string, Album[]>()
  for (const album of albums) {
    const key = album.artist || 'Unknown Artist'
    if (!byArtist.has(key)) byArtist.set(key, [])
    byArtist.get(key)!.push(album)
  }
  return [...byArtist.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([artist, list]) => ({
      artist,
      albums: [...list].sort(
        (x, y) => x.year.localeCompare(y.year) || x.title.localeCompare(y.title),
      ),
    }))
}

export interface SearchHit {
  album: Album
  /** 0-based index of the first song whose title matched, else null. */
  matchedTrackIndex: number | null
}

/** Case-insensitive search over album title, artist, and song titles. */
export function searchAlbums(albums: Album[], query: string): SearchHit[] {
  const q = query.trim().toLowerCase()
  if (!q) return albums.map((album) => ({ album, matchedTrackIndex: null }))
  const hits: SearchHit[] = []
  for (const album of albums) {
    if (
      album.title.toLowerCase().includes(q) ||
      album.artist.toLowerCase().includes(q)
    ) {
      hits.push({ album, matchedTrackIndex: null })
      continue
    }
    const idx = album.songs.findIndex((s) => s.title.toLowerCase().includes(q))
    if (idx >= 0) hits.push({ album, matchedTrackIndex: idx })
  }
  return hits
}

export interface SongHit {
  album: Album
  trackIndex: number
  title: string
}

/**
 * Every song whose title matches the query (not just the first
 * per album) — the pick-a-song list for the browse search.
 */
export function searchSongs(albums: Album[], query: string, limit = 50): SongHit[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const out: SongHit[] = []
  for (const album of albums) {
    album.songs.forEach((song, trackIndex) => {
      if (song.title.toLowerCase().includes(q)) {
        out.push({ album, trackIndex, title: song.title })
      }
    })
    if (out.length >= limit) return out.slice(0, limit)
  }
  return out
}

export type PlayMode = 'sequence' | 'repeat-one' | 'shuffle'

export const PLAY_MODES: PlayMode[] = ['sequence', 'repeat-one', 'shuffle']

export const PLAY_MODE_LABELS: Record<PlayMode, string> = {
  sequence: '顺序',
  'repeat-one': '单曲循环',
  shuffle: '随机',
}

/**
 * Which track plays when the current one ends.
 * Returns the next index, or -1 to stop (sequence mode at the last track).
 * Manual next/previous navigation is handled by the store and always wraps.
 */
export function nextIndexOnEnded(
  mode: PlayMode,
  current: number,
  total: number,
  random: () => number = Math.random,
): number {
  if (total <= 0 || current < 0) return -1
  switch (mode) {
    case 'repeat-one':
      return current
    case 'shuffle': {
      if (total === 1) return current
      let next = Math.floor(random() * total)
      if (next === current) next = (next + 1) % total
      return next
    }
    case 'sequence':
    default:
      return current + 1 < total ? current + 1 : -1
  }
}

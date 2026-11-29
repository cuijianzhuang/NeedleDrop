// NetEase Cloud Music client — talks to the site's own Worker
// adapter (/api/netease/*), which proxies NetEase and attaches the
// owner's scanned-login session for VIP tracks. Song refs throughout
// the app are `netease:<songId>` strings, resolved to a playable URL
// only at play time (URLs are signed and expire).
import { getSiteConfig } from '../config/site'
import type { Album, Song } from './musicService'

export interface NeteaseSongItem {
  id: number
  name: string
  artists: string
  album: string
  cover: string
  duration: number
}

export interface NeteaseCollectionItem {
  id: number
  name: string
  artist: string
  cover: string
  year: string
  trackCount: number
}

export interface NeteaseCollection extends NeteaseCollectionItem {
  kind: 'album' | 'playlist'
  songs: NeteaseSongItem[]
}

async function call<T>(path: string): Promise<T> {
  const base = getSiteConfig().apiBaseUrl.replace(/\/+$/, '')
  const response = await fetch(`${base}/api/netease${path}`)
  const data = (await response.json().catch(() => ({}))) as { error?: string } & T
  if (!response.ok) throw new Error(data.error || `netease request failed (${response.status})`)
  return data
}

export const neteaseApi = {
  searchSongs: (keywords: string) =>
    call<{ songs: NeteaseSongItem[] }>(`/search?keywords=${encodeURIComponent(keywords)}&type=1`),
  searchAlbums: (keywords: string) =>
    call<{ albums: NeteaseCollectionItem[] }>(`/search?keywords=${encodeURIComponent(keywords)}&type=10`),
  searchPlaylists: (keywords: string) =>
    call<{ playlists: NeteaseCollectionItem[] }>(`/search?keywords=${encodeURIComponent(keywords)}&type=1000`),
  playlist: (id: number) => call<NeteaseCollection>(`/playlist?id=${id}`),
  album: (id: number) => call<NeteaseCollection>(`/album?id=${id}`),
  lyric: (id: number) => call<{ lyric: string; tlyric: string }>(`/lyric?id=${id}`),
  fm: () => call<{ songs: NeteaseSongItem[] }>('/fm'),
  songUrl: async (id: number): Promise<{ url: string | null; cover: string | null }> => {
    const data = await call<{ url: string | null; cover?: string | null }>(`/song-url?id=${id}`)
    return { url: data.url, cover: data.cover ?? null }
  },
}

/** Parse a NetEase share link or bare id into a collection reference.
 *  Accepts music.163.com playlist/album URLs (hash or query form),
 *  163cn.tv short links are NOT resolved (they need a redirect hop),
 *  and plain "<kind>:<id>" / numeric input with an explicit kind. */
export function parseNeteaseLink(
  input: string,
  fallbackKind: 'album' | 'playlist' = 'playlist',
): { kind: 'album' | 'playlist'; id: number } | null {
  const text = input.trim()
  const kinded = text.match(/^(playlist|album)[:：]?\s*(\d{3,})/i)
  if (kinded) return { kind: kinded[1].toLowerCase() as 'album' | 'playlist', id: Number(kinded[2]) }
  const urlMatch = text.match(/(playlist|album)[/?#][^)]*?[?&]?id=(\d{3,})/i)
  if (urlMatch) {
    return { kind: urlMatch[1].toLowerCase() as 'album' | 'playlist', id: Number(urlMatch[2]) }
  }
  const bareId = text.match(/[?&]id=(\d{3,})/)
  if (bareId) return { kind: fallbackKind, id: Number(bareId[1]) }
  if (/^\d{3,}$/.test(text)) return { kind: fallbackKind, id: Number(text) }
  return null
}

function toSong(item: NeteaseSongItem, index: number): Song {
  return {
    file: `netease:${item.id}`,
    title: item.artists ? `${item.name} — ${item.artists}` : item.name,
    track: index + 1,
    src: `netease:${item.id}`,
    coverSrc: item.cover || undefined,
  }
}

/** Build a playable Album (the app's model) from a NetEase collection. */
export function collectionToAlbum(collection: NeteaseCollection): Album {
  return {
    id: `netease-${collection.kind}-${collection.id}`,
    folder: '',
    artist: collection.artist,
    title: collection.name,
    year: collection.year,
    coverImage: '',
    coverSrc: collection.cover,
    tracks: collection.songs.length,
    songs: collection.songs.map(toSong),
  }
}

/** Build a playable queue album from a list of search-result songs. */
export function songsToQueueAlbum(songs: NeteaseSongItem[], title: string, id = 'netease-queue'): Album {
  return {
    id,
    folder: '',
    artist: '网易云音乐',
    title,
    year: '',
    coverImage: '',
    coverSrc: songs[0]?.cover ?? '',
    tracks: songs.length,
    songs: songs.map(toSong),
  }
}

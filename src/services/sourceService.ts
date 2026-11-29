// Multi-source client for the Meting-API integration: QQ Music
// (tencent), Qishui and Kugou are served by the owner's
// OpenMusic-Meting-API deployment through the site's own Worker
// (/api/source/*), which holds the service's API Token and signs
// requests server-side. Track refs are `<server>:<id>` strings,
// resolved to a playable URL only at play time.
import { getSiteConfig } from '../config/site'
import type { Album, Song } from './musicService'

export type SourceServer = 'tencent' | 'qishui' | 'kugou'

export const SOURCE_SERVERS: SourceServer[] = ['tencent', 'qishui', 'kugou']

export const SOURCE_LABELS: Record<string, string> = {
  netease: '网易云音乐',
  tencent: 'QQ音乐',
  qishui: '汽水音乐',
  kugou: '酷狗音乐',
}

export interface SourceSongItem {
  id: string
  name: string
  artists: string
  album: string
  cover: string
  duration: number
}

export interface SourceCollectionItem {
  id: string
  name: string
  artist: string
  cover: string
  year: string
  trackCount: number
}

export interface SourceCollection extends SourceCollectionItem {
  kind: 'playlist'
  songs: SourceSongItem[]
}

async function call<T>(path: string): Promise<T> {
  const base = getSiteConfig().apiBaseUrl.replace(/\/+$/, '')
  const response = await fetch(`${base}/api/source${path}`)
  const data = (await response.json().catch(() => ({}))) as { error?: string } & T
  if (!response.ok) throw new Error(data.error || `source request failed (${response.status})`)
  return data
}

export const sourceApi = {
  searchSongs: (server: SourceServer, keywords: string) =>
    call<{ songs: SourceSongItem[] }>(
      `/search?server=${server}&keywords=${encodeURIComponent(keywords)}&type=songs`,
    ),
  searchPlaylists: (server: SourceServer, keywords: string) =>
    call<{ playlists: SourceCollectionItem[] }>(
      `/search?server=${server}&keywords=${encodeURIComponent(keywords)}&type=playlists`,
    ),
  playlist: (server: SourceServer, id: string) =>
    call<SourceCollection>(`/playlist?server=${server}&id=${encodeURIComponent(id)}`),
  lyric: (server: SourceServer, id: string) =>
    call<{ lyric: string; tlyric: string }>(`/lyric?server=${server}&id=${encodeURIComponent(id)}`),
  songUrl: async (server: SourceServer, id: string): Promise<{ url: string | null; cover: string | null }> => {
    const data = await call<{ url: string | null; cover?: string | null }>(
      `/song-url?server=${server}&id=${encodeURIComponent(id)}`,
    )
    return { url: data.url, cover: data.cover ?? null }
  },
}

/** Split a `<server>:<id>` track ref (Meting sources only;
 *  netease refs keep their native path). Ids are opaque strings
 *  (QQ uses alphanumeric mids, Kugou uses hashes). */
export function parseSourceRef(src: string): { server: SourceServer; id: string } | null {
  const match = src.match(/^(tencent|qishui|kugou):(.+)$/)
  if (!match) return null
  return { server: match[1] as SourceServer, id: match[2] }
}

function toSong(server: SourceServer, item: SourceSongItem, index: number): Song {
  const ref = `${server}:${item.id}`
  return {
    file: ref,
    title: item.artists ? `${item.name} — ${item.artists}` : item.name,
    track: index + 1,
    src: ref,
    coverSrc: item.cover || undefined,
  }
}

/** Build a playable Album from a Meting-source playlist. */
export function sourceCollectionToAlbum(server: SourceServer, collection: SourceCollection): Album {
  return {
    id: `${server}-playlist-${collection.id}`,
    folder: '',
    artist: collection.artist || SOURCE_LABELS[server],
    title: collection.name || `${SOURCE_LABELS[server]}歌单`,
    year: collection.year,
    coverImage: '',
    coverSrc: collection.cover,
    tracks: collection.songs.length,
    songs: collection.songs.map((s, i) => toSong(server, s, i)),
  }
}

/** Build a playable queue album from source search results. */
export function sourceSongsToQueueAlbum(
  server: SourceServer,
  songs: SourceSongItem[],
  title: string,
): Album {
  return {
    id: `${server}-queue`,
    folder: '',
    artist: SOURCE_LABELS[server],
    title,
    year: '',
    coverImage: '',
    coverSrc: songs[0]?.cover ?? '',
    tracks: songs.length,
    songs: songs.map((s, i) => toSong(server, s, i)),
  }
}

/** Extract a playlist id from a share link or bare id for the
 *  Meting sources: an id= query parameter, a /playlist/<id>
 *  path segment, or the raw token itself (QQ numeric ids,
 *  Kugou gcid_… / hashes, Qishui numeric ids). */
export function parseSourcePlaylistId(input: string): string | null {
  const text = input.trim()
  const query = text.match(/[?&]id=([\w-]{3,})/)
  if (query) return query[1]
  const path = text.match(/playlist\/([\w-]{3,})/)
  if (path) return path[1]
  if (/^[\w-]{3,}$/.test(text)) return text
  return null
}

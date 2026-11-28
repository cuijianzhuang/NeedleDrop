// Core logic for the generic library builder (scripts/build-library.mjs).
// Pure/deterministic: the same input tree always produces the same JSON,
// so re-running the builder yields an empty diff.
//
// Supported layouts under the music root:
//   Artist/Album Dir/01 Track.m4a + cover.jpg   (two levels)
//   Album Dir/01 Track.m4a + cover.jpg          (one level; artist from
//                                                --artist or album.json)
// Album dir names may be "Title (1976)", "1976 - Title", or plain "Title".
// An optional album.json inside an album dir overrides any parsed field:
//   { "title": "", "year": "", "artist": "", "genre": "" }

import fs from 'node:fs'
import path from 'node:path'

export const AUDIO_EXTS = new Set(['.m4a', '.mp3', '.flac', '.aac', '.ogg', '.wav'])
export const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp'])

/** Parse an album directory name into { title, year }. */
export function parseAlbumDirName(dirName) {
  let m = dirName.match(/^(\d{4})\s*[-–—]\s*(.+)$/)
  if (m) return { year: m[1], title: m[2].trim() }
  m = dirName.match(/^(.+?)\s*[((](\d{4})[))]\s*$/)
  if (m) return { title: m[1].trim(), year: m[2] }
  return { title: dirName.trim(), year: '' }
}

/** Strip the leading track number from an audio file name. */
export function trackTitleFromFile(fileName) {
  const stem = fileName.replace(/\.[^.]+$/, '')
  const m = stem.match(/^\d{1,3}\s*[-.、\s]\s*(.+)$/)
  return (m ? m[1] : stem).trim()
}

function leadingTrackNumber(fileName) {
  const m = fileName.match(/^(\d{1,3})\b/)
  return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER
}

function listFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
}

function listDirs(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
}

function readAlbumOverride(albumDir) {
  const file = path.join(albumDir, 'album.json')
  if (!fs.existsSync(file)) return {}
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return typeof data === 'object' && data !== null ? data : {}
  } catch {
    return {}
  }
}

const COVER_NAME_PREFERENCE = ['cover', 'front', 'album', 'folder']
const COVER_EXT_PREFERENCE = ['.webp', '.jpg', '.jpeg', '.png']

function pickCover(files, albumTitle) {
  const images = files.filter((f) => IMAGE_EXTS.has(path.extname(f).toLowerCase()))
  if (images.length === 0) return null
  const rank = (f) => {
    const stem = f.replace(/\.[^.]+$/, '').toLowerCase()
    let r = 100
    if (COVER_NAME_PREFERENCE.includes(stem)) r = 0
    else if (stem === albumTitle.toLowerCase()) r = 10
    const ext = COVER_EXT_PREFERENCE.indexOf(path.extname(f).toLowerCase())
    return r + (ext === -1 ? 9 : ext)
  }
  return [...images].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))[0]
}

/**
 * Scan a music root and build the library object.
 * Returns { library, warnings } — albums without audio or without a cover
 * are skipped and reported in warnings.
 */
export function scanLibrary(root, { base = '${R2_PUBLIC_URL}', defaultArtist = '' } = {}) {
  const warnings = []
  const found = []

  const considerAlbum = (albumPath, relParts, artistHint) => {
    const dirName = path.basename(albumPath)
    const files = listFiles(albumPath)
    const audio = files
      .filter((f) => AUDIO_EXTS.has(path.extname(f).toLowerCase()))
      .sort((a, b) => leadingTrackNumber(a) - leadingTrackNumber(b) || a.localeCompare(b))
    if (audio.length === 0) return // not an album dir; handled by caller for nesting
    const parsed = parseAlbumDirName(dirName)
    const override = readAlbumOverride(albumPath)
    const title = override.title || parsed.title
    const cover = pickCover(files, title)
    if (!cover) {
      warnings.push(`skipped (no cover image): ${relParts.join('/')}`)
      return
    }
    const rel = (...parts) => [base, ...relParts, ...parts].join('/')
    found.push({
      artist: override.artist || artistHint || '',
      title,
      year: override.year || parsed.year || '',
      genre: override.genre || '',
      folder: dirName,
      coverImage: cover,
      coverSrc: rel(cover),
      songs: audio.map((file, i) => ({
        file,
        title: trackTitleFromFile(file),
        track: i + 1,
        src: rel(file),
      })),
    })
  }

  for (const entry of listDirs(root).sort((a, b) => a.localeCompare(b))) {
    const entryPath = path.join(root, entry)
    const subDirs = listDirs(entryPath).sort((a, b) => a.localeCompare(b))
    const hasOwnAudio = listFiles(entryPath).some((f) =>
      AUDIO_EXTS.has(path.extname(f).toLowerCase()),
    )
    if (hasOwnAudio || subDirs.length === 0) {
      // One-level layout: entry is an album dir.
      considerAlbum(entryPath, [entry], defaultArtist)
    } else {
      // Two-level layout: entry is an artist dir.
      for (const albumDir of subDirs) {
        considerAlbum(path.join(entryPath, albumDir), [entry, albumDir], entry)
      }
    }
  }

  found.sort(
    (a, b) =>
      a.artist.localeCompare(b.artist) ||
      a.year.localeCompare(b.year) ||
      a.title.localeCompare(b.title),
  )

  const albums = found.map((a, i) => {
    const album = {
      id: String(i + 1),
      folder: a.folder,
      artist: a.artist,
      title: a.title,
      year: a.year,
      coverImage: a.coverImage,
      coverSrc: a.coverSrc,
      tracks: a.songs.length,
      songs: a.songs,
    }
    if (a.genre) album.genre = a.genre
    return album
  })

  return { library: { albums }, warnings }
}

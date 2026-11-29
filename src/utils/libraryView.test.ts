import { describe, expect, it } from 'vitest'
import type { Album } from '../services/musicService'
import { groupAlbumsByArtist, nextIndexOnEnded, searchAlbums, searchSongs } from './libraryView'

function album(partial: Partial<Album>): Album {
  return {
    id: '1',
    folder: 'f',
    artist: 'Artist',
    title: 'Title',
    year: '2000',
    coverImage: 'c.jpg',
    coverSrc: '/c.jpg',
    tracks: 1,
    songs: [{ file: '01 a.m4a', title: 'a', track: 1, src: '/a' }],
    ...partial,
  }
}

describe('groupAlbumsByArtist', () => {
  it('groups by artist and sorts albums by year', () => {
    const groups = groupAlbumsByArtist([
      album({ id: '1', artist: 'Li Zhi', title: 'B', year: '2009' }),
      album({ id: '2', artist: 'Eagles', title: 'Hotel California', year: '1976' }),
      album({ id: '3', artist: 'Li Zhi', title: 'A', year: '2004' }),
    ])
    expect(groups.map((g) => g.artist)).toEqual(['Eagles', 'Li Zhi'])
    expect(groups[1].albums.map((a) => a.title)).toEqual(['A', 'B'])
  })
})

describe('searchAlbums', () => {
  const albums = [
    album({ id: '1', artist: 'Eagles', title: 'Hotel California' }),
    album({
      id: '2',
      artist: 'Li Zhi',
      title: 'i/O',
      songs: [
        { file: '01 x.m4a', title: '杭州', track: 1, src: '/x' },
        { file: '02 y.m4a', title: '定西', track: 2, src: '/y' },
      ],
    }),
  ]
  it('matches artist/title without a track anchor', () => {
    expect(searchAlbums(albums, 'eagles')).toEqual([
      { album: albums[0], matchedTrackIndex: null },
    ])
  })
  it('matches a song title and reports its index', () => {
    const hits = searchAlbums(albums, '定西')
    expect(hits).toHaveLength(1)
    expect(hits[0].matchedTrackIndex).toBe(1)
  })
  it('empty query returns everything', () => {
    expect(searchAlbums(albums, '  ')).toHaveLength(2)
  })
})

describe('nextIndexOnEnded', () => {
  it('sequence advances and stops at the end', () => {
    expect(nextIndexOnEnded('sequence', 0, 3)).toBe(1)
    expect(nextIndexOnEnded('sequence', 2, 3)).toBe(-1)
  })
  it('repeat-one stays', () => {
    expect(nextIndexOnEnded('repeat-one', 2, 3)).toBe(2)
  })
  it('shuffle never repeats the current track when total > 1', () => {
    expect(nextIndexOnEnded('shuffle', 1, 3, () => 0.4)).toBe(2) // floor(1.2)=1 → bumped
    expect(nextIndexOnEnded('shuffle', 1, 3, () => 0)).toBe(0)
    expect(nextIndexOnEnded('shuffle', 0, 1, () => 0)).toBe(0)
  })
})

describe('searchSongs', () => {
  const lib = [
    album({
      id: 'a1',
      songs: [
        { file: '1', title: 'Love Song', track: 1, src: '/1' },
        { file: '2', title: 'love me do', track: 2, src: '/2' },
        { file: '3', title: 'Other', track: 3, src: '/3' },
      ],
    }),
    album({ id: 'a2', songs: [{ file: '4', title: 'LOVE', track: 1, src: '/4' }] }),
  ]
  it('returns every matching song across albums, case-insensitive', () => {
    const hits = searchSongs(lib, 'love')
    expect(hits.map((h) => h.title)).toEqual(['Love Song', 'love me do', 'LOVE'])
    expect(hits[1].trackIndex).toBe(1)
    expect(hits[2].album.id).toBe('a2')
  })
  it('empty query returns nothing', () => {
    expect(searchSongs(lib, '  ')).toEqual([])
  })
  it('respects the limit', () => {
    expect(searchSongs(lib, 'love', 2)).toHaveLength(2)
  })
})

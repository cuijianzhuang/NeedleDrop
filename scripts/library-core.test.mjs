import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { parseAlbumDirName, scanLibrary, trackTitleFromFile } from './library-core.mjs'

describe('parseAlbumDirName', () => {
  it('parses "Title (Year)"', () => {
    expect(parseAlbumDirName('Hotel California (1976)')).toEqual({
      title: 'Hotel California',
      year: '1976',
    })
  })
  it('parses "Year - Title"', () => {
    expect(parseAlbumDirName('2004 - 被禁忌的游戏')).toEqual({
      title: '被禁忌的游戏',
      year: '2004',
    })
  })
  it('parses a plain title', () => {
    expect(parseAlbumDirName('Kind of Blue')).toEqual({ title: 'Kind of Blue', year: '' })
  })
})

describe('trackTitleFromFile', () => {
  it('strips numeric prefixes and extensions', () => {
    expect(trackTitleFromFile('01 Hotel California.m4a')).toBe('Hotel California')
    expect(trackTitleFromFile('02. 董卓瑶.m4a')).toBe('董卓瑶')
    expect(trackTitleFromFile('3 - Song.flac')).toBe('Song')
  })
  it('keeps names without a prefix', () => {
    expect(trackTitleFromFile('Intro.mp3')).toBe('Intro')
  })
})

const tmpRoots = []
function makeTree(spec) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vinyl-lib-'))
  tmpRoots.push(root)
  for (const [rel, content] of Object.entries(spec)) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content ?? '')
  }
  return root
}
afterAll(() => {
  for (const r of tmpRoots) fs.rmSync(r, { recursive: true, force: true })
})

describe('scanLibrary', () => {
  it('builds a two-level Artist/Album library deterministically', () => {
    const root = makeTree({
      'Eagles/Hotel California (1976)/cover.jpg': '',
      'Eagles/Hotel California (1976)/02 New Kid in Town.m4a': '',
      'Eagles/Hotel California (1976)/01 Hotel California.m4a': '',
    })
    const { library, warnings } = scanLibrary(root)
    expect(warnings).toEqual([])
    expect(library.albums).toHaveLength(1)
    const album = library.albums[0]
    expect(album).toMatchObject({
      id: '1',
      artist: 'Eagles',
      title: 'Hotel California',
      year: '1976',
      folder: 'Hotel California (1976)',
      tracks: 2,
    })
    expect(album.songs.map((s) => s.title)).toEqual(['Hotel California', 'New Kid in Town'])
    expect(album.songs[0].src).toBe(
      '${R2_PUBLIC_URL}/Eagles/Hotel California (1976)/01 Hotel California.m4a',
    )
    expect(album.coverSrc).toBe('${R2_PUBLIC_URL}/Eagles/Hotel California (1976)/cover.jpg')
  })

  it('supports one-level layout with --artist and album.json overrides', () => {
    const root = makeTree({
      '2004 - 被禁忌的游戏/cover.webp': '',
      '2004 - 被禁忌的游戏/01 再见杰克.m4a': '',
      '2004 - 被禁忌的游戏/album.json': JSON.stringify({ genre: '摇滚' }),
    })
    const { library } = scanLibrary(root, { defaultArtist: '李志' })
    expect(library.albums[0]).toMatchObject({
      artist: '李志',
      title: '被禁忌的游戏',
      year: '2004',
      genre: '摇滚',
    })
    expect(library.albums[0].songs[0].title).toBe('再见杰克')
  })

  it('skips albums without a cover and warns', () => {
    const root = makeTree({ 'A/B (2000)/01 x.m4a': '' })
    const { library, warnings } = scanLibrary(root)
    expect(library.albums).toHaveLength(0)
    expect(warnings[0]).toContain('no cover')
  })
})

import { describe, expect, it } from 'vitest'
import { collectionToAlbum, parseNeteaseLink, songsToQueueAlbum } from './neteaseService'

describe('parseNeteaseLink', () => {
  it('parses playlist and album URLs in query and hash forms', () => {
    expect(parseNeteaseLink('https://music.163.com/playlist?id=3778678')).toEqual({ kind: 'playlist', id: 3778678 })
    expect(parseNeteaseLink('https://music.163.com/#/album?id=32311')).toEqual({ kind: 'album', id: 32311 })
    expect(parseNeteaseLink('分享歌单 https://music.163.com/playlist?id=1234567 好听')).toEqual({ kind: 'playlist', id: 1234567 })
  })

  it('parses kinded and bare ids', () => {
    expect(parseNeteaseLink('album:32311')).toEqual({ kind: 'album', id: 32311 })
    expect(parseNeteaseLink('32311', 'album')).toEqual({ kind: 'album', id: 32311 })
    expect(parseNeteaseLink('32311')).toEqual({ kind: 'playlist', id: 32311 })
  })

  it('rejects junk', () => {
    expect(parseNeteaseLink('hello')).toBeNull()
    expect(parseNeteaseLink('https://example.com/?id=12')).toBeNull()
  })
})

describe('album builders', () => {
  const songs = [
    { id: 111, name: 'A', artists: 'X', album: 'AL', cover: 'https://p.example/a.jpg', duration: 200 },
    { id: 222, name: 'B', artists: 'X', album: 'AL', cover: '', duration: 180 },
  ]

  it('collectionToAlbum uses netease: refs and the https cover', () => {
    const album = collectionToAlbum({
      id: 999, kind: 'album', name: 'AL', artist: 'X', cover: 'https://p.example/c.jpg', year: '2020', trackCount: 2, songs,
    })
    expect(album.id).toBe('netease-album-999')
    expect(album.coverSrc).toBe('https://p.example/c.jpg')
    expect(album.songs.map((s) => s.src)).toEqual(['netease:111', 'netease:222'])
    expect(album.songs[0].track).toBe(1)
  })

  it('songsToQueueAlbum builds a playable queue', () => {
    const album = songsToQueueAlbum(songs, '搜索结果')
    expect(album.id).toBe('netease-queue')
    expect(album.coverSrc).toBe('https://p.example/a.jpg')
    expect(album.songs).toHaveLength(2)
  })
})

describe('per-song covers', () => {
  const songs = [
    { id: 111, name: 'A', artists: 'X', album: 'AL', cover: 'https://p.example/a.jpg', duration: 200 },
    { id: 222, name: 'B', artists: 'X', album: 'AL', cover: 'https://p.example/b.jpg', duration: 180 },
  ]
  it('queue albums keep each song cover for the player stage', () => {
    const album = songsToQueueAlbum(songs, '队列')
    expect(album.coverSrc).toBe('https://p.example/a.jpg')
    expect(album.songs[0].coverSrc).toBe('https://p.example/a.jpg')
    expect(album.songs[1].coverSrc).toBe('https://p.example/b.jpg')
  })
  it('collection albums keep per-song covers too', () => {
    const album = collectionToAlbum({ id: 7, kind: 'playlist', name: '歌单', artist: 'C', cover: 'https://p.example/pl.jpg', year: '', trackCount: 2, songs })
    expect(album.songs[1].coverSrc).toBe('https://p.example/b.jpg')
  })
})

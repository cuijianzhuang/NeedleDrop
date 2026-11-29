import { describe, expect, it } from 'vitest'
import { activeLyricIndex, parseLyrics, isCreditLine } from './lyrics'

const LRC = `[ti:测试]
[ar:某人]
[00:01.00]第一句
[00:05.50][00:10.00]重复句
[00:08.250]第三句
这行没有时间戳
[00:12.00]
`
const TLRC = `[00:01.02]first line
[00:08.20]third line
`

describe('parseLyrics', () => {
  it('parses timestamps, skips metadata and empty lines, sorts', () => {
    const lines = parseLyrics(LRC)
    expect(lines.map((l) => l.text)).toEqual(['第一句', '重复句', '第三句', '重复句'])
    expect(lines[0].time).toBeCloseTo(1)
    expect(lines[2].time).toBeCloseTo(8.25)
  })

  it('merges translations by near timestamp', () => {
    const lines = parseLyrics(LRC, TLRC)
    expect(lines[0].translation).toBe('first line')
    expect(lines[2].translation).toBe('third line')
    expect(lines[1].translation).toBeUndefined()
  })

  it('applies the offset tag', () => {
    const lines = parseLyrics('[offset:-500]\n[00:02.00]后移')
    expect(lines[0].time).toBeCloseTo(1.5)
  })

  it('returns [] for instrumental / missing lyrics', () => {
    expect(parseLyrics('')).toEqual([])
    expect(parseLyrics('[ti:纯音乐]')).toEqual([])
  })
})

describe('activeLyricIndex', () => {
  const lines = parseLyrics(LRC)
  it('finds the current line', () => {
    expect(activeLyricIndex(lines, 0)).toBe(-1)
    expect(activeLyricIndex(lines, 1)).toBe(0)
    expect(activeLyricIndex(lines, 6)).toBe(1)
    expect(activeLyricIndex(lines, 99)).toBe(3)
  })
})

describe('credit lines', () => {
  it('drops 作词/作曲 style credits from parsed lyrics', () => {
    const lrc = '[00:00.00]作曲 : 张雨生\n[00:01.50]作词 : 张雨生\n[00:05.00]如果你要离开\n[00:09.00]我不愿再醒来'
    const lines = parseLyrics(lrc)
    expect(lines.map((l) => l.text)).toEqual(['如果你要离开', '我不愿再醒来'])
  })

  it('recognizes credit prefixes without eating real lines', () => {
    expect(isCreditLine('编曲 : 某某')).toBe(true)
    expect(isCreditLine('OP : Sony Music')).toBe(true)
    expect(isCreditLine('Lyrics by : Jane')).toBe(true)
    expect(isCreditLine('词不达意的时候')).toBe(false)
    expect(isCreditLine('曲终人散')).toBe(false)
  })
})

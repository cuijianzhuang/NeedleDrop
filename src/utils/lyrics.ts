// LRC parsing: timestamped lyric lines, with optional translation
// lines merged in by matching timestamps.

export interface LyricLine {
  time: number // seconds
  text: string
  translation?: string
}

const TIME_TAG = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g

function parseRaw(lrc: string): { time: number; text: string }[] {
  const lines: { time: number; text: string }[] = []
  let offset = 0
  const offsetMatch = lrc.match(/\[offset:\s*([+-]?\d+)\s*\]/i)
  if (offsetMatch) offset = Number(offsetMatch[1]) / 1000
  for (const rawLine of lrc.split(/\r?\n/)) {
    const tags = [...rawLine.matchAll(TIME_TAG)]
    if (!tags.length) continue
    const text = rawLine.replace(TIME_TAG, '').trim()
    if (!text) continue
    for (const tag of tags) {
      const minutes = Number(tag[1])
      const seconds = Number(tag[2])
      const fraction = tag[3] ? Number(tag[3].padEnd(3, '0')) / 1000 : 0
      lines.push({ time: Math.max(0, minutes * 60 + seconds + fraction + offset), text })
    }
  }
  return lines.sort((a, b) => a.time - b.time)
}

/** Parse an LRC string; when a translation LRC is given, lines whose
 *  timestamps land within half a second of an original line are
 *  attached as its translation. */
export function parseLyrics(lrc: string, tlyric = ''): LyricLine[] {
  const lines: LyricLine[] = parseRaw(lrc)
  if (!lines.length || !tlyric) return lines
  const translations = parseRaw(tlyric)
  if (!translations.length) return lines
  for (const line of lines) {
    let best: { time: number; text: string } | undefined
    for (const candidate of translations) {
      if (Math.abs(candidate.time - line.time) <= 0.5) {
        if (!best || Math.abs(candidate.time - line.time) < Math.abs(best.time - line.time)) {
          best = candidate
        }
      }
    }
    if (best) line.translation = best.text
  }
  return lines
}

/** Index of the line active at `time` (last line whose timestamp has
 *  passed), or -1 before the first line. */
export function activeLyricIndex(lines: LyricLine[], time: number): number {
  let index = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= time) index = i
    else break
  }
  return index
}

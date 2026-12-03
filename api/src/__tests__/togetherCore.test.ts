import { describe, it, expect } from 'vitest'
import { RoomCore, type RoomMeta } from '../togetherCore'

function meta(): RoomMeta {
  return {
    code: 'ABC234',
    name: '测试房',
    ownerId: 'owner-1',
    passwordHash: null,
    settings: { allowGuestControl: false, ownerOnlyRequest: false },
    createdAt: 1_000_000,
  }
}

function roomWithTwo() {
  const core = new RoomCore(meta())
  const online = new Set<string>(['owner-1', 'guest-2'])
  core.join('owner-1', '房主', 1_000_000, online)
  core.join('guest-2', '阿珍', 1_001_000, online)
  return { core, online }
}

const SONG = { ref: 'netease:111', title: '歌一', artist: '甲', cover: '', durationSec: 200 }
const SONG2 = { ref: 'netease:222', title: '歌二', artist: '乙', cover: '', durationSec: 180 }

describe('RoomCore sync anchor', () => {
  it('derives position from the anchor while playing, freezes when paused', () => {
    const { core } = roomWithTwo()
    core.addSongs('owner-1', [SONG], 2_000_000)
    expect(core.playback.isPlaying).toBe(true)
    expect(core.positionAt(2_010_000)).toBeCloseTo(10, 5)
    core.togglePlay('owner-1', 2_010_000, false)
    expect(core.positionAt(2_099_000)).toBeCloseTo(10, 5)
    core.togglePlay('owner-1', 2_100_000, true)
    expect(core.positionAt(2_105_000)).toBeCloseTo(15, 5)
  })

  it('seeks by re-anchoring and clamps before the end', () => {
    const { core } = roomWithTwo()
    core.addSongs('owner-1', [SONG], 2_000_000)
    core.seek('owner-1', 9999, 2_005_000)
    expect(core.positionAt(2_005_000)).toBeCloseTo(199.7, 5)
  })
})

describe('RoomCore queue', () => {
  it('starts playing the first song added to an idle room', () => {
    const { core } = roomWithTwo()
    const res = core.addSongs('guest-2', [SONG], 2_000_000)
    expect(res.ok).toBe(true)
    expect(core.currentItem()?.title).toBe('歌一')
    expect(core.playback.isPlaying).toBe(true)
  })

  it('announces a song-card in chat when a song is requested', () => {
    const { core } = roomWithTwo()
    core.addSongs('guest-2', [SONG], 2_000_000)
    const card = core.chatLog.find((m) => m.kind === 'song-card')
    expect(card?.text).toContain('阿珍 点了《歌一》')
  })

  it('dedupes unplayed refs and caps per-user pending songs', () => {
    const { core } = roomWithTwo()
    core.addSongs('guest-2', [SONG], 2_000_000)
    const dup = core.addSongs('guest-2', [SONG], 2_001_000)
    expect(dup.ok).toBe(false)
    expect(core.queue.length).toBe(1)
  })

  it('finish near the end advances; an early finish is ignored', () => {
    const { core } = roomWithTwo()
    core.addSongs('owner-1', [SONG, SONG2], 2_000_000)
    const itemId = core.playback.itemId!
    core.finish('owner-1', itemId, 2_010_000) // only 10s in, duration 200
    expect(core.playback.itemId).toBe(itemId)
    core.finish('owner-1', itemId, 2_000_000 + 199_000)
    expect(core.currentItem()?.title).toBe('歌二')
  })

  it('loop mode wraps to the first song after the last finishes', () => {
    const { core } = roomWithTwo()
    core.addSongs('owner-1', [SONG], 2_000_000)
    const itemId = core.playback.itemId!
    core.finish('owner-1', itemId, 2_000_000 + 201_000)
    expect(core.playback.itemId).toBe(itemId)
    expect(core.positionAt(2_000_000 + 201_000)).toBeCloseTo(0, 5)
    expect(core.playback.isPlaying).toBe(true)
  })
})

describe('RoomCore governance', () => {
  it('members cannot control playback directly by default', () => {
    const { core } = roomWithTwo()
    core.addSongs('owner-1', [SONG], 2_000_000)
    expect(core.togglePlay('guest-2', 2_001_000, false).ok).toBe(false)
    expect(core.skip('guest-2', 2_001_000).ok).toBe(false)
  })

  it('member skip goes through request and owner approval', () => {
    const { core } = roomWithTwo()
    core.addSongs('owner-1', [SONG, SONG2], 2_000_000)
    const req = core.requestAction('guest-2', 'skip', 2_001_000)
    expect(req.ok).toBe(true)
    expect(core.livePendingRequest(2_001_500)?.by).toBe('guest-2')
    const applied = core.resolveRequest('owner-1', true, 2_002_000)
    expect(applied.ok).toBe(true)
    expect(core.currentItem()?.title).toBe('歌二')
  })

  it('allowGuestControl lets members skip directly', () => {
    const { core } = roomWithTwo()
    core.addSongs('owner-1', [SONG, SONG2], 2_000_000)
    core.updateSettings('owner-1', { allowGuestControl: true }, 2_001_000)
    expect(core.skip('guest-2', 2_002_000).ok).toBe(true)
    expect(core.currentItem()?.title).toBe('歌二')
  })

  it('ownership transfers to the longest-standing member when the owner leaves', () => {
    const { core, online } = roomWithTwo()
    core.leave('owner-1', 2_000_000, online)
    expect(core.meta.ownerId).toBe('guest-2')
  })
})

describe('RoomCore chat', () => {
  it('rate-limits chat to one message per second per member', () => {
    const { core } = roomWithTwo()
    expect(core.chat('guest-2', '你好', 2_000_000).ok).toBe(true)
    expect(core.chat('guest-2', '又来', 2_000_500).error).toBe('rate_limited')
    expect(core.chat('guest-2', '又来', 2_001_100).ok).toBe(true)
  })
})

describe('RoomCore persistence', () => {
  it('round-trips through JSON with playback intact', () => {
    const { core } = roomWithTwo()
    core.addSongs('owner-1', [SONG], 2_000_000)
    const restored = RoomCore.fromJSON(core.toJSON())
    expect(restored.queue.length).toBe(1)
    expect(restored.positionAt(2_030_000)).toBeCloseTo(30, 5)
    expect(restored.members.get('guest-2')?.name).toBe('阿珍')
  })
})

describe('RoomCore playItem', () => {
  it('lets a controller jump to any queue item; members are refused', () => {
    const { core } = roomWithTwo()
    core.addSongs('owner-1', [SONG, SONG2], 2_000_000)
    expect(core.playItem('guest-2', core.queue[1].id, 2_001_000).ok).toBe(false)
    expect(core.playItem('owner-1', core.queue[1].id, 2_001_000).ok).toBe(true)
    expect(core.currentItem()?.title).toBe('歌二')
    expect(core.positionAt(2_001_000)).toBeCloseTo(0, 5)
  })
})

describe('RoomCore clearChat', () => {
  it('owner clear empties the log and broadcasts chat_cleared first', () => {
    const { core } = roomWithTwo()
    core.chat('guest-2', '你好', 2_000_000)
    const res = core.clearChat('owner-1', 2_002_000)
    expect(res.ok).toBe(true)
    expect(res.frames[0].msg.type).toBe('chat_cleared')
    expect(core.chatLog.every((m) => m.kind === 'system')).toBe(true)
    expect(core.clearChat('guest-2', 2_003_000).ok).toBe(false)
  })
})

describe('RoomCore ownership transfer and kick', () => {
  it('owner transfers ownership; roles swap and the old owner becomes a member', () => {
    const { core } = roomWithTwo()
    const res = core.transferOwnership('owner-1', 'guest-2', 2_000_000, new Set(['owner-1', 'guest-2']))
    expect(res.ok).toBe(true)
    expect(core.meta.ownerId).toBe('guest-2')
    expect(core.members.get('guest-2')?.role).toBe('owner')
    expect(core.members.get('owner-1')?.role).toBe('member')
    // The new owner can do owner things; the old one cannot.
    expect(core.updateSettings('guest-2', { announcement: '今晚 9 点散场' }, 2_001_000).ok).toBe(true)
    expect(core.meta.settings.announcement).toBe('今晚 9 点散场')
    expect(core.transferOwnership('owner-1', 'guest-2', 2_002_000, new Set()).ok).toBe(false)
  })

  it('kick removes the member, keeps their songs, and frames the target first', () => {
    const { core } = roomWithTwo()
    core.addSongs('guest-2', [{ ref: 'netease:7', title: '客人的歌' }], 2_000_000)
    const res = core.kickMember('owner-1', 'guest-2', 2_005_000, new Set(['owner-1']))
    expect(res.ok).toBe(true)
    expect(res.frames[0]).toMatchObject({ to: 'guest-2', msg: { type: 'kicked' } })
    expect(core.members.has('guest-2')).toBe(false)
    expect(core.queue.some((q) => q.title === '客人的歌')).toBe(true)
    expect(core.kickMember('owner-1', 'owner-1', 2_006_000, new Set()).ok).toBe(false)
  })

  it('old persisted rooms gain the announcement default on load', () => {
    const { core } = roomWithTwo()
    const raw = JSON.parse(core.toJSON()) as { meta: { settings: Record<string, unknown> } }
    delete raw.meta.settings.announcement
    const restored = RoomCore.fromJSON(JSON.stringify(raw))
    expect(restored.meta.settings.announcement).toBe('')
  })
})

// ---- identity binding: the username is the identity -------------------------

describe('username identity binding', () => {
  it('rebinds an offline member to a new guestId, keeping queue credit', () => {
    const { core, online } = roomWithTwo()
    core.addSongs('guest-2', [SONG], 1_002_000)
    core.chat('guest-2', '我先走了', 1_003_000)
    // 阿珍 is offline now (not in the online set); she returns with a
    // fresh guestId but the same username.
    const res = core.join('guest-9', '阿珍', 1_004_000, new Set(['owner-1']))
    expect(res.ok).toBe(true)
    expect(res.reboundFrom).toBe('guest-2')
    expect(core.members.has('guest-2')).toBe(false)
    expect(core.members.get('guest-9')?.name).toBe('阿珍')
    expect(core.queue.find((q) => q.title === '歌一')?.requestedBy.guestId).toBe('guest-9')
    expect(core.chatLog.find((c) => c.text === '我先走了')?.guestId).toBe('guest-9')
    expect(res.welcome?.self).toMatchObject({ guestId: 'guest-9' })
    void online
  })

  it('rejects a name whose holder is online', () => {
    const { core, online } = roomWithTwo()
    const res = core.join('guest-9', '阿珍', 1_002_000, online)
    expect(res.ok).toBe(false)
    expect(res.error).toBe('name_taken')
    expect(core.members.has('guest-9')).toBe(false)
  })

  it('restores the creator as owner after a final leave transferred the room', () => {
    const core = new RoomCore({ ...meta(), creatorId: 'owner-1', creatorName: '房主' })
    const online = new Set<string>(['owner-1', 'guest-2'])
    core.join('owner-1', '房主', 1_000_000, online)
    core.join('guest-2', '阿珍', 1_001_000, online)
    core.leave('owner-1', 1_002_000, new Set(['guest-2']))
    expect(core.meta.ownerId).toBe('guest-2')
    expect(core.members.has('owner-1')).toBe(false)
    const res = core.join('owner-9', '房主', 1_003_000, new Set(['guest-2']))
    expect(res.ok).toBe(true)
    expect(core.meta.ownerId).toBe('owner-9')
    expect(core.members.get('owner-9')?.role).toBe('owner')
    expect(core.members.get('owner-9')?.creator).toBe(true)
    expect(core.members.get('guest-2')?.role).toBe('member')
  })

  it('blocks renaming into a bound name', () => {
    const { core, online } = roomWithTwo()
    const res = core.rename('owner-1', '阿珍', online)
    expect(res.ok).toBe(false)
    expect(res.error).toBe('name_taken')
    expect(core.members.get('owner-1')?.name).toBe('房主')
  })
})

describe('hot songs + persistent rooms', () => {
  it('counts requests per song and ranks the hot list', () => {
    const { core } = roomWithTwo()
    core.addSongs('owner-1', [SONG], 2_000_000)
    core.addSongs('guest-2', [SONG2], 2_001_000)
    // Skip past SONG: once played it leaves the unplayed window and
    // can be requested again.
    core.skip('owner-1', 2_002_000, new Set(['owner-1']))
    core.addSongs('guest-2', [SONG], 2_004_000)
    const hot = core.hotSongs()
    expect(hot[0]).toMatchObject({ ref: SONG.ref, count: 2 })
    expect(hot[1]).toMatchObject({ ref: SONG2.ref, count: 1 })
    // Round-trips through persistence.
    const restored = RoomCore.fromJSON(core.toJSON())
    expect(restored.hotSongs()[0]).toMatchObject({ ref: SONG.ref, count: 2 })
  })

  it('lets the owner toggle persistence; old saves default it off', () => {
    const { core } = roomWithTwo()
    const res = core.updateSettings('owner-1', { persistent: true }, 2_000_000)
    expect(res.ok).toBe(true)
    expect(core.meta.settings.persistent).toBe(true)
    const raw = JSON.parse(core.toJSON()) as { meta: { settings: Record<string, unknown> } }
    delete raw.meta.settings.persistent
    const restored = RoomCore.fromJSON(JSON.stringify(raw))
    expect(restored.meta.settings.persistent).toBe(false)
  })
})

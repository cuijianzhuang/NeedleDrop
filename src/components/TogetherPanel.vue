<script setup lang="ts">
// Listen Together — the room panel. It reuses the player panel's
// shell position (right side, same top/width language as the
// tracks/lyrics panel) with three tabs — queue, chat, members —
// plus a song-request view (search across the four sources, or
// pick from the site library) reached from the header.
// Queue rows borrow openmusic's row language: the current item is
// highlighted with a dancing equalizer, every row credits who
// requested it, and controllers get row-end actions.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useTogetherStore } from '../store/togetherStore'
import { useLibraryStore } from '../store/libraryStore'
import { useSiteStore } from '../store/siteStore'
import { roomSourceBadge } from '../services/togetherService'
import { neteaseApi } from '../services/neteaseService'
import {
  sourceApi,
  SOURCE_LABELS,
  type SourceServer,
} from '../services/sourceService'

const together = useTogetherStore()
const libraryStore = useLibraryStore()
const siteStore = useSiteStore()

const nowTick = ref(Date.now())
const ticker = setInterval(() => {
  nowTick.value = Date.now()
}, 1000)
onBeforeUnmount(() => clearInterval(ticker))

const progressPct = computed(() => {
  void nowTick.value
  const p = together.playback
  if (!p?.durationSec) return 0
  return Math.min(100, (together.expectedPosition() / p.durationSec) * 100)
})

function fmt(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec)) return '--:--'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

const currentTimeText = computed(() => {
  void nowTick.value
  return fmt(together.expectedPosition())
})

// ------------------------------------------------------------ queue actions

const dragId = ref<string | null>(null)
function onDragStart(itemId: string): void {
  if (together.isOwner) dragId.value = itemId
}
function onDrop(toIndex: number): void {
  if (dragId.value) together.moveSong(dragId.value, toIndex)
  dragId.value = null
}

function canRemove(item: { requestedBy: { guestId: string } }): boolean {
  return together.isOwner || item.requestedBy.guestId === together.selfId
}

const flashId = ref<string | null>(null)
function locateItem(itemId: string): void {
  together.panelTab = 'queue'
  flashId.value = itemId
  void nextTick(() => {
    document
      .querySelector(`.tp-row[data-item="${itemId}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setTimeout(() => {
      flashId.value = null
    }, 1600)
  })
}

// ------------------------------------------------------------ request view

const showRequest = ref(false)

// ------------------------------------------------------------ share view

const showShare = ref(false)
const qrDataUrl = ref('')
async function toggleShare(): Promise<void> {
  showShare.value = !showShare.value
  if (showShare.value) {
    showRequest.value = false
    try {
      const QRCode = (await import('qrcode')).default
      qrDataUrl.value = await QRCode.toDataURL(together.shareUrl(), {
        width: 220,
        margin: 1,
        color: { dark: '#141416', light: '#ffffff' },
      })
    } catch {
      qrDataUrl.value = ''
    }
  }
}
async function copyShareLink(): Promise<void> {
  const url = together.shareUrl()
  try {
    await navigator.clipboard.writeText(url)
    together.toast('邀请链接已复制')
  } catch {
    together.toast(url)
  }
}

// ------------------------------------------------------------ chat emoji

const EMOJIS = ['❤️', '😂', '🎵', '👏', '🔥', '😭', '👍', '🌹', '🍻', '😴', '💃', '🎧']
const showEmoji = ref(false)
function insertEmoji(emoji: string): void {
  chatInput.value = (chatInput.value + emoji).slice(0, 500)
}

// ------------------------------------------- hot songs (room + NetEase chart)

interface HotChartRow extends PickRow {
  count?: number
}
const hotChart = ref<HotChartRow[]>([])
let hotChartTried = false
async function loadHotChart(): Promise<void> {
  if (hotChartTried) return
  hotChartTried = true
  try {
    // The NetEase 热歌榜 playlist — the chart openmusic mirrors.
    const chart = await neteaseApi.playlist(3778678)
    hotChart.value = chart.songs.slice(0, 12).map((s) => ({
      ref: `netease:${s.id}`,
      title: s.name,
      artist: s.artists,
      cover: s.cover,
      durationSec: s.duration,
    }))
  } catch {
    hotChart.value = []
  }
}
function openRequest(): void {
  showRequest.value = !showRequest.value
  if (showRequest.value) {
    showShare.value = false
    void loadHotChart()
  }
}

// ------------------------------------------------------------ dissolve

function onDissolve(): void {
  if (window.confirm('解散房间？所有人都会被送回大厅，队列和聊天记录一并清空。')) {
    together.dissolveRoom()
  }
}
type RequestSource = 'library' | 'netease' | SourceServer
const requestSource = ref<RequestSource>('netease')
const keywords = ref('')
const searching = ref(false)
const searchError = ref('')
const addedRefs = ref<Set<string>>(new Set())

interface PickRow {
  ref: string
  title: string
  artist: string
  cover: string
  durationSec: number | null
}
const results = ref<PickRow[]>([])

const sourceTabs = computed<Array<{ key: RequestSource; label: string }>>(() => {
  const tabs: Array<{ key: RequestSource; label: string }> = [
    { key: 'netease', label: '网易云' },
  ]
  if (siteStore.config.metingApiUrl) {
    tabs.push(
      { key: 'tencent', label: SOURCE_LABELS.tencent },
      { key: 'qishui', label: SOURCE_LABELS.qishui },
      { key: 'kugou', label: SOURCE_LABELS.kugou },
    )
  }
  tabs.push({ key: 'library', label: '曲库' })
  return tabs
})

async function runSearch(): Promise<void> {
  const kw = keywords.value.trim()
  if (!kw || requestSource.value === 'library') return
  searching.value = true
  searchError.value = ''
  try {
    if (requestSource.value === 'netease') {
      const data = await neteaseApi.searchSongs(kw)
      results.value = data.songs.map((s) => ({
        ref: `netease:${s.id}`,
        title: s.name,
        artist: s.artists,
        cover: s.cover,
        durationSec: s.duration || null,
      }))
    } else {
      const server = requestSource.value
      const data = await sourceApi.searchSongs(server, kw)
      results.value = data.songs.map((s) => ({
        ref: `${server}:${s.id}`,
        title: s.name,
        artist: s.artists,
        cover: s.cover,
        durationSec: s.duration || null,
      }))
    }
    if (!results.value.length) searchError.value = '没有找到，换个关键词试试'
  } catch {
    searchError.value = '搜索失败，稍后再试'
    results.value = []
  } finally {
    searching.value = false
  }
}

function addPick(row: PickRow): void {
  together.addSongs([
    {
      ref: row.ref,
      title: row.title,
      artist: row.artist,
      cover: row.cover,
      durationSec: row.durationSec,
    },
  ])
  addedRefs.value = new Set([...addedRefs.value, row.ref])
}

const expandedAlbum = ref<string | null>(null)
function addLibrarySong(albumId: string, artist: string, cover: string, song: { track: number; title: string; coverSrc?: string }): void {
  const ref = `library:${albumId}:${song.track}`
  together.addSongs([
    {
      ref,
      title: song.title,
      artist,
      cover: song.coverSrc || cover,
      durationSec: null,
    },
  ])
  addedRefs.value = new Set([...addedRefs.value, ref])
}

// ------------------------------------------------------------ owner extras

const announcementDraft = ref('')
const passwordDraft = ref('')
function saveAnnouncement(): void {
  together.updateSettings({ announcement: announcementDraft.value })
}
function savePassword(): void {
  together.updateSettings({ password: passwordDraft.value } as Record<string, unknown>)
  passwordDraft.value = ''
}
function onTransfer(member: { guestId: string; name: string }): void {
  if (window.confirm(`把房主转让给 ${member.name}？你将变为普通成员。`)) {
    together.transferOwnership(member.guestId)
  }
}
function onKick(member: { guestId: string; name: string }): void {
  if (window.confirm(`把 ${member.name} 请出房间？对方可用房码重新加入。`)) {
    together.kickMember(member.guestId)
  }
}

// ------------------------------------------------------------ chat

const chatInput = ref('')
const chatScroll = ref<HTMLElement | null>(null)

function scrollChatToBottom(): void {
  void nextTick(() => {
    const el = chatScroll.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

watch(
  () => together.chatLog.length,
  () => {
    if (together.panelTab === 'chat') scrollChatToBottom()
  },
)
watch(
  () => together.panelTab,
  (tab) => {
    if (tab === 'chat') scrollChatToBottom()
  },
)

function sendChat(): void {
  const text = chatInput.value.trim()
  if (!text) return
  together.sendChat(text)
  chatInput.value = ''
}

function onSongCard(message: { songRef?: string }): void {
  if (!message.songRef) return
  const item = together.queue.find((q) => q.ref === message.songRef)
  if (item) locateItem(item.id)
}
</script>

<template>
  <aside v-if="together.active && together.panelOpen" class="together-panel">
    <div class="tp-progress"><span :style="{ width: `${progressPct}%` }" /></div>
    <header class="tp-head">
      <div class="tp-title">
        <strong>{{ together.roomName }}</strong>
        <span class="tp-code">{{ together.code }}</span>
      </div>
      <div class="tp-head-actions">
        <button class="tp-add" :class="{ on: showShare }" @click="toggleShare">分享</button>
        <button class="tp-add" :class="{ on: showRequest }" @click="openRequest">
          {{ showRequest ? '完成' : '+ 点歌' }}
        </button>
        <button class="tp-close" aria-label="关闭面板" @click="together.panelOpen = false">×</button>
      </div>
    </header>

    <section v-if="showShare" class="tp-body tp-share">
      <img v-if="qrDataUrl" :src="qrDataUrl" alt="进房二维码" class="tp-qr" />
      <p class="tp-share-url">{{ together.shareUrl() }}</p>
      <button class="tp-share-copy" @click="copyShareLink">复制邀请链接</button>
      <p class="tp-hint">扫码或点链接进房{{ together.hasPassword ? '（链接已带密码，免输入）' : '' }}</p>
    </section>

    <template v-if="showRequest">
      <nav class="tp-tabs tp-sources">
        <button
          v-for="tab in sourceTabs"
          :key="tab.key"
          :class="{ active: requestSource === tab.key }"
          @click="requestSource = tab.key"
        >{{ tab.label }}</button>
      </nav>
      <section class="tp-body">
        <template v-if="requestSource !== 'library'">
          <div class="tp-search">
            <input
              v-model="keywords"
              placeholder="搜索歌曲、歌手"
              @keyup.enter="runSearch"
            />
            <button :disabled="searching" @click="runSearch">{{ searching ? '…' : '搜索' }}</button>
          </div>
          <p v-if="searchError" class="tp-hint">{{ searchError }}</p>
          <template v-if="!results.length && !keywords">
            <template v-if="together.hotSongs.length">
              <h5 class="tp-hot-title">本房间热门</h5>
              <ul class="tp-picks">
                <li v-for="hot in together.hotSongs" :key="`room-${hot.ref}`" class="tp-pick">
                  <span class="tp-cover tp-cover-empty">♪</span>
                  <span class="tp-song">
                    <span class="tp-song-title">{{ hot.title }}</span>
                    <span class="tp-song-meta">{{ hot.artist }} · 点过 {{ hot.count }} 次</span>
                  </span>
                  <button
                    class="tp-add-btn"
                    :disabled="addedRefs.has(hot.ref)"
                    @click="addPick({ ref: hot.ref, title: hot.title, artist: hot.artist, cover: '', durationSec: null })"
                  >{{ addedRefs.has(hot.ref) ? '已点' : '点歌' }}</button>
                </li>
              </ul>
            </template>
            <template v-if="requestSource === 'netease' && hotChart.length">
              <h5 class="tp-hot-title">网易热歌榜</h5>
              <ul class="tp-picks">
                <li v-for="row in hotChart" :key="`chart-${row.ref}`" class="tp-pick">
                  <img v-if="row.cover" :src="row.cover" alt="" class="tp-cover" />
                  <span v-else class="tp-cover tp-cover-empty">♪</span>
                  <span class="tp-song">
                    <span class="tp-song-title">{{ row.title }}</span>
                    <span class="tp-song-meta">{{ row.artist }}</span>
                  </span>
                  <span class="tp-dur">{{ fmt(row.durationSec) }}</span>
                  <button
                    class="tp-add-btn"
                    :disabled="addedRefs.has(row.ref)"
                    @click="addPick(row)"
                  >{{ addedRefs.has(row.ref) ? '已点' : '点歌' }}</button>
                </li>
              </ul>
            </template>
          </template>
          <ul class="tp-picks">
            <li v-for="row in results" :key="row.ref" class="tp-pick">
              <img v-if="row.cover" :src="row.cover" alt="" class="tp-cover" />
              <span v-else class="tp-cover tp-cover-empty">♪</span>
              <span class="tp-song">
                <span class="tp-song-title">{{ row.title }}</span>
                <span class="tp-song-meta">{{ row.artist }}</span>
              </span>
              <span class="tp-dur">{{ fmt(row.durationSec) }}</span>
              <button
                class="tp-add-btn"
                :disabled="addedRefs.has(row.ref)"
                @click="addPick(row)"
              >{{ addedRefs.has(row.ref) ? '已点' : '点歌' }}</button>
            </li>
          </ul>
        </template>
        <template v-else>
          <ul class="tp-picks">
            <template v-for="album in libraryStore.albums" :key="album.id">
              <li class="tp-pick tp-album" @click="expandedAlbum = expandedAlbum === String(album.id) ? null : String(album.id)">
                <img v-if="album.coverSrc" :src="album.coverSrc" alt="" class="tp-cover" />
                <span v-else class="tp-cover tp-cover-empty">♪</span>
                <span class="tp-song">
                  <span class="tp-song-title">{{ album.title }}</span>
                  <span class="tp-song-meta">{{ album.artist }} · {{ album.songs.length }} 首</span>
                </span>
                <span class="tp-dur">{{ expandedAlbum === String(album.id) ? '▾' : '▸' }}</span>
              </li>
              <template v-if="expandedAlbum === String(album.id)">
                <li v-for="song in album.songs" :key="song.track" class="tp-pick tp-track">
                  <span class="tp-idx">{{ song.track }}</span>
                  <span class="tp-song">
                    <span class="tp-song-title">{{ song.title }}</span>
                  </span>
                  <button
                    class="tp-add-btn"
                    :disabled="addedRefs.has(`library:${album.id}:${song.track}`)"
                    @click="addLibrarySong(String(album.id), album.artist, album.coverSrc, song)"
                  >{{ addedRefs.has(`library:${album.id}:${song.track}`) ? '已点' : '点歌' }}</button>
                </li>
              </template>
            </template>
          </ul>
        </template>
      </section>
    </template>

    <template v-if="!showRequest && !showShare">
      <nav class="tp-tabs">
        <button :class="{ active: together.panelTab === 'queue' }" @click="together.panelTab = 'queue'">
          队列 · {{ together.queue.length }}
        </button>
        <button :class="{ active: together.panelTab === 'chat' }" @click="together.panelTab = 'chat'">
          聊天
        </button>
        <button :class="{ active: together.panelTab === 'members' }" @click="together.panelTab = 'members'">
          成员 · {{ together.onlineCount }}/{{ together.members.length }}
        </button>
      </nav>

      <section v-if="together.panelTab === 'queue'" class="tp-body">
        <p v-if="together.settings.announcement" class="tp-announce">📢 {{ together.settings.announcement }}</p>
        <p class="tp-now">
          <span v-if="together.currentItem">正在播放：{{ together.currentItem.title }}</span>
          <span v-else>房间空闲，点一首歌开始</span>
          <span v-if="together.playback?.durationSec" class="tp-time">
            {{ currentTimeText }} / {{ fmt(together.playback.durationSec) }}
          </span>
        </p>
        <ul class="tp-queue">
          <li
            v-for="(item, i) in together.queue"
            :key="item.id"
            class="tp-row"
            :class="{ current: item.id === together.playback?.itemId, flash: item.id === flashId }"
            :data-item="item.id"
            :draggable="together.isOwner"
            @dragstart="onDragStart(item.id)"
            @dragover.prevent
            @drop="onDrop(i)"
            @click="together.intentPlayItem(item.id)"
          >
            <span class="tp-idx">
              <span v-if="item.id === together.playback?.itemId" class="tp-eq" :class="{ paused: !together.playback?.isPlaying }">
                <i /><i /><i />
              </span>
              <span v-else>{{ i + 1 }}</span>
            </span>
            <img v-if="item.cover" :src="item.cover" alt="" class="tp-cover" />
            <span v-else class="tp-cover tp-cover-empty">♪</span>
            <span class="tp-song">
              <span class="tp-song-title">{{ item.title }}</span>
              <span class="tp-song-meta">{{ item.artist }} · {{ item.requestedBy.name }} 点的歌</span>
            </span>
            <span v-if="roomSourceBadge(item.ref)" class="tp-badge">{{ roomSourceBadge(item.ref) }}</span>
            <span class="tp-dur">{{ fmt(item.durationSec) }}</span>
            <span class="tp-actions" @click.stop>
              <button
                v-if="together.isOwner && item.id !== together.playback?.itemId"
                title="置顶为下一首"
                @click="together.moveSong(item.id, (together.queue.findIndex(q => q.id === together.playback?.itemId) + 1))"
              >⚡</button>
              <button v-if="canRemove(item)" title="移除" @click="together.removeSong(item.id)">🗑</button>
            </span>
          </li>
        </ul>
        <p v-if="!together.queue.length" class="tp-empty">队列是空的，点右上角「+ 点歌」加几首</p>
      </section>

      <section v-else-if="together.panelTab === 'chat'" class="tp-body tp-chat-body">
        <div ref="chatScroll" class="tp-chat-list">
          <template v-for="m in together.chatLog" :key="m.id">
            <p v-if="m.kind === 'system'" class="tp-chat-system">{{ m.text }}</p>
            <button
              v-else-if="m.kind === 'song-card'"
              class="tp-chat-card"
              @click="onSongCard(m)"
            >
              <span class="tp-chat-card-icon">♪</span>
              <span class="tp-chat-card-text">{{ m.text }}</span>
              <span class="tp-chat-card-go">定位 →</span>
            </button>
            <div
              v-else
              class="tp-chat-msg"
              :class="{ self: m.guestId === together.selfId }"
            >
              <span class="tp-chat-name">{{ m.guestId === together.selfId ? '我' : m.name }}</span>
              <span class="tp-chat-text">{{ m.text }}</span>
            </div>
          </template>
          <p v-if="!together.chatLog.length" class="tp-empty">暂无消息，打个招呼吧</p>
        </div>
        <div v-if="showEmoji" class="tp-emoji-row">
          <button v-for="e in EMOJIS" :key="e" @click="insertEmoji(e)">{{ e }}</button>
        </div>
        <div class="tp-chat-input">
          <button class="tp-chat-emoji" title="表情" @click="showEmoji = !showEmoji">😊</button>
          <button
            v-if="together.isOwner"
            class="tp-chat-clear"
            title="清空聊天记录"
            @click="together.clearChat()"
          >清屏</button>
          <input
            v-model="chatInput"
            maxlength="500"
            placeholder="说点什么…"
            @keyup.enter="sendChat"
          />
          <button class="tp-chat-send" @click="sendChat">发送</button>
        </div>
      </section>

      <section v-else class="tp-body">
        <ul class="tp-members">
          <li v-for="m in together.members" :key="m.guestId" class="tp-member">
            <span class="tp-avatar" :class="{ offline: !m.online }">{{ (m.name || '客').slice(0, 1) }}</span>
            <span class="tp-member-name">
              {{ m.name }}
              <span v-if="m.guestId === together.selfId" class="tp-self">（我）</span>
            </span>
            <span v-if="m.role === 'owner'" class="tp-owner-badge">房主</span>
            <span class="tp-online" :class="{ on: m.online }">{{ m.online ? '在线' : '离线' }}</span>
            <span v-if="together.isOwner && m.guestId !== together.selfId" class="tp-actions">
              <button title="转让房主" @click="onTransfer(m)">转让</button>
              <button class="danger" title="请出房间" @click="onKick(m)">请出</button>
            </span>
          </li>
        </ul>

        <div v-if="together.isOwner" class="tp-settings">
          <h4>房间设置</h4>
          <label class="tp-switch">
            <span>成员可直接控制播放</span>
            <input
              type="checkbox"
              :checked="together.settings.allowGuestControl"
              @change="together.updateSettings({ allowGuestControl: ($event.target as HTMLInputElement).checked })"
            />
          </label>
          <label class="tp-switch">
            <span>仅房主点歌</span>
            <input
              type="checkbox"
              :checked="together.settings.ownerOnlyRequest"
              @change="together.updateSettings({ ownerOnlyRequest: ($event.target as HTMLInputElement).checked })"
            />
          </label>
          <label class="tp-switch">
            <span>常驻房间（不自动散场）</span>
            <input
              type="checkbox"
              :checked="together.settings.persistent"
              @change="together.updateSettings({ persistent: ($event.target as HTMLInputElement).checked })"
            />
          </label>
          <div class="tp-field">
            <span>房间公告</span>
            <div class="tp-field-row">
              <input
                v-model="announcementDraft"
                maxlength="120"
                :placeholder="together.settings.announcement || '写一句公告，显示在队列顶部'"
              />
              <button @click="saveAnnouncement">保存</button>
            </div>
          </div>
          <div class="tp-field">
            <span>房间密码</span>
            <div class="tp-field-row">
              <input
                v-model="passwordDraft"
                type="password"
                autocomplete="new-password"
                placeholder="输入新密码；留空并保存 = 清除密码"
              />
              <button @click="savePassword">保存</button>
            </div>
          </div>
          <button class="tp-dissolve" @click="onDissolve">解散房间</button>
          <div class="tp-mode">
            <span>播放模式</span>
            <div class="tp-mode-btns">
              <button :class="{ active: together.playback?.mode === 'loop' }" @click="together.updateSettings({ mode: 'loop' })">队列循环</button>
              <button :class="{ active: together.playback?.mode === 'stop' }" @click="together.updateSettings({ mode: 'stop' })">播完停</button>
              <button :class="{ active: together.playback?.mode === 'single' }" @click="together.updateSettings({ mode: 'single' })">单曲循环</button>
            </div>
          </div>
        </div>
      </section>
    </template>
  </aside>
</template>

<style scoped>
.together-panel {
  /* The player stage centres its text; without this the panel
     inherits text-align: center and member names, settings labels
     and chat names all float to the middle of their rows. */
  text-align: left;
  position: fixed;
  top: 88px;
  right: 18px;
  width: min(400px, 92vw);
  max-height: calc(100vh - 206px);
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  background: linear-gradient(160deg, rgba(24, 23, 28, 0.92), rgba(12, 12, 15, 0.94));
  border: 1px solid rgba(255, 255, 255, 0.09);
  backdrop-filter: blur(18px);
  color: #eceae5;
  z-index: 1100;
  overflow: hidden;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.5);
}
.tp-progress {
  height: 2px;
  background: rgba(255, 255, 255, 0.08);
  flex: none;
}
.tp-progress span {
  display: block;
  height: 100%;
  background: #e5484d;
  transition: width 1s linear;
}
.tp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px 8px;
}
.tp-title { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.tp-title strong {
  font-size: 15px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tp-code {
  font-family: ui-monospace, monospace;
  color: #ff5a52;
  font-size: 12px;
  letter-spacing: 0.08em;
}
.tp-head-actions { display: flex; align-items: center; gap: 8px; flex: none; }
.tp-add {
  background: #c8372d;
  border: none;
  color: #fff;
  border-radius: 999px;
  padding: 5px 13px;
  font-size: 12.5px;
  cursor: pointer;
}
.tp-add.on { background: rgba(255, 255, 255, 0.1); }
.tp-close {
  background: none;
  border: none;
  color: rgba(236, 234, 229, 0.6);
  font-size: 20px;
  cursor: pointer;
  line-height: 1;
  padding: 2px 4px;
}
.tp-tabs {
  display: flex;
  gap: 6px;
  padding: 0 16px 10px;
}
.tp-tabs button {
  flex: 1;
  padding: 6px 0;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(255, 255, 255, 0.04);
  color: rgba(236, 234, 229, 0.75);
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
}
.tp-tabs button.active {
  background: rgba(229, 72, 77, 0.18);
  border-color: rgba(229, 72, 77, 0.45);
  color: #fff;
}
.tp-sources { flex-wrap: wrap; }
.tp-sources button { flex: 1 1 30%; }
.tp-body {
  overflow-y: auto;
  padding: 0 10px 12px;
}
.tp-now {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  margin: 2px 6px 10px;
  font-size: 12.5px;
  color: rgba(236, 234, 229, 0.65);
}
.tp-time { font-variant-numeric: tabular-nums; flex: none; }
.tp-queue, .tp-members, .tp-picks { list-style: none; margin: 0; padding: 0; }
.tp-row, .tp-pick {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 8px;
  border-radius: 10px;
  cursor: pointer;
}
.tp-row:hover, .tp-pick:hover { background: rgba(255, 255, 255, 0.05); }
.tp-row.current { background: rgba(229, 72, 77, 0.12); }
.tp-row.current .tp-song-title { color: #ff6b6f; }
.tp-row.flash { background: rgba(240, 200, 90, 0.22); }
.tp-idx {
  width: 18px;
  flex: none;
  text-align: center;
  font-size: 12px;
  color: rgba(236, 234, 229, 0.5);
  font-variant-numeric: tabular-nums;
}
.tp-eq { display: inline-flex; align-items: flex-end; gap: 1.5px; height: 12px; }
.tp-eq i {
  width: 3px;
  background: #e5484d;
  animation: eq-bounce 0.9s ease-in-out infinite;
}
.tp-eq i:nth-child(1) { height: 60%; animation-delay: 0s; }
.tp-eq i:nth-child(2) { height: 100%; animation-delay: 0.25s; }
.tp-eq i:nth-child(3) { height: 45%; animation-delay: 0.5s; }
.tp-eq.paused i { animation-play-state: paused; }
@keyframes eq-bounce {
  0%, 100% { transform: scaleY(0.5); }
  50% { transform: scaleY(1.15); }
}
.tp-cover {
  width: 40px;
  height: 40px;
  border-radius: 7px;
  object-fit: cover;
  flex: none;
  background: #26262c;
}
.tp-cover-empty {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.35);
  font-size: 17px;
}
.tp-song { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.tp-song-title {
  font-size: 13.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tp-song-meta {
  font-size: 11.5px;
  color: rgba(236, 234, 229, 0.5);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tp-dur {
  font-size: 11.5px;
  color: rgba(236, 234, 229, 0.45);
  font-variant-numeric: tabular-nums;
  flex: none;
}
.tp-actions { display: inline-flex; gap: 2px; flex: none; }
.tp-actions button {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 999px;
  color: #ddd9d2;
  font-size: 12px;
  cursor: pointer;
  padding: 3px 10px;
}
.tp-actions button.danger { color: #ff9d94; border-color: rgba(255, 122, 110, 0.35); }
.tp-announce {
  margin: 2px 6px 10px;
  padding: 7px 11px;
  border-radius: 9px;
  background: rgba(240, 200, 90, 0.1);
  border: 1px solid rgba(240, 200, 90, 0.3);
  color: #f3e2ac;
  font-size: 12.5px;
  line-height: 1.5;
}
.tp-badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: rgba(236, 234, 229, 0.75);
  font-size: 10.5px;
}
.tp-field { margin-top: 12px; font-size: 13px; }
.tp-field-row { display: flex; gap: 7px; margin-top: 7px; }
.tp-field-row input {
  flex: 1;
  min-width: 0;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.11);
  border-radius: 8px;
  padding: 7px 11px;
  color: #fff;
  font-size: 13px;
  outline: none;
}
.tp-field-row input:focus { border-color: rgba(229, 72, 77, 0.55); }
.tp-field-row button {
  flex: none;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: #eceae5;
  border-radius: 8px;
  padding: 0 14px;
  font-size: 12.5px;
  cursor: pointer;
}
.tp-empty, .tp-hint {
  margin: 18px 6px;
  font-size: 13px;
  color: rgba(236, 234, 229, 0.5);
  text-align: center;
}
.tp-hint { margin: 10px 6px; }
.tp-search {
  display: flex;
  gap: 8px;
  margin: 2px 2px 10px;
}
.tp-search input {
  flex: 1;
  min-width: 0;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.11);
  border-radius: 9px;
  padding: 8px 12px;
  color: #fff;
  font-size: 13.5px;
  outline: none;
}
.tp-search input:focus { border-color: rgba(229, 72, 77, 0.55); }
.tp-search button {
  flex: none;
  background: #c8372d;
  border: none;
  color: #fff;
  border-radius: 9px;
  padding: 0 16px;
  font-size: 13px;
  cursor: pointer;
}
.tp-add-btn {
  flex: none;
  background: rgba(229, 72, 77, 0.16);
  border: 1px solid rgba(229, 72, 77, 0.5);
  color: #ff8a84;
  border-radius: 999px;
  padding: 4px 12px;
  font-size: 12px;
  cursor: pointer;
}
.tp-add-btn:disabled {
  background: rgba(255, 255, 255, 0.05);
  border-color: rgba(255, 255, 255, 0.1);
  color: rgba(236, 234, 229, 0.4);
  cursor: default;
}
.tp-track { padding-left: 30px; cursor: default; }
.tp-member {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
}
.tp-avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: #3a3f4a;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: #fff;
  flex: none;
}
.tp-avatar.offline { opacity: 0.45; }
.tp-member-name { flex: 1; font-size: 13.5px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tp-self { color: rgba(236, 234, 229, 0.45); font-size: 12px; }
.tp-owner-badge {
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid rgba(240, 200, 90, 0.65);
  color: #f0c85a;
  font-size: 11px;
  flex: none;
}
.tp-online { font-size: 11.5px; color: rgba(236, 234, 229, 0.4); flex: none; }
.tp-online.on { color: #3ecf6e; }
.tp-settings {
  margin-top: 14px;
  padding: 12px 8px 4px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.tp-settings h4 { margin: 0 0 10px; font-size: 13px; color: rgba(236, 234, 229, 0.8); }
.tp-switch {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13px;
  padding: 6px 0;
  cursor: pointer;
}
.tp-switch input[type='checkbox'] { accent-color: #e5484d; width: 17px; height: 17px; flex: none; cursor: pointer; }
.tp-share { align-items: center; text-align: center; padding: 18px 14px; }
.tp-qr { width: 200px; height: 200px; border-radius: 12px; background: #fff; }
.tp-share-url { font-size: 12px; color: rgba(236, 234, 229, 0.65); overflow-wrap: anywhere; margin: 12px 0 10px; }
.tp-share-copy {
  border: none;
  border-radius: 999px;
  background: #e5484d;
  color: #fff;
  font-size: 13.5px;
  padding: 8px 20px;
  cursor: pointer;
}
.tp-hot-title { margin: 12px 2px 6px; font-size: 12.5px; color: rgba(236, 234, 229, 0.75); font-weight: 600; }
.tp-emoji-row {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 8px 4px 2px;
}
.tp-emoji-row button {
  background: none;
  border: none;
  font-size: 20px;
  cursor: pointer;
  padding: 3px 5px;
  border-radius: 8px;
}
.tp-emoji-row button:hover { background: rgba(255, 255, 255, 0.08); }
.tp-chat-emoji {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 999px;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  padding: 5px 8px;
}
.tp-dissolve {
  width: 100%;
  margin-top: 14px;
  padding: 8px 0;
  border-radius: 9px;
  border: 1px solid rgba(255, 122, 110, 0.4);
  background: rgba(255, 122, 110, 0.08);
  color: #ff9d94;
  font-size: 13px;
  cursor: pointer;
}
.tp-mode { margin-top: 8px; font-size: 13px; }
.tp-mode-btns { display: flex; gap: 6px; margin-top: 7px; }
.tp-mode-btns button {
  flex: 1;
  padding: 5px 0;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.04);
  color: rgba(236, 234, 229, 0.75);
  font-size: 12px;
  cursor: pointer;
}
.tp-mode-btns button.active {
  background: rgba(229, 72, 77, 0.18);
  border-color: rgba(229, 72, 77, 0.45);
  color: #fff;
}
/* ---- chat ---- */
.tp-chat-body {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-height: 260px;
}
.tp-chat-list {
  flex: 1;
  overflow-y: auto;
  padding: 2px 4px 8px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.tp-chat-system {
  margin: 2px auto;
  padding: 3px 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  color: rgba(236, 234, 229, 0.55);
  font-size: 11.5px;
  text-align: center;
  max-width: 92%;
}
.tp-chat-card {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 auto;
  max-width: 92%;
  padding: 6px 12px;
  border-radius: 10px;
  background: rgba(229, 72, 77, 0.1);
  border: 1px solid rgba(229, 72, 77, 0.3);
  color: #f3d9d7;
  font-size: 12.5px;
  cursor: pointer;
  text-align: left;
}
.tp-chat-card-icon { color: #ff6b6f; flex: none; }
.tp-chat-card-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tp-chat-card-go { color: rgba(243, 217, 215, 0.55); font-size: 11px; flex: none; }
.tp-chat-msg {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-width: 88%;
  align-self: flex-start;
}
.tp-chat-msg.self { align-self: flex-end; align-items: flex-end; }
.tp-chat-name { font-size: 11px; color: rgba(236, 234, 229, 0.45); }
.tp-chat-text {
  padding: 7px 11px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.07);
  font-size: 13.5px;
  line-height: 1.45;
  word-break: break-word;
}
.tp-chat-msg.self .tp-chat-text { background: rgba(200, 55, 45, 0.35); }
.tp-chat-input {
  display: flex;
  gap: 7px;
  padding-top: 9px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  flex: none;
}
.tp-chat-input input {
  flex: 1;
  min-width: 0;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.11);
  border-radius: 999px;
  padding: 8px 14px;
  color: #fff;
  font-size: 13.5px;
  outline: none;
}
.tp-chat-input input:focus { border-color: rgba(229, 72, 77, 0.55); }
.tp-chat-send {
  flex: none;
  background: #c8372d;
  border: none;
  color: #fff;
  border-radius: 999px;
  padding: 0 16px;
  font-size: 13px;
  cursor: pointer;
}
.tp-chat-clear {
  flex: none;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: rgba(236, 234, 229, 0.65);
  border-radius: 999px;
  padding: 0 11px;
  font-size: 12px;
  cursor: pointer;
}
@media (max-width: 767px) {
  .together-panel {
    top: auto;
    bottom: 0;
    right: 0;
    width: 100vw;
    max-height: 62vh;
    border-radius: 16px 16px 0 0;
  }
}
</style>

<script setup lang="ts">
// Right column: room chat (OPENMUSIC-REPLICA §3.5). Same rendering
// language as the legacy panel — system pills, song cards that locate
// the queue row, self messages right-aligned — in a full-height panel.
import { nextTick, ref, watch } from 'vue'
import { useTogetherStore, type RoomChatMessage } from '../store/togetherStore'

const together = useTogetherStore()
const chatInput = ref('')
const showEmoji = ref(false)
const listRef = ref<HTMLElement | null>(null)

const EMOJIS = ['❤️', '😂', '🎵', '👏', '🔥', '😭', '👍', '🌹', '🍻', '😴', '💃', '🎧']

function fmtChatTime(at: number): string {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return sameDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

const lastSent = ref<{ text: string; at: number } | null>(null)

function sendChat(): void {
  const text = chatInput.value.trim()
  if (!text) return
  together.sendChat(text)
  lastSent.value = { text, at: Date.now() }
  chatInput.value = ''
}

// If the server rate-limits the send, the message never lands — give
// the draft back instead of silently dropping it.
watch(
  () => together.chatRejectedAt,
  (at) => {
    if (!at || !lastSent.value) return
    if (Date.now() - lastSent.value.at > 5000) return
    if (!chatInput.value) chatInput.value = lastSent.value.text
  },
)

function insertEmoji(e: string): void {
  chatInput.value = (chatInput.value + e).slice(0, 500)
}

function onSongCard(m: RoomChatMessage): void {
  if (!m.songRef) return
  const item = together.queue.find((q) => q.ref === m.songRef)
  if (!item) return
  const row = document.querySelector(`[data-qid="${item.id}"]`)
  if (row) {
    row.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    row.classList.remove('flash')
    void (row as HTMLElement).offsetWidth
    row.classList.add('flash')
  }
}

watch(
  () => together.chatLog.length,
  async () => {
    await nextTick()
    const el = listRef.value
    if (el) el.scrollTop = el.scrollHeight
  },
)
</script>

<template>
  <section class="room-panel rc">
    <header class="rp-head">
      <span class="rp-title">聊天</span>
      <span class="rp-count">{{ together.onlineCount }} 人在线</span>
      <span class="rp-spacer"></span>
      <button
        v-if="together.isOwner"
        class="rc-clear"
        title="清空聊天记录"
        @click="together.clearChat()"
      >清屏</button>
    </header>
    <div ref="listRef" class="rc-list">
      <template v-for="m in together.chatLog" :key="m.id">
        <p v-if="m.kind === 'system'" class="rc-system">{{ m.text }}</p>
        <button v-else-if="m.kind === 'song-card'" class="rc-card" @click="onSongCard(m)">
          <span class="rc-card-icon">♪</span>
          <span class="rc-card-text">{{ m.text }}</span>
          <span class="rc-card-go">定位 →</span>
        </button>
        <div v-else class="rc-msg" :class="{ self: m.guestId === together.selfId }">
          <span class="rc-name">{{ m.guestId === together.selfId ? '我' : m.name }}<span class="rc-time">{{ fmtChatTime(m.at) }}</span></span>
          <span class="rc-text">{{ m.text }}</span>
        </div>
      </template>
      <p v-if="!together.chatLog.length" class="rp-empty">暂无消息，打个招呼吧</p>
    </div>
    <div v-if="showEmoji" class="rc-emoji-row">
      <button v-for="e in EMOJIS" :key="e" @click="insertEmoji(e)">{{ e }}</button>
    </div>
    <div class="rc-input">
      <button class="rc-emoji" title="表情" @click="showEmoji = !showEmoji">😊</button>
      <input
        v-model="chatInput"
        maxlength="500"
        placeholder="说点什么…"
        @keyup.enter="sendChat"
      />
      <button class="rc-send" @click="sendChat">发送</button>
    </div>
  </section>
</template>

<style scoped>
.room-panel {
  background: rgba(24, 24, 29, 0.86);
  backdrop-filter: blur(14px);
  border: 1px solid #2b2b33;
  border-radius: 16px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  text-align: left;
}
.rp-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 13px 16px 11px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}
.rp-title {
  font-size: 14px;
  font-weight: 700;
  color: #eceae5;
}
.rp-count {
  font-size: 11.5px;
  color: #a1a1aa;
}
.rp-spacer {
  flex: 1;
}
.rp-empty {
  margin: 0;
  padding: 26px 16px;
  text-align: center;
  font-size: 12.5px;
  color: #a1a1aa;
}
.rc-clear {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: rgba(236, 234, 229, 0.65);
  border-radius: 999px;
  padding: 3px 11px;
  font-size: 12px;
  cursor: pointer;
}
.rc-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 12px 8px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.rc-system {
  margin: 0;
  align-self: center;
  font-size: 11px;
  color: #a1a1aa;
  background: rgba(255, 255, 255, 0.05);
  border-radius: 999px;
  padding: 3px 11px;
  text-align: center;
}
.rc-card {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  box-sizing: border-box;
  background: rgba(229, 72, 77, 0.09);
  border: 1px solid rgba(229, 72, 77, 0.25);
  border-radius: 10px;
  padding: 8px 11px;
  color: #eceae5;
  font-size: 12.5px;
  cursor: pointer;
  text-align: left;
}
.rc-card-icon {
  color: #ff6b62;
}
.rc-card-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rc-card-go {
  flex: none;
  font-size: 11px;
  color: #a1a1aa;
}
.rc-msg {
  display: flex;
  flex-direction: column;
  gap: 3px;
  align-items: flex-start;
  max-width: 88%;
}
.rc-msg.self {
  align-self: flex-end;
  align-items: flex-end;
}
.rc-name {
  font-size: 11px;
  color: #a1a1aa;
  padding: 0 2px;
}
.rc-time {
  margin-left: 7px;
  font-size: 10.5px;
  font-weight: 400;
  color: rgba(236, 234, 229, 0.38);
}
.rc-text {
  background: #202026;
  border-radius: 12px;
  padding: 7px 11px;
  font-size: 13px;
  line-height: 1.45;
  color: #eceae5;
  overflow-wrap: anywhere;
}
.rc-msg.self .rc-text {
  background: rgba(229, 72, 77, 0.85);
  color: #fff;
}
.rc-emoji-row {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 8px 12px 2px;
}
.rc-emoji-row button {
  background: none;
  border: none;
  font-size: 19px;
  cursor: pointer;
  padding: 4px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}
.rc-emoji-row button:hover {
  background: rgba(255, 255, 255, 0.08);
}
.rc-input {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}
.rc-emoji {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 999px;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  padding: 6px 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.rc-input input {
  flex: 1;
  min-width: 0;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 999px;
  padding: 8px 13px;
  font-size: 13px;
  color: #eceae5;
  outline: none;
}
.rc-input input:focus {
  border-color: rgba(229, 72, 77, 0.55);
}
.rc-send {
  flex: none;
  background: #e5484d;
  border: none;
  color: #fff;
  border-radius: 999px;
  padding: 8px 15px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
</style>

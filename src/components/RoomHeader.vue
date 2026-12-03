<script setup lang="ts">
// Room top bar (OPENMUSIC-REPLICA §3.2): now-playing cover, room code /
// name / owner badge, member stack, connection state and the room
// actions. Replaces the floating TogetherBar on the room page itself;
// the approval pill and toasts live here too while on this route.
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { useTogetherStore } from '../store/togetherStore'
import { usePlayerStore } from '../store/playerStore'

const together = useTogetherStore()
const player = usePlayerStore()
const router = useRouter()
const announceDismissed = ref(false)

function openPanel(tab: 'queue' | 'members'): void {
  together.panelTab = tab
  together.panelOpen = true
}

function openSearch(): void {
  together.queueView = 'search'
  document.querySelector('.col-queue')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

async function copyShare(): Promise<void> {
  const url = together.shareUrl()
  try {
    await navigator.clipboard.writeText(url)
    together.toast('邀请链接已复制')
  } catch {
    together.toast(url)
  }
}

function leave(): void {
  together.leaveRoom()
  void router.replace('/together')
}
</script>

<template>
  <header class="room-header">
    <div class="rh-left">
      <span class="rh-brand">NeedleDrop</span>
      <button class="rh-cover" title="打开独立播放页" @click="router.push('/playing')">
        <img v-if="player.currentCoverSrc" :src="player.currentCoverSrc" alt="" />
        <span v-else class="rh-cover-empty">♪</span>
      </button>
      <div class="rh-room">
        <div class="rh-title-row">
          <span class="rh-code">{{ together.code }}</span>
          <span class="rh-name">{{ together.roomName || '一起听' }}</span>
          <span v-if="together.isOwner" class="rh-owner">房主</span>
          <span v-if="together.settings.persistent" class="rh-owner persist">常驻</span>
        </div>
        <div class="rh-sub">
          <span class="rh-dot" :class="{ reconnecting: together.connection === 'reconnecting' }"></span>
          <span v-if="together.connection === 'reconnecting'" class="rh-reconnecting">重连中…</span>
          <span class="rh-avatars">
            <span
              v-for="m in together.members.filter((x) => x.online).slice(0, 4)"
              :key="m.guestId"
              class="rh-avatar"
            >{{ (m.name || '客').slice(0, 1) }}</span>
          </span>
          <span class="rh-count">{{ together.onlineCount }} 人在线</span>
        </div>
      </div>
    </div>
    <div class="rh-actions">
      <button
        v-if="together.settings.announcement"
        class="rh-btn"
        @click="announceDismissed = !announceDismissed"
      >公告</button>
      <button class="rh-btn accent" @click="openSearch">+ 点歌</button>
      <button class="rh-btn" @click="copyShare">分享</button>
      <button class="rh-btn" @click="openPanel('members')">成员</button>
      <button class="rh-btn" @click="together.setPureMode(!together.pureMode)">
        {{ together.pureMode ? '退出纯净' : '纯净' }}
      </button>
      <button class="rh-btn danger" @click="leave">离开</button>
    </div>
  </header>

  <div
    v-if="together.settings.announcement && !announceDismissed"
    class="rh-announce"
  >
    <span class="rh-announce-tag">公告</span>
    <span class="rh-announce-text">{{ together.settings.announcement }}</span>
    <button class="rh-announce-x" @click="announceDismissed = true">×</button>
  </div>

  <div v-if="together.pendingRequest && together.isOwner" class="rh-approve">
    <span>
      {{ together.pendingRequest.name }} 申请{{ together.pendingRequest.kind === 'skip' ? '切歌' : '调整进度' }}
    </span>
    <button class="rh-approve-yes" @click="together.resolveRequest(true)">批准</button>
    <button @click="together.resolveRequest(false)">拒绝</button>
  </div>
  <div v-else-if="together.myPendingRequest" class="rh-approve waiting">
    <span>已发送申请，等待房主批准…</span>
  </div>

  <div class="room-toasts">
    <p v-for="t in together.toasts" :key="t.id" class="room-toast">{{ t.text }}</p>
  </div>
</template>

<style scoped>
.room-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  max-width: 1680px;
  width: 100%;
  margin: 0 auto;
  padding: 12px 16px 4px;
  box-sizing: border-box;
}
.rh-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.rh-brand {
  font-family: 'LXGW WenKai TC', serif;
  font-size: 19px;
  color: #eceae5;
  white-space: nowrap;
}
.rh-cover {
  width: 56px;
  height: 56px;
  flex: none;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: #18181d;
  padding: 0;
  cursor: pointer;
}
.rh-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.rh-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: #a1a1aa;
  font-size: 20px;
}
.rh-room {
  min-width: 0;
}
.rh-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.rh-code {
  font-family: ui-monospace, Menlo, monospace;
  font-size: 15px;
  font-weight: 700;
  color: #ff5a52;
  letter-spacing: 0.08em;
}
.rh-name {
  font-size: 15px;
  font-weight: 600;
  color: #eceae5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rh-owner {
  flex: none;
  font-size: 10px;
  color: #e8c476;
  border: 1px solid rgba(232, 196, 118, 0.5);
  border-radius: 999px;
  padding: 1px 7px;
}
.rh-owner.persist {
  color: #9ad1ff;
  border-color: rgba(154, 209, 255, 0.45);
}
.rh-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}
.rh-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #3fb96b;
  flex: none;
}
.rh-dot.reconnecting {
  background: #e8a33d;
  animation: rh-pulse 1.1s ease-in-out infinite;
}
@keyframes rh-pulse {
  50% { opacity: 0.35; }
}
.rh-reconnecting {
  font-size: 12px;
  color: #e8a33d;
}
.rh-avatars {
  display: inline-flex;
}
.rh-avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #2b2b33;
  border: 1.5px solid #09090b;
  color: #eceae5;
  font-size: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-left: -5px;
}
.rh-avatar:first-child {
  margin-left: 0;
}
.rh-count {
  font-size: 12px;
  color: #a1a1aa;
}
.rh-actions {
  display: flex;
  gap: 8px;
  flex: none;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.rh-btn {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: rgba(236, 234, 229, 0.85);
  border-radius: 999px;
  padding: 6px 13px;
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
}
.rh-btn:hover {
  background: rgba(255, 255, 255, 0.12);
}
.rh-btn.accent {
  background: #e5484d;
  border-color: #e5484d;
  color: #fff;
}
.rh-btn.danger {
  color: #ff9d94;
}
.rh-announce {
  max-width: 1680px;
  margin: 6px auto 0;
  width: calc(100% - 32px);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 9px;
  background: rgba(232, 196, 118, 0.09);
  border: 1px solid rgba(232, 196, 118, 0.25);
  border-radius: 10px;
  padding: 7px 12px;
  font-size: 12.5px;
  color: #e8dfc8;
}
.rh-announce-tag {
  flex: none;
  font-size: 10.5px;
  color: #e8c476;
  border: 1px solid rgba(232, 196, 118, 0.5);
  border-radius: 999px;
  padding: 0 7px;
}
.rh-announce-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rh-announce-x {
  background: none;
  border: none;
  color: #a1a1aa;
  font-size: 15px;
  cursor: pointer;
}
.rh-approve {
  position: fixed;
  top: 86px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 1250;
  display: flex;
  align-items: center;
  gap: 10px;
  background: rgba(24, 24, 29, 0.95);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 999px;
  padding: 8px 14px;
  font-size: 13px;
  color: #eceae5;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  white-space: nowrap;
}
.rh-approve button {
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: #eceae5;
  border-radius: 999px;
  padding: 4px 12px;
  font-size: 12.5px;
  cursor: pointer;
}
.rh-approve .rh-approve-yes {
  background: #e5484d;
  border-color: #e5484d;
  color: #fff;
}
.rh-approve.waiting {
  color: #a1a1aa;
}
.room-toasts {
  position: fixed;
  bottom: 96px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 1250;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  pointer-events: none;
  width: max-content;
  max-width: calc(100vw - 32px);
}
.room-toast {
  margin: 0;
  background: rgba(24, 24, 29, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.13);
  color: #eceae5;
  font-size: 13px;
  border-radius: 999px;
  padding: 8px 16px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.4);
  animation: room-toast-in 0.25s ease;
}
@keyframes room-toast-in {
  from { opacity: 0; transform: translateY(6px); }
}
@media (max-width: 767px) {
  .room-header {
    padding: 10px 12px 2px;
    flex-wrap: wrap;
  }
  .rh-brand {
    display: none;
  }
  .rh-cover {
    width: 44px;
    height: 44px;
  }
  .rh-btn {
    padding: 5px 10px;
    font-size: 12px;
  }
}
</style>

<script setup lang="ts">
// Listen Together — the always-visible room layer at App level:
// a slim status bar under the title (room code, owner badge, member
// avatars, online count), the owner's approval pill for member
// control requests, and the transient feedback capsules borrowed
// from openmusic ("X 点了《歌》" floats by instead of opening chat).
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useTogetherStore } from '../store/togetherStore'

const together = useTogetherStore()
const router = useRouter()

const visibleMembers = computed(() => together.members.slice(0, 4))
const extraMembers = computed(() => Math.max(0, together.members.length - visibleMembers.value.length))

async function copyLink(): Promise<void> {
  const url = together.shareUrl()
  try {
    await navigator.clipboard.writeText(url)
    together.toast('邀请链接已复制')
  } catch {
    together.toast(url)
  }
}

function openPanel(): void {
  together.panelOpen = !together.panelOpen
  if (together.panelOpen && !window.location.pathname.startsWith('/album') && window.location.pathname !== '/playing' && !window.location.pathname.startsWith('/together/')) {
    void router.push('/playing')
  }
}
</script>

<template>
  <div v-if="together.active" class="together-layer">
    <button v-if="together.pureMode" class="pure-exit" @click="together.setPureMode(false)">
      退出纯净
    </button>
    <div v-if="!together.pureMode" class="room-bar" :class="{ 'panel-open': together.panelOpen }">
      <span class="room-dot" :class="{ reconnecting: together.connection === 'reconnecting' }" />
      <span class="room-code">{{ together.code }}</span>
      <span class="room-name">{{ together.roomName }}</span>
      <span v-if="together.isOwner" class="owner-badge">房主</span>
      <span class="room-avatars">
        <span
          v-for="m in visibleMembers"
          :key="m.guestId"
          class="room-avatar"
          :class="{ offline: !m.online }"
          :title="m.name"
        >{{ (m.name || '客').slice(0, 1) }}</span>
        <span v-if="extraMembers" class="room-avatar more">+{{ extraMembers }}</span>
      </span>
      <span class="room-count">{{ together.connection === 'reconnecting' ? '重连中…' : `${together.onlineCount} 人在线` }}</span>
      <button class="bar-btn" @click="together.setPureMode(true)">纯净</button>
      <button class="bar-btn copy-link" @click="copyLink">复制链接</button>
      <button class="bar-btn" @click="openPanel">{{ together.panelOpen ? '收起' : '房间' }}</button>
      <button class="bar-btn danger" @click="together.leaveRoom()">离开</button>
    </div>

    <div v-if="!together.pureMode && together.pendingRequest && together.isOwner" class="approve-pill">
      <span>{{ together.pendingRequest.name }} 申请{{ together.pendingRequest.kind === 'skip' ? '切歌' : '跳进度' }}</span>
      <button class="approve-yes" @click="together.resolveRequest(true)">批准</button>
      <button class="approve-no" @click="together.resolveRequest(false)">拒绝</button>
    </div>
    <div v-else-if="!together.pureMode && together.myPendingRequest" class="approve-pill waiting">
      <span>已申请{{ together.pendingRequest?.kind === 'skip' ? '切歌' : '跳进度' }}，等待房主批准…</span>
    </div>

    <div v-if="!together.pureMode" class="together-toasts">
      <p v-for="t in together.toasts" :key="t.id" class="together-toast">{{ t.text }}</p>
    </div>
  </div>
</template>

<style scoped>
.together-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 1200;
}
.room-bar {
  pointer-events: auto;
  position: absolute;
  top: 122px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 9px;
  max-width: calc(100vw - 24px);
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(12, 12, 15, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.1);
  backdrop-filter: blur(12px);
  color: #e8e6e1;
  font-size: 12.5px;
  white-space: nowrap;
}
.room-dot.reconnecting {
  background: #f5a623;
  box-shadow: 0 0 8px rgba(245, 166, 35, 0.8);
  animation: room-dot-pulse 1.1s ease-in-out infinite;
}
@keyframes room-dot-pulse {
  50% { opacity: 0.35; }
}
.room-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #3ecf6e;
  box-shadow: 0 0 8px rgba(62, 207, 110, 0.8);
  flex: none;
}
.room-code {
  font-family: ui-monospace, monospace;
  color: #ff5a52;
  font-weight: 700;
  letter-spacing: 0.08em;
}
.room-name {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.owner-badge {
  flex: none;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid rgba(240, 200, 90, 0.65);
  color: #f0c85a;
  font-size: 11px;
}
.room-avatars {
  display: inline-flex;
  align-items: center;
}
.room-avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #3a3f4a;
  border: 1.5px solid rgba(12, 12, 15, 0.9);
  color: #fff;
  font-size: 10.5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-left: -5px;
}
.room-avatar:first-child { margin-left: 0; }
.room-avatar.offline { opacity: 0.45; }
.room-avatar.more { background: #26262c; font-size: 9.5px; }
.room-count { color: rgba(232, 230, 225, 0.65); }
.bar-btn {
  flex: none;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: #e8e6e1;
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 12px;
  cursor: pointer;
}
.bar-btn:hover { background: rgba(255, 255, 255, 0.14); }
.bar-btn.danger { color: #ff8a84; }
.approve-pill {
  pointer-events: auto;
  position: absolute;
  top: 162px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(24, 20, 12, 0.88);
  border: 1px solid rgba(240, 200, 90, 0.4);
  color: #f3e9c8;
  font-size: 12.5px;
  white-space: nowrap;
}
.approve-pill button {
  border-radius: 999px;
  padding: 3px 11px;
  font-size: 12px;
  cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.16);
}
.approve-yes { background: #c8372d; color: #fff; border-color: transparent; }
.approve-no { background: transparent; color: #f3e9c8; }
.approve-pill.waiting {
  background: rgba(12, 12, 15, 0.8);
  border-color: rgba(255, 255, 255, 0.12);
  color: rgba(232, 230, 225, 0.8);
}
.together-toasts {
  position: absolute;
  bottom: 92px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
.together-toast {
  margin: 0;
  padding: 6px 16px;
  border-radius: 999px;
  background: rgba(10, 10, 12, 0.82);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: #f0eee9;
  font-size: 13px;
  animation: toast-in 0.25s ease;
  white-space: nowrap;
  max-width: calc(100vw - 32px);
  overflow: hidden;
  text-overflow: ellipsis;
}
@keyframes toast-in {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: none; }
}
/* Short desktop windows: the stage is vertically centred, so at
   ~640px tall it rises into the bar's 122px slot and the bar lands
   across the record. Lift the bar (and the pill under it) into the
   title band, which is empty in the middle. */
@media (min-width: 768px) and (max-height: 760px) {
  .room-bar { top: 70px; }
  .approve-pill { top: 114px; }
}
@media (max-width: 767px) {
  /* On phones the player is the iPod shell, centred and nearly
     full-width: a top bar inevitably lands across its screen and
     covers the cover/title. The bar docks at the bottom instead —
     below the shell, above the footer capsule — capped to the
     shell's width, with the avatar stack folded away so every
     control fits without spilling past the shell's edges. */
  .room-bar {
    top: auto;
    bottom: 54px;
    gap: 6px;
    padding: 5px 9px;
    font-size: 12px;
    max-width: min(366px, calc(100vw - 20px));
    box-sizing: border-box;
    overflow: hidden;
  }
  .room-bar.panel-open { display: none; }
  .room-name { display: none; }
  .room-avatars { display: none; }
  /* Sharing folds away on phones (the code itself is on the bar);
     what remains — pure mode, panel, leave — fits the shell. */
  .bar-btn.copy-link { display: none; }
  .bar-btn { padding: 4px 7px; }
  .approve-pill { top: auto; bottom: 98px; max-width: calc(100vw - 20px); }
  .together-toasts { bottom: 142px; }
}
.pure-exit {
  position: fixed;
  right: 14px;
  bottom: 14px;
  pointer-events: auto;
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(10, 10, 12, 0.55);
  backdrop-filter: blur(10px);
  color: rgba(236, 234, 229, 0.85);
  font-size: 12.5px;
  cursor: pointer;
  opacity: 0.55;
}
.pure-exit:hover { opacity: 1; }
</style>

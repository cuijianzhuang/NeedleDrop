<script setup lang="ts">
// Room modals (OPENMUSIC-REPLICA §3.6 + batch 3): members, settings
// and share move out of the retired floating panel into proper
// modals — centred cards on desktop, bottom sheets on mobile.
import { ref, watch } from 'vue'
import { useTogetherStore } from '../store/togetherStore'

const together = useTogetherStore()
const announcementDraft = ref('')
const passwordDraft = ref('')
const qrDataUrl = ref('')

watch(
  () => together.roomModal,
  (modal) => {
    if (modal === 'settings') {
      announcementDraft.value = together.settings.announcement ?? ''
      passwordDraft.value = ''
    }
    if (modal === 'share' && !qrDataUrl.value) {
      void import('qrcode').then(async (QRCode) => {
        qrDataUrl.value = await QRCode.toDataURL(together.shareUrl(), {
          width: 176,
          margin: 1,
        })
      }).catch(() => {})
    }
  },
)

function close(): void {
  together.roomModal = null
}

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

function onDissolve(): void {
  if (window.confirm('解散房间？所有成员都会被移出，房间立即关闭。')) {
    together.dissolveRoom()
    close()
  }
}

async function copyShareLink(): Promise<void> {
  try {
    await navigator.clipboard.writeText(together.shareUrl())
    together.toast('邀请链接已复制')
  } catch {
    together.toast('复制失败，长按链接手动复制')
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="together.roomModal" class="rm-backdrop" @click.self="close">
      <section class="rm-card" :class="{ narrow: together.roomModal === 'share' }">
        <header class="rm-head">
          <span class="rm-title">
            {{ together.roomModal === 'members' ? '房间成员' : together.roomModal === 'settings' ? '房间设置' : '邀请朋友' }}
          </span>
          <button class="rm-close" @click="close">✕</button>
        </header>

        <!-- members -->
        <div v-if="together.roomModal === 'members'" class="rm-body">
          <ul class="rm-members">
            <li v-for="m in together.members" :key="m.guestId" class="rm-member">
              <span class="rm-avatar" :class="{ offline: !m.online }">{{ (m.name || '客').slice(0, 1) }}</span>
              <span class="rm-member-name">
                {{ m.name }}
                <span v-if="m.guestId === together.selfId" class="rm-self">（我）</span>
              </span>
              <span v-if="m.role === 'owner'" class="rm-owner-badge">房主</span>
              <span class="rm-online" :class="{ on: m.online }">{{ m.online ? '在线' : '离线' }}</span>
              <span v-if="together.isOwner && m.guestId !== together.selfId" class="rm-actions">
                <button @click="onTransfer(m)">转让</button>
                <button class="danger" @click="onKick(m)">请出</button>
              </span>
            </li>
          </ul>
          <p class="rm-hint">{{ together.onlineCount }} 人在线 · 共 {{ together.members.length }} 位成员</p>
        </div>

        <!-- settings (owner only entry) -->
        <div v-else-if="together.roomModal === 'settings'" class="rm-body">
          <label class="rm-switch">
            <span>成员可直接控制播放</span>
            <input
              type="checkbox"
              :checked="together.settings.allowGuestControl"
              @change="together.updateSettings({ allowGuestControl: ($event.target as HTMLInputElement).checked })"
            />
          </label>
          <label class="rm-switch">
            <span>仅房主点歌</span>
            <input
              type="checkbox"
              :checked="together.settings.ownerOnlyRequest"
              @change="together.updateSettings({ ownerOnlyRequest: ($event.target as HTMLInputElement).checked })"
            />
          </label>
          <label class="rm-switch">
            <span>常驻房间（不自动散场）</span>
            <input
              type="checkbox"
              :checked="together.settings.persistent"
              @change="together.updateSettings({ persistent: ($event.target as HTMLInputElement).checked })"
            />
          </label>
          <div class="rm-field">
            <span>播放模式</span>
            <div class="rm-seg">
              <button :class="{ on: together.playback?.mode === 'loop' }" @click="together.updateSettings({ mode: 'loop' })">队列循环</button>
              <button :class="{ on: together.playback?.mode === 'stop' }" @click="together.updateSettings({ mode: 'stop' })">播完停</button>
              <button :class="{ on: together.playback?.mode === 'single' }" @click="together.updateSettings({ mode: 'single' })">单曲循环</button>
            </div>
          </div>
          <div class="rm-field">
            <span>房间公告</span>
            <div class="rm-field-row">
              <input v-model="announcementDraft" maxlength="120" placeholder="写一句公告，显示在顶栏下方" />
              <button @click="saveAnnouncement">保存</button>
            </div>
          </div>
          <div class="rm-field">
            <span>房间密码</span>
            <div class="rm-field-row">
              <input
                v-model="passwordDraft"
                maxlength="32"
                :placeholder="together.hasPassword ? '已设密码：输入新密码覆盖，留空并保存则清除' : '未设密码：输入后保存即可设置'"
              />
              <button @click="savePassword">保存</button>
            </div>
          </div>
          <button class="rm-dissolve" @click="onDissolve">解散房间</button>
        </div>

        <!-- share -->
        <div v-else class="rm-body rm-share">
          <img v-if="qrDataUrl" :src="qrDataUrl" alt="进房二维码" class="rm-qr" />
          <p class="rm-share-url">{{ together.shareUrl() }}</p>
          <button class="rm-copy" @click="copyShareLink">复制邀请链接</button>
          <p class="rm-hint">扫码或点链接进房{{ together.hasPassword ? '（链接已带密码，免输入）' : '' }}</p>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.rm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1500;
  background: rgba(5, 5, 8, 0.6);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  box-sizing: border-box;
}
.rm-card {
  width: 100%;
  max-width: 560px;
  max-height: min(72vh, 680px);
  overflow-y: auto;
  background: #18181d;
  border: 1px solid #2b2b33;
  border-radius: 22px;
  padding: 18px 20px calc(18px + env(safe-area-inset-bottom, 0px));
  box-sizing: border-box;
  color: #eceae5;
  text-align: left;
  animation: rm-in 0.35s cubic-bezier(0.2, 0, 0, 1);
}
.rm-card.narrow {
  max-width: 400px;
}
@keyframes rm-in {
  from { opacity: 0; transform: translateY(14px) scale(0.98); }
}
.rm-head {
  display: flex;
  align-items: center;
  margin-bottom: 12px;
}
.rm-title {
  flex: 1;
  font-size: 15px;
  font-weight: 700;
}
.rm-close {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: #eceae5;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  padding: 0;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  cursor: pointer;
  font-size: 12px;
}
.rm-body {
  display: flex;
  flex-direction: column;
  gap: 13px;
}
.rm-hint {
  margin: 0;
  font-size: 11.5px;
  color: #a1a1aa;
  text-align: center;
}
.rm-members {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.rm-member {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 2px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.05);
}
.rm-member:last-child {
  border-bottom: none;
}
.rm-avatar {
  width: 32px;
  height: 32px;
  flex: none;
  border-radius: 50%;
  background: rgba(229, 72, 77, 0.2);
  color: #ff8a80;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 600;
}
.rm-avatar.offline {
  opacity: 0.4;
}
.rm-member-name {
  flex: 1;
  min-width: 0;
  font-size: 13.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rm-self {
  color: #a1a1aa;
  font-size: 11.5px;
}
.rm-owner-badge {
  flex: none;
  font-size: 10.5px;
  color: #1a1405;
  background: linear-gradient(135deg, #ffd76a, #e8a93c);
  border-radius: 999px;
  padding: 2px 8px;
  font-weight: 700;
}
.rm-online {
  flex: none;
  font-size: 11px;
  color: #a1a1aa;
}
.rm-online.on {
  color: #7dd87d;
}
.rm-actions {
  flex: none;
  display: inline-flex;
  gap: 6px;
}
.rm-actions button {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #ddd9d2;
  border-radius: 999px;
  padding: 3px 11px;
  font-size: 12px;
  cursor: pointer;
}
.rm-actions button.danger {
  color: #ff9d94;
}
.rm-switch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  cursor: pointer;
}
.rm-switch input[type='checkbox'] {
  width: 17px;
  height: 17px;
  accent-color: #e5484d;
  flex: none;
}
.rm-field {
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 12.5px;
  color: #cfccc5;
}
.rm-field-row {
  display: flex;
  gap: 8px;
}
.rm-field-row input {
  flex: 1;
  min-width: 0;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  padding: 8px 12px;
  font-size: 13px;
  color: #eceae5;
  outline: none;
}
.rm-field-row button,
.rm-copy {
  flex: none;
  background: rgba(229, 72, 77, 0.16);
  border: 1px solid rgba(229, 72, 77, 0.5);
  color: #ff8a80;
  border-radius: 10px;
  padding: 8px 15px;
  font-size: 12.5px;
  cursor: pointer;
}
.rm-seg {
  display: flex;
  gap: 2px;
  background: rgba(255, 255, 255, 0.04);
  border-radius: 999px;
  padding: 2px;
  align-self: flex-start;
}
.rm-seg button {
  background: none;
  border: none;
  color: #a1a1aa;
  font-size: 12px;
  padding: 5px 13px;
  border-radius: 999px;
  cursor: pointer;
}
.rm-seg button.on {
  background: rgba(255, 255, 255, 0.13);
  color: #fff;
}
.rm-dissolve {
  align-self: flex-start;
  background: none;
  border: 1px solid rgba(229, 72, 77, 0.55);
  color: #ff6b62;
  border-radius: 10px;
  padding: 8px 16px;
  font-size: 12.5px;
  cursor: pointer;
  margin-top: 4px;
}
.rm-share {
  align-items: center;
  text-align: center;
}
.rm-qr {
  width: 176px;
  height: 176px;
  border-radius: 12px;
  background: #fff;
}
.rm-share-url {
  margin: 0;
  font-size: 12px;
  color: #cfccc5;
  overflow-wrap: anywhere;
}
.rm-copy {
  border-radius: 999px;
}
@media (max-width: 767px) {
  .rm-backdrop {
    align-items: flex-end;
    padding: 0;
  }
  .rm-card {
    max-width: none;
    max-height: 78vh;
    border-radius: 22px 22px 0 0;
    border-bottom: none;
    animation: rm-up 0.4s cubic-bezier(0.2, 0, 0, 1);
  }
  @keyframes rm-up {
    from { transform: translateY(40px); opacity: 0.4; }
  }
}
</style>

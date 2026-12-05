<script setup lang="ts">
// Listen Together — the landing page: one capsule bar does
// everything (nickname + create + join-by-code), borrowed from
// openmusic's home. Below it, "recently visited" room cards with
// live status instead of a public lobby (rooms here spread by
// link, not by directory).
import { onActivated, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useTogetherStore } from '../store/togetherStore'
import { useUserStore } from '../store/userStore'
import {
  fetchRoomInfo,
  forgetRoom,
  listRecentRooms,
  type RecentRoom,
  type RoomInfo,
} from '../services/togetherService'

const together = useTogetherStore()
const userStore = useUserStore()
const router = useRouter()
const route = useRoute()

const nickname = ref(together.identity.name)
const roomName = ref('')
const createPassword = ref('')
const createPersistent = ref(false)
const joinCode = ref(typeof route.query.code === 'string' ? route.query.code.toUpperCase() : '')
const joinPassword = ref('')
const busy = ref(false)
const errorText = ref(
  route.query.error === 'bad_password'
    ? '房间密码不正确，重新输入试试'
    : route.query.error === 'name_taken'
      ? '该用户名已绑定房间里的成员（身份按用户名认），换个用户名试试'
      : route.query.error === 'room_full'
        ? '房间满员了'
        : route.query.error === 'dissolved'
          ? '房间已解散'
          : route.query.error === 'room_gone'
            ? '没有这个房间，可能已散场或房码不对'
            : '',
)

interface RecentCard extends RecentRoom {
  info: RoomInfo | null
}
const recents = ref<RecentCard[]>([])

async function loadRecents(): Promise<void> {
  const rooms = listRecentRooms()
  recents.value = await Promise.all(
    rooms.map(async (r) => ({ ...r, info: await fetchRoomInfo(r.code) })),
  )
}

onActivated(() => {
  loadRecents()
})

onMounted(() => {
  void loadRecents()
})

function ensureName(): boolean {
  const name = nickname.value.trim()
  if (!name) {
    errorText.value = '先给自己起个昵称'
    return false
  }
  if (name !== together.identity.name) together.setName(name)
  return true
}

async function onCreate(): Promise<void> {
  if (!ensureName() || busy.value) return
  busy.value = true
  errorText.value = ''
  try {
    const code = await together.createAndJoin(
      roomName.value.trim() || undefined,
      createPassword.value || undefined,
      createPersistent.value || undefined,
    )
    if (createPassword.value) {
      sessionStorage.setItem(`needledrop:pw:${code}`, createPassword.value)
    }
    void router.push(`/together/${code}`)
  } catch {
    errorText.value = '开房失败，稍后再试'
  } finally {
    busy.value = false
  }
}

async function join(code: string, password?: string): Promise<void> {
  if (!ensureName() || busy.value) return
  const target = code.trim().toUpperCase()
  if (!/^[A-Z0-9]{6}$/.test(target)) {
    errorText.value = '房码是 6 位字母数字'
    return
  }
  busy.value = true
  errorText.value = ''
  const info = await fetchRoomInfo(target)
  if (!info) {
    errorText.value = '没有这个房间（可能已散场）'
    busy.value = false
    return
  }
  if (password) sessionStorage.setItem(`needledrop:pw:${target}`, password)
  // Rejoining from a recent-room card passes no password — fall back
  // to the one stored when the room was created / joined / shared,
  // or password rooms bounce with bad_password even though this
  // browser knows the password perfectly well.
  const stored = sessionStorage.getItem(`needledrop:pw:${target}`) ?? undefined
  await together.joinRoom(target, password ?? (stored || undefined))
  busy.value = false
  void router.push(`/together/${target}`)
}

function onJoin(): void {
  void join(joinCode.value, joinPassword.value || undefined)
}

function enterCurrent(): void {
  if (together.code) void router.push(`/together/${together.code}`)
}
</script>

<template>
  <main class="tg-home">
    <button class="tg-account" @click="userStore.openLogin()">
      <template v-if="userStore.user">
        <span class="tg-account-avatar">{{ userStore.user.displayName.slice(0, 1) }}</span>{{ userStore.user.displayName }}
      </template>
      <template v-else>登录</template>
    </button>
    <p class="tg-kicker"><span class="tg-live-dot" />多人实时同步 · 边听边聊</p>
    <h1 class="tg-title">和朋友一起听</h1>
    <p class="tg-sub">开个房间，把链接发给朋友——同一首歌，同一个进度。</p>

    <section v-if="together.active" class="tg-current">
      <div>
        <strong>{{ together.roomName }}</strong>
        <span class="tg-current-meta">{{ together.code }} · {{ together.onlineCount }} 人在线</span>
      </div>
      <div class="tg-current-actions">
        <button class="tg-primary" @click="enterCurrent">回到房间</button>
        <button class="tg-ghost" @click="together.leaveRoom()">离开</button>
      </div>
    </section>

    <section class="tg-capsule">
      <label class="tg-field tg-nick">
        <span>昵称</span>
        <input v-model="nickname" maxlength="24" placeholder="你的昵称" @keyup.enter="onCreate" />
      </label>
      <label class="tg-field">
        <span>房名（可选）</span>
        <input v-model="roomName" maxlength="40" placeholder="周五夜晚电台" @keyup.enter="onCreate" />
      </label>
      <label class="tg-field">
        <span>密码（可选）</span>
        <input v-model="createPassword" type="password" maxlength="64" placeholder="不设则凭链接进" @keyup.enter="onCreate" />
      </label>
      <label class="tg-check">
        <input v-model="createPersistent" type="checkbox" />
        <span>常驻房间（不自动散场，房码长期有效）</span>
      </label>
      <button class="tg-primary tg-create" :disabled="busy" @click="onCreate">+ 创建房间</button>
    </section>

    <section class="tg-capsule tg-join">
      <label class="tg-field tg-code-field">
        <span>房码</span>
        <input
          v-model="joinCode"
          maxlength="6"
          placeholder="K7QX3M"
          class="tg-code-input"
          @keyup.enter="onJoin"
        />
      </label>
      <label class="tg-field">
        <span>密码（有则填）</span>
        <input v-model="joinPassword" type="password" maxlength="64" placeholder="无密码留空" @keyup.enter="onJoin" />
      </label>
      <button class="tg-ghost tg-join-btn" :disabled="busy" @click="onJoin">加入</button>
    </section>

    <p v-if="errorText" class="tg-error">{{ errorText }}</p>

    <section v-if="recents.length" class="tg-recents">
      <h2>最近去过</h2>
      <div class="tg-cards">
        <article
          v-for="r in recents"
          :key="r.code"
          class="tg-card"
          :class="{ dead: !r.info, live: !!r.info }"
          @click="r.info && join(r.code)"
        >
          <div class="tg-card-cover">
            <span class="tg-card-watermark">{{ r.code }}</span>
            <span v-if="r.info?.isPlaying" class="tg-card-eq"><span class="tg-eq"><i /><i /><i /></span>正在播放</span>
            <span v-if="r.info?.hasPassword" class="tg-card-lock">🔒 密码房</span>
            <button class="tg-forget" title="从最近列表移除" @click.stop="forgetRoom(r.code); loadRecents()">×</button>
          </div>
          <div class="tg-card-main">
            <strong>{{ r.info?.name || r.name || r.code }}</strong>
            <span v-if="r.info" class="tg-card-track">
              {{ r.info.currentTitle || '等待点歌…' }}
            </span>
            <span v-else class="tg-card-track">房间已散场</span>
            <span class="tg-card-meta">
              <span class="tg-card-code">{{ r.code }}</span>
              <template v-if="r.info"> · {{ r.info.memberCount }} 人在线</template>
            </span>
          </div>
        </article>
      </div>
    </section>
  </main>
</template>

<style scoped>
.tg-home::before {
  /* The landing gets the same dark canvas as the room page; without
     it the site-wide light texture shows through behind the dark
     capsules and washes the page out. */
  content: '';
  position: fixed;
  inset: 0;
  z-index: -1;
  background:
    radial-gradient(90% 55% at 50% 0%, rgba(229, 72, 77, 0.13), transparent 60%),
    #0a0a0c;
}
.tg-home {
  position: relative;
  z-index: 1;
  max-width: 760px;
  margin: 0 auto;
  padding: 150px 20px 90px;
  color: #f0eee9;
  text-align: center;
}
.tg-account {
  position: fixed;
  top: 14px;
  right: 16px;
  z-index: 900;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  background: rgba(12, 12, 15, 0.6);
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: #eceae5;
  border-radius: 999px;
  padding: 6px 13px;
  font-size: 13px;
  cursor: pointer;
  backdrop-filter: blur(8px);
}
.tg-account-avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #e5484d;
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11.5px;
}
.tg-kicker {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin: 0;
  padding: 5px 14px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  font-size: 12.5px;
  color: rgba(240, 238, 233, 0.75);
}
.tg-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #3ecf6e;
  box-shadow: 0 0 8px rgba(62, 207, 110, 0.9);
}
.tg-title {
  margin: 22px 0 10px;
  font-size: 44px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.tg-sub {
  margin: 0 0 34px;
  color: rgba(240, 238, 233, 0.6);
  font-size: 15px;
}
.tg-capsule {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  padding: 14px;
  border-radius: 18px;
  background: rgba(16, 15, 18, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.09);
  backdrop-filter: blur(14px);
  text-align: left;
  flex-wrap: wrap;
}
.tg-join { margin-top: 12px; }
.tg-field {
  flex: 1;
  min-width: 130px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  color: rgba(240, 238, 233, 0.55);
}
.tg-field input {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  padding: 9px 12px;
  color: #fff;
  font-size: 14px;
  outline: none;
}
.tg-field input:focus { border-color: rgba(229, 72, 77, 0.6); }
.tg-nick { flex: 0.8; }
.tg-code-input {
  font-family: ui-monospace, monospace;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}
.tg-primary {
  background: #c8372d;
  color: #fff;
  border: none;
  border-radius: 999px;
  padding: 10px 22px;
  font-size: 14px;
  cursor: pointer;
  white-space: nowrap;
}
.tg-primary:hover { background: #d94337; }
.tg-primary:disabled { opacity: 0.55; cursor: wait; }
.tg-ghost {
  background: rgba(255, 255, 255, 0.07);
  color: #f0eee9;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 999px;
  padding: 10px 20px;
  font-size: 14px;
  cursor: pointer;
  white-space: nowrap;
}
.tg-check {
  flex-basis: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: rgba(236, 234, 229, 0.75);
  cursor: pointer;
}
.tg-check input { accent-color: #e5484d; width: 16px; height: 16px; flex: none; margin: 0; }
.tg-error {
  margin: 14px 0 0;
  color: #ff8a84;
  font-size: 13.5px;
}
.tg-current {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 14px;
  padding: 14px 18px;
  border-radius: 16px;
  background: rgba(200, 55, 45, 0.14);
  border: 1px solid rgba(229, 72, 77, 0.4);
  text-align: left;
}
.tg-current strong { display: block; font-size: 15.5px; }
.tg-current-meta { font-size: 12.5px; color: rgba(240, 238, 233, 0.65); }
.tg-current-actions { display: flex; gap: 8px; flex: none; }
.tg-recents {
  margin-top: 48px;
  text-align: left;
  width: min(1120px, calc(100vw - 40px));
  margin-left: 50%;
  transform: translateX(-50%);
}
.tg-recents h2 { font-size: 17px; margin: 0 0 16px; }
.tg-cards {
  display: grid;
  grid-template-columns: 1fr;
  gap: 20px;
}
@media (min-width: 768px) {
  .tg-cards { grid-template-columns: repeat(2, 1fr); }
}
@media (min-width: 1200px) {
  .tg-cards { grid-template-columns: repeat(3, 1fr); gap: 24px; }
}
.tg-card {
  border-radius: 16px;
  background: #18181d;
  border: 1px solid #2b2b33;
  overflow: hidden;
  transition: transform 0.25s ease, border-color 0.25s ease;
}
.tg-card.live { cursor: pointer; }
.tg-card.live:hover {
  transform: translateY(-3px);
  border-color: rgba(229, 72, 77, 0.45);
}
.tg-card.dead { opacity: 0.55; }
.tg-card-cover {
  position: relative;
  height: 104px;
  background:
    radial-gradient(120% 160% at 12% 0%, rgba(229, 72, 77, 0.28), transparent 55%),
    radial-gradient(120% 160% at 95% 110%, rgba(64, 64, 84, 0.5), transparent 60%),
    #101014;
  overflow: hidden;
}
.tg-card-watermark {
  position: absolute;
  right: 10px;
  bottom: -7px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 44px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: rgba(255, 255, 255, 0.07);
  user-select: none;
}
.tg-card-eq {
  position: absolute;
  left: 12px;
  bottom: 10px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 11px;
  color: #ff8a80;
  background: rgba(10, 10, 12, 0.55);
  border-radius: 999px;
  padding: 4px 10px;
}
.tg-card-lock {
  position: absolute;
  left: 12px;
  top: 10px;
  font-size: 11px;
  color: rgba(240, 238, 233, 0.75);
  background: rgba(10, 10, 12, 0.5);
  border-radius: 999px;
  padding: 3px 9px;
}
.tg-card-main { padding: 13px 15px 15px; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.tg-card-main strong {
  font-size: 15px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tg-card-track {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: rgba(240, 238, 233, 0.65);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tg-eq { display: inline-flex; align-items: flex-end; gap: 1.5px; height: 11px; flex: none; }
.tg-eq i { width: 3px; background: #e5484d; animation: tg-eq-bounce 0.9s ease-in-out infinite; }
.tg-eq i:nth-child(1) { height: 60%; }
.tg-eq i:nth-child(2) { height: 100%; animation-delay: 0.25s; }
.tg-eq i:nth-child(3) { height: 45%; animation-delay: 0.5s; }
@keyframes tg-eq-bounce {
  0%, 100% { transform: scaleY(0.5); }
  50% { transform: scaleY(1.15); }
}
.tg-card-meta { font-size: 12px; color: rgba(240, 238, 233, 0.45); }
.tg-card-code { font-family: ui-monospace, monospace; letter-spacing: 0.08em; color: #ff5a52; }
.tg-forget {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  padding: 0;
  position: absolute;
  right: 8px;
  top: 6px;
  background: rgba(10, 10, 12, 0.45);
  border: none;
  border-radius: 50%;
  width: 24px;
  height: 24px;
  color: rgba(240, 238, 233, 0.65);
  font-size: 15px;
  cursor: pointer;
  line-height: 1;
  z-index: 1;
}
@media (max-width: 640px) {
  .tg-home { padding-top: 118px; }
  .tg-title { font-size: 34px; }
  .tg-capsule { flex-direction: column; align-items: stretch; }
  .tg-create, .tg-join-btn { width: 100%; }
}
</style>

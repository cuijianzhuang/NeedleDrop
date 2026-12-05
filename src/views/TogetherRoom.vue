<script setup lang="ts">
// Listen Together — the room route (OPENMUSIC-REPLICA batch 1). The
// page is the three-column room (header / hot / queue / chat / player
// bar); the playback engine still lives in AlbumPlayer, mounted
// hidden — its audio wiring drives playerStore and the room engine
// syncs it, exactly as when the stage was visible. Joining, password
// fragments and the error/kick/dissolve redirects are unchanged.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AlbumPlayer from './AlbumPlayer.vue'
import RoomConnecting from '../components/RoomConnecting.vue'
import RoomHeader from '../components/RoomHeader.vue'
import RoomHotPanel from '../components/RoomHotPanel.vue'
import RoomQueueList from '../components/RoomQueueList.vue'
import RoomChatPanel from '../components/RoomChatPanel.vue'
import RoomPlayerBar from '../components/RoomPlayerBar.vue'
import RoomModals from '../components/RoomModals.vue'
import RoomImmersive from '../components/RoomImmersive.vue'
import { useTogetherStore } from '../store/togetherStore'
import { usePlayerStore } from '../store/playerStore'
import { computed } from 'vue'

const route = useRoute()
const router = useRouter()
const together = useTogetherStore()
const player = usePlayerStore()

// Ambient backdrop: the current cover, blurred past recognition —
// the room sits on the song's colours instead of flat black.
const ambientCover = computed(
  () => together.currentItem?.cover || player.currentCoverSrc || '',
)

// Pure mode hides the chat column; the dock brings it back as a
// right-side drawer (OPENMUSIC-REPLICA §3.8).
const chatDockOpen = ref(false)
onBeforeUnmount(() => {
  together.immersive = false
})
watch(
  () => together.pureMode,
  (pure) => {
    if (!pure) chatDockOpen.value = false
  },
)

onMounted(() => {
  const code = String(route.params.code ?? '').toUpperCase()
  if (!code) {
    void router.replace('/together')
    return
  }
  if (!together.identity.name) {
    void router.replace({ path: '/together', query: { code } })
    return
  }
  if (together.code === code && together.status !== 'idle') return
  // A shared link may carry the password in the fragment (#pw=…): it
  // never reaches any server; adopt it, then scrub it from the URL.
  const hashPw = /#pw=([^&]+)/.exec(window.location.hash)?.[1]
  if (hashPw) {
    sessionStorage.setItem(`needledrop:pw:${code}`, decodeURIComponent(hashPw))
    window.history.replaceState(null, '', window.location.pathname)
  }
  const password = sessionStorage.getItem(`needledrop:pw:${code}`) ?? undefined
  void together.joinRoom(code, password)
})

watch(
  () => together.roomGoneAt,
  (at) => {
    if (at) void router.replace({ path: '/together', query: { error: 'dissolved' } })
  },
)

watch(
  () => together.lastKickedAt,
  (at) => {
    if (at) void router.replace('/together')
  },
)

watch(
  () => together.joinError,
  (err) => {
    if (err === 'bad_password' || err === 'room_full' || err === 'name_taken' || err === 'room_gone') {
      const code = String(route.params.code ?? '').toUpperCase()
      // Discard the stored password only when the failed attempt
      // actually presented it — an attempt that sent no password (or
      // a different one) must not wipe a stored password that was
      // never tried.
      if (err === 'bad_password') {
        const key = `needledrop:pw:${code}`
        const storedPw = sessionStorage.getItem(key)
        if (storedPw && together.lastJoinPassword === storedPw) {
          sessionStorage.removeItem(key)
        }
      }
      void router.replace({ path: '/together', query: { code, error: err } })
    }
  },
)
</script>

<template>
  <div class="room-page">
    <div
      class="room-ambient"
      :style="ambientCover ? { backgroundImage: `url(\x22${ambientCover}\x22)` } : undefined"
    ></div>
    <RoomConnecting v-if="together.status !== 'joined'" />
    <template v-else>
      <RoomHeader />
      <main class="room-grid" :class="{ pure: together.pureMode }">
        <RoomHotPanel class="col-hot" />
        <RoomQueueList class="col-queue" />
        <RoomChatPanel class="col-chat" />
      </main>
      <button
        v-if="together.pureMode"
        class="chat-dock-btn"
        @click="chatDockOpen = !chatDockOpen"
      >💬 聊天</button>
      <RoomChatPanel v-if="together.pureMode && chatDockOpen" class="chat-dock" />
      <RoomPlayerBar />
      <RoomImmersive v-if="together.immersive" />
      <RoomModals />
    </template>
    <div class="engine-host" aria-hidden="true">
      <AlbumPlayer />
    </div>
  </div>
</template>

<style scoped>
.room-page {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: #09090b;
  color: #eceae5;
  z-index: 500;
}
.room-ambient {
  position: absolute;
  inset: 0;
  background-size: cover;
  background-position: center;
  filter: blur(70px) brightness(0.4) saturate(0.65);
  transform: scale(1.25);
  opacity: 0.55;
  pointer-events: none;
  transition: background-image 0.6s ease;
}
.room-page > .room-header,
.room-page > .room-grid {
  position: relative;
  z-index: 1;
}
.room-grid {
  flex: 1;
  min-height: 0;
  width: 100%;
  max-width: 1680px;
  margin: 0 auto;
  box-sizing: border-box;
  padding: 10px 16px 14px;
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr) 340px;
  gap: 16px;
}
.room-grid.pure {
  grid-template-columns: minmax(0, 768px);
  justify-content: center;
}
.room-grid.pure .col-hot,
.room-grid.pure .col-chat {
  display: none;
}
.chat-dock-btn {
  position: fixed;
  right: 16px;
  bottom: calc(92px + env(safe-area-inset-bottom, 0px));
  z-index: 1250;
  background: rgba(24, 24, 29, 0.92);
  backdrop-filter: blur(14px);
  border: 1px solid #2b2b33;
  color: #eceae5;
  border-radius: 999px;
  padding: 9px 16px;
  font-size: 13px;
  cursor: pointer;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
}
.chat-dock {
  box-sizing: border-box;
  position: fixed;
  top: 70px;
  right: 12px;
  /* Ends above the floating chat toggle so the dock's own send
     button is never covered by it. */
  bottom: calc(142px + env(safe-area-inset-bottom, 0px));
  width: min(340px, calc(100vw - 24px));
  z-index: 1240;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.55);
  animation: dock-in 0.35s cubic-bezier(0.2, 0, 0, 1);
}
@keyframes dock-in {
  from { transform: translateX(30px); opacity: 0; }
}
/* The engine keeps its real layout box off-screen so AlbumPlayer's
   measurements and transitions run harmlessly while invisible. */
.engine-host {
  position: fixed;
  left: -10000px;
  top: 0;
  width: 1440px;
  height: 900px;
  visibility: hidden;
  pointer-events: none;
}
@media (max-width: 1023px) {
  .room-grid {
    grid-template-columns: minmax(0, 1fr);
    grid-auto-rows: min-content;
    overflow-y: auto;
    padding: 8px 12px 12px;
  }
  .col-hot {
    max-height: 300px;
  }
  .col-queue {
    height: 58vh;
  }
  .col-chat {
    height: 54vh;
  }
  .room-grid.pure {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

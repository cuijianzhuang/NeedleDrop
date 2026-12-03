<script setup lang="ts">
// Listen Together — the room route. It renders the ordinary player
// (the room engine drives playerStore, so the stage, record and
// lyrics all follow the room) and owns the join: a shared link lands
// here, we join the room, and the global room bar/panel (App level)
// take it from there. Leaving is explicit (the bar's 离开 button) —
// navigating away keeps the room, like a call running in the
// background.
import { onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AlbumPlayer from './AlbumPlayer.vue'
import { useTogetherStore } from '../store/togetherStore'

const route = useRoute()
const router = useRouter()
const together = useTogetherStore()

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
    if (err === 'bad_password' || err === 'room_full' || err === 'name_taken') {
      const code = String(route.params.code ?? '').toUpperCase()
      if (err === 'bad_password') sessionStorage.removeItem(`needledrop:pw:${code}`)
      void router.replace({ path: '/together', query: { code, error: err } })
    }
  },
)
</script>

<template>
  <AlbumPlayer />
</template>

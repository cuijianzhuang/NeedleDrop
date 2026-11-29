<template>
  <img
    v-if="pageTransition.phase === 'to-player' && pageTransition.fromRect"
    :src="pageTransition.coverSrc"
    alt=""
    aria-hidden="true"
    class="transition-cover"
    :style="style"
  />
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { endTransition, pageTransition } from '../utils/pageTransition'

/** The flying cover: starts exactly over the browse cover the user
 *  clicked; once the player registers its cover rect, glides there
 *  in .6s (the reference's timing), settling into the player's
 *  -5deg pose, then fades out over the real cover. If no target
 *  registers (iPod skin, slow mount), it simply fades in place. */
const style = ref<Record<string, string>>({})
let timers: ReturnType<typeof setTimeout>[] = []

function later(fn: () => void, ms: number) {
  timers.push(setTimeout(fn, ms))
}

watch(
  () => pageTransition.phase,
  (phase) => {
    timers.forEach(clearTimeout)
    timers = []
    if (phase !== 'to-player' || !pageTransition.fromRect) return
    const from = pageTransition.fromRect
    style.value = {
      left: `${from.left}px`,
      top: `${from.top}px`,
      width: `${from.width}px`,
      height: `${from.height}px`,
      transform: 'rotate(0deg)',
      opacity: '1',
      transition: 'none',
    }
    // Fallback: no target within 450ms -> fade out where we are.
    later(() => {
      if (pageTransition.phase === 'to-player' && !pageTransition.toRect) {
        style.value = { ...style.value, opacity: '0', transition: 'opacity .25s ease' }
        later(endTransition, 260)
      }
    }, 450)
  },
)

watch(
  () => pageTransition.toRect,
  (to) => {
    if (!to || pageTransition.phase !== 'to-player') return
    requestAnimationFrame(() => {
      style.value = {
        left: `${to.left}px`,
        top: `${to.top}px`,
        width: `${to.width}px`,
        height: `${to.height}px`,
        transform: 'rotate(-5deg)',
        opacity: '1',
        transition:
          'left .6s ease-in-out, top .6s ease-in-out, width .6s ease-in-out, height .6s ease-in-out, transform .6s ease-in-out',
      }
      later(() => {
        style.value = { ...style.value, opacity: '0', transition: 'opacity .18s ease' }
        later(endTransition, 190)
      }, 610)
    })
  },
)

onBeforeUnmount(() => timers.forEach(clearTimeout))
</script>

<style scoped>
.transition-cover {
  position: fixed;
  z-index: 90;
  object-fit: cover;
  border-radius: 2px;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.65);
  pointer-events: none;
}
</style>

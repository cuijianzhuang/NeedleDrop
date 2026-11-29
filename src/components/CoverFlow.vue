<template>
  <div
    ref="rootRef"
    class="coverflow"
    :class="{ 'no-anim': instantJump }"
    @wheel.prevent="onWheel"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
  >
    <CoverBackdrop :src="focused?.coverSrc" />
    <div ref="stageRef" class="coverflow-stage">
      <div
        v-for="(album, index) in albums"
        :key="album.id"
        :ref="(el) => setItemRef(el, index)"
        class="coverflow-item"
        :class="{ 'is-hovered': index === hoverIndex }"
        :style="itemStyle(index)"
        role="button"
        tabindex="0"
        :aria-label="index === centerIndex ? `播放专辑：${album.title}` : `选择专辑：${album.title}`"
        @click="onItemClick(index)"
        @keydown.enter.prevent="onItemClick(index)"
        @keydown.space.prevent="onItemClick(index)"
        @mouseenter="hoverIndex = index"
        @mouseleave="hoverIndex = -1"
      >
        <template v-if="Math.abs(index - centerIndex) <= RENDER_RANGE">
          <img
            :src="album.coverSrc"
            :alt="album.title"
            class="coverflow-cover"
            :loading="index === centerIndex ? 'eager' : 'lazy'"
            draggable="false"
          />
          <img
            :src="album.coverSrc"
            alt=""
            aria-hidden="true"
            class="coverflow-reflection"
            loading="lazy"
            draggable="false"
          />
        </template>
      </div>
    </div>

    <div v-if="focused" class="coverflow-info">
      <div class="coverflow-title">{{ focused.title }}</div>
      <div class="coverflow-sub">{{ focused.artist }}<span v-if="focused.year"> · {{ focused.year }}</span></div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Album } from '../services/musicService'
import CoverBackdrop from './CoverBackdrop.vue'
import {
  clampIndex,
  RENDER_RANGE,
  transformForOffset,
  wheelSteps,
} from '../utils/coverFlowMotion'
import { pageTransition, type FlightParts } from '../utils/pageTransition'

const props = defineProps<{ albums: Album[] }>()
const emit = defineEmits<{
  (e: 'select', album: Album, rect?: { left: number; top: number; width: number; height: number }): void
}>()

/** Discrete model (the reference's): an integer center index; the
 *  items' transforms are pure functions of their offset, and a CSS
 *  transition animates index changes. */
const centerIndex = ref(0)
const hoverIndex = ref(-1)
const rootRef = ref<HTMLElement | null>(null)
const stageRef = ref<HTMLElement | null>(null)
const halfWidth = ref(0)

const focused = computed(() => props.albums[centerIndex.value] ?? null)

watch(
  () => props.albums,
  () => {
    centerIndex.value = clampIndex(centerIndex.value, props.albums.length)
  },
)

function measure() {
  if (stageRef.value) halfWidth.value = stageRef.value.offsetWidth / 2
}

function itemStyle(index: number) {
  return transformForOffset(index - centerIndex.value, halfWidth.value, index === hoverIndex.value)
}

// Element refs for the flight hand-off: the overlay starts from
// the center item's projected rect.
const itemRefs = new Map<number, HTMLElement>()
function setItemRef(el: unknown, index: number) {
  if (el instanceof HTMLElement) itemRefs.set(index, el)
  else itemRefs.delete(index)
}
function itemRect(index: number) {
  const el = itemRefs.get(index)
  if (!el) return undefined
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

// --- Page-transition hand-off (the reference's flight) -----------
// The browse publishes the centre cover's rect for the player's
// exit flight, and exposes the parts the outbound flight needs.
function publishCenterRect() {
  const rect = itemRect(centerIndex.value)
  if (rect) pageTransition.browseCenterRect = rect
}

function flightParts(): FlightParts | null {
  const source = itemRefs.get(centerIndex.value)
  if (!source) return null
  const others: FlightParts['others'] = []
  itemRefs.forEach((el, idx) => {
    if (idx !== centerIndex.value) others.push({ el, dir: idx < centerIndex.value ? -1 : 1 })
  })
  return {
    source,
    others,
    caption: rootRef.value?.querySelector('.coverflow-info') ?? null,
  }
}

/** Undo a scattered flight: cancel the WAAPI fills and clear the
 *  inline visibility the outbound flight left behind. */
function resetItems() {
  itemRefs.forEach((el, idx) => {
    el.getAnimations().forEach((a) => a.cancel())
    // Restore the binding's own visibility (far items are hidden
    // by it; the flown centre item's was forced to hidden).
    el.style.visibility = itemStyle(idx).visibility ?? ''
  })
  const caption = rootRef.value?.querySelector('.coverflow-info')
  caption?.getAnimations().forEach((a) => a.cancel())
}

/** After the exit flight lands: reset, then fade the covers in
 *  (the reference fades non-transitioning covers in, 300ms). */
function fadeInItems() {
  resetItems()
  itemRefs.forEach((el) => {
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' })
  })
}

const instantJump = ref(false)

/** Jump the flow to a given album with no slide animation —
 *  used when returning from the player: the flow must already
 *  sit on the currently playing album (and publish that
 *  centre rect) before the exit flight comes in to land on
 *  it, so the jump is instant and the rect re-published once
 *  the new centre has rendered. */
function centerOnAlbum(albumId: string | null | undefined) {
  if (!albumId) return
  const idx = props.albums.findIndex((a) => a.id === albumId)
  if (idx < 0 || idx === centerIndex.value) return
  instantJump.value = true
  centerIndex.value = idx
  nextTick(() => {
    publishCenterRect()
    requestAnimationFrame(() => { instantJump.value = false })
  })
}

defineExpose({ flightParts, resetItems, fadeInItems, centerOnAlbum })

function stepBy(delta: number) {
  centerIndex.value = clampIndex(centerIndex.value + delta, props.albums.length)
}

function onItemClick(index: number) {
  if (swipeMoved) {
    swipeMoved = false
    return
  }
  if (index === centerIndex.value) {
    const album = props.albums[index]
    if (album) emit('select', album, itemRect(index))
  } else {
    centerIndex.value = index
  }
}

// --- Wheel: accumulate the dominant axis; 50px steps one album -----
let wheelAccum = 0

function onWheel(event: WheelEvent) {
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  if (Math.abs(delta) < 3) return
  const { steps, rest } = wheelSteps(wheelAccum, delta)
  wheelAccum = rest
  if (steps !== 0) stepBy(steps)
}

// --- Swipe: horizontal drags step discretely (touch has no wheel) --
let swipe: { startX: number; lastX: number } | null = null
let swipeMoved = false

function onPointerDown(event: PointerEvent) {
  swipe = { startX: event.clientX, lastX: event.clientX }
  swipeMoved = false
}

function onPointerMove(event: PointerEvent) {
  if (!swipe) return
  const dx = event.clientX - swipe.lastX
  if (Math.abs(event.clientX - swipe.startX) > 6) swipeMoved = true
  if (dx <= -60) {
    stepBy(1)
    swipe.lastX = event.clientX
  } else if (dx >= 60) {
    stepBy(-1)
    swipe.lastX = event.clientX
  }
}

function onPointerUp() {
  swipe = null
}

// --- Keys -------------------------------------------------------------
function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
  if (event.key === 'ArrowRight') stepBy(1)
  else if (event.key === 'ArrowLeft') stepBy(-1)
  else if (event.key === 'Enter' && focused.value) emit('select', focused.value, itemRect(centerIndex.value))
}

watch([centerIndex, halfWidth], publishCenterRect)

onMounted(() => {
  measure()
  publishCenterRect()
  window.addEventListener('resize', measure)
  window.addEventListener('keydown', onKeydown)
})
onActivated(publishCenterRect)
onUnmounted(() => {
  window.removeEventListener('resize', measure)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<style scoped>
.coverflow {
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  height: 100%;
  width: 100%;
  overflow: visible;
  margin-top: -20px;
  user-select: none;
}
.coverflow-stage {
  position: relative;
  perspective: 800px;
  height: 420px;
  width: 100%;
  flex: none;
}
.coverflow.no-anim .coverflow-item {
  transition: none;
}
.coverflow-item {
  position: absolute;
  top: 30px;
  height: 280px;
  width: 280px;
  transition: transform 0.2s ease-out, filter 0.2s ease-out;
  transform-style: preserve-3d;
  cursor: pointer;
}
.coverflow-cover {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  border-radius: 4px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
}
.coverflow-reflection {
  position: absolute;
  top: 98%;
  left: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  border-radius: 4px;
  transform: scaleY(-1);
  -webkit-mask-image: linear-gradient(to bottom, rgba(0, 0, 0, 0.3) 0%, transparent 40%);
  mask-image: linear-gradient(to bottom, rgba(0, 0, 0, 0.3) 0%, transparent 40%);
  box-shadow: none;
}
.coverflow-item:hover .coverflow-reflection {
  transform: scaleY(-1) translateY(-20px);
}
.coverflow-info {
  position: relative;
  z-index: 30;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 20px 16px 0;
  margin-top: -60px;
  pointer-events: none;
  max-width: 100%;
  box-sizing: border-box;
}
.coverflow-title {
  font-size: 22px;
  font-weight: 600;
  color: #f3f3f3;
  font-family: 'Noto Serif SC', serif;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.coverflow-sub {
  font-size: 16px;
  color: #a0a0a0;
  margin-top: 6px;
  font-family: 'Noto Serif SC', serif;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
</style>

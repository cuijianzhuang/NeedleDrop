<template>
  <div
    class="coverflow"
    @wheel.prevent="onWheel"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
  >
    <!-- Blurred backdrop of the focused cover -->
    <div
      v-if="focused"
      class="coverflow-bg"
      :style="{ backgroundImage: `url('${focused.coverSrc}')` }"
    ></div>

    <div class="coverflow-stage">
      <div
        v-for="item in visibleItems"
        :key="item.album.id"
        class="coverflow-item"
        :style="itemStyle(item.offset)"
        @click="onItemClick(item)"
        @mouseenter="onItemHover(item)"
        @mouseleave="onItemHoverEnd"
      >
        <img :src="item.album.coverSrc" :alt="`${item.album.title} cover`" draggable="false" />
        <img
          :src="item.album.coverSrc"
          alt=""
          aria-hidden="true"
          class="coverflow-reflection"
          draggable="false"
        />
      </div>
    </div>

    <div v-if="focused" class="coverflow-caption">
      <div class="coverflow-title">{{ focused.title }}</div>
      <div class="coverflow-sub">{{ focused.artist }}<span v-if="focused.year"> · {{ focused.year }}</span></div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Album } from '../services/musicService'
import {
  approach,
  clampPosition,
  DRAG_PX_PER_ALBUM,
  momentumTarget,
  opacityForOffset,
  rotationForOffset,
  wheelToTarget,
} from '../utils/coverFlowMotion'

const props = defineProps<{ albums: Album[] }>()
const emit = defineEmits<{ (e: 'select', album: Album): void }>()

/** Continuous scroll model: `position` is a float (album units) that
 *  the render follows exactly; input moves `target`, and a rAF loop
 *  eases position onto it. The focused album is the nearest integer. */
const position = ref(0)
const target = ref(0)

const focusIndex = computed(() =>
  clampPosition(Math.round(position.value), props.albums.length),
)
const focused = computed(() => props.albums[focusIndex.value] ?? null)

watch(
  () => props.albums,
  () => {
    position.value = clampPosition(position.value, props.albums.length)
    target.value = clampPosition(target.value, props.albums.length)
  },
)

const visibleItems = computed(() => {
  const items: { album: Album; index: number; offset: number }[] = []
  const from = Math.max(0, Math.floor(position.value) - 5)
  const to = Math.min(props.albums.length - 1, Math.ceil(position.value) + 5)
  for (let i = from; i <= to; i++) {
    items.push({ album: props.albums[i], index: i, offset: i - position.value })
  }
  return items
})

function itemStyle(offset: number) {
  const abs = Math.abs(offset)
  // Z: the focused cover sits at +50px, reaching the classic -65px
  // recession at |offset| 1 and continuing linearly beyond it.
  const z = abs <= 1 ? 50 - 115 * abs : -65 * abs
  const opacity = opacityForOffset(offset)
  return {
    transform: `translateX(${offset * 59}%) translateZ(${z}px) rotateY(${rotationForOffset(offset)}deg)`,
    zIndex: 10 - Math.round(abs),
    opacity,
    pointerEvents: opacity === 0 ? ('none' as const) : ('auto' as const),
  }
}

// --- Glide loop ------------------------------------------------------
let rafId: number | null = null
let lastFrameT = 0

function startGlide() {
  if (rafId !== null) return
  lastFrameT = performance.now()
  const frame = (now: number) => {
    const dt = Math.min(50, now - lastFrameT)
    lastFrameT = now
    position.value = approach(position.value, target.value, dt)
    if (position.value !== target.value) {
      rafId = requestAnimationFrame(frame)
    } else {
      rafId = null
    }
  }
  rafId = requestAnimationFrame(frame)
}

function stopGlide() {
  if (rafId !== null) cancelAnimationFrame(rafId)
  rafId = null
}

function glideTo(value: number) {
  target.value = clampPosition(value, props.albums.length)
  startGlide()
}

// --- Wheel: accumulate into the target; snap once input settles -----
let snapTimer: ReturnType<typeof setTimeout> | null = null

function onWheel(event: WheelEvent) {
  const delta = Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX
  if (delta === 0) return
  target.value = wheelToTarget(target.value, delta, event.deltaMode, props.albums.length)
  startGlide()
  if (snapTimer) clearTimeout(snapTimer)
  snapTimer = setTimeout(() => glideTo(Math.round(target.value)), 130)
}

// --- Drag: the flow follows the finger; release flicks with momentum -
let drag: {
  startX: number
  startPos: number
  lastPos: number
  lastT: number
  velocity: number
  moved: boolean
} | null = null
let dragMoved = false

function onPointerDown(event: PointerEvent) {
  stopGlide()
  if (snapTimer) clearTimeout(snapTimer)
  drag = {
    startX: event.clientX,
    startPos: position.value,
    lastPos: position.value,
    lastT: performance.now(),
    velocity: 0,
    moved: false,
  }
  dragMoved = false
}

function onPointerMove(event: PointerEvent) {
  if (!drag) return
  const dx = event.clientX - drag.startX
  if (Math.abs(dx) > 4) drag.moved = true
  const next = clampPosition(drag.startPos - dx / DRAG_PX_PER_ALBUM, props.albums.length)
  const now = performance.now()
  const dt = now - drag.lastT
  if (dt > 0) {
    drag.velocity = drag.velocity * 0.6 + ((next - drag.lastPos) / dt) * 0.4
    drag.lastPos = next
    drag.lastT = now
  }
  position.value = next
  target.value = next
}

function onPointerUp() {
  if (!drag) return
  const wasDrag = drag.moved
  dragMoved = wasDrag
  if (wasDrag) {
    glideTo(momentumTarget(position.value, drag.velocity, props.albums.length))
  } else {
    glideTo(Math.round(position.value))
  }
  drag = null
}

// --- Hover: the album under the mouse glides to the center ---------
// A short intent delay keeps a glide already in flight from being
// hijacked by the covers sweeping past the cursor; resting on a side
// cover for ~120ms brings it to the center with the usual animation,
// and clicking it there selects it.
let hoverTimer: ReturnType<typeof setTimeout> | null = null

function onItemHover(item: { album: Album; index: number; offset: number }) {
  if (hoverTimer) clearTimeout(hoverTimer)
  if (Math.abs(item.offset) < 0.5) return
  const index = item.index
  hoverTimer = setTimeout(() => {
    // Anti-chain guard: if a glide is still in flight, covers are
    // sweeping under a possibly stationary cursor — do not let the
    // ones passing by hijack the destination.
    if (Math.abs(target.value - position.value) > 0.02) return
    glideTo(index)
  }, 160)
}

function onItemHoverEnd() {
  if (hoverTimer) clearTimeout(hoverTimer)
  hoverTimer = null
}

function onItemClick(item: { album: Album; index: number; offset: number }) {
  if (dragMoved) {
    dragMoved = false
    return
  }
  if (Math.abs(item.offset) < 0.5) emit('select', item.album)
  else glideTo(item.index)
}

// --- Keys -------------------------------------------------------------
function onKeydown(event: KeyboardEvent) {
  // Do not steal arrows/Enter while the user types in the search box.
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
  if (event.key === 'ArrowRight') glideTo(focusIndex.value + 1)
  else if (event.key === 'ArrowLeft') glideTo(focusIndex.value - 1)
  else if (event.key === 'Enter' && focused.value) emit('select', focused.value)
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  stopGlide()
  if (snapTimer) clearTimeout(snapTimer)
  if (hoverTimer) clearTimeout(hoverTimer)
})
</script>

<style scoped>
.coverflow {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #000;
  outline: none;
  user-select: none;
  touch-action: pan-y;
}
.coverflow-bg {
  position: absolute;
  inset: -40px;
  background-size: auto 108%;
  background-repeat: no-repeat;
  background-position: right -10% center;
  /* Reference backdrop: a big, dim, near-grayscale silhouette of the
     focused cover overflowing the right edge — darker and softer
     than a full-bleed colour wash. */
  filter: blur(42px) grayscale(1) brightness(0.62);
  transition: background-image 0.4s ease;
  -webkit-mask-image: linear-gradient(to right, transparent 44%, rgba(0, 0, 0, 0.95) 80%);
  mask-image: linear-gradient(to right, transparent 44%, rgba(0, 0, 0, 0.95) 80%);
}
/* The reflection floor fades into pure black towards the bottom. */
.coverflow::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 5;
  background: linear-gradient(to bottom, transparent 56%, rgba(0, 0, 0, 0.5) 82%, #000 97%);
  pointer-events: none;
}
.coverflow-stage {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  /* Shift the row up: reflections and the caption live below it. */
  padding-bottom: 11vh;
  box-sizing: border-box;
  perspective: 1300px;
  /* No preserve-3d: in a shared 3D scene the browser clips each side
     cover's hit area where its plane passes behind the center cover's
     plane, leaving most of every side cover unclickable/unhoverable.
     Flat compositing with z-index ordering looks the same here (the
     covers never visually interpenetrate) and every cover's full
     projected quad stays interactive. */
}
.coverflow-item {
  position: absolute;
  /* The reference's covers scale with the viewport (~35% of height);
     a fixed 330px cap left them small and lost on large screens. */
  width: min(400px, 37vh, 86vw);
  height: min(400px, 37vh, 86vw);
  /* No CSS transition: the rAF glide drives the transform per frame. */
  cursor: pointer;
}
.coverflow-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  border-radius: 6px;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.65);
}
.coverflow-item .coverflow-reflection {
  height: 45%;
  object-fit: cover;
  object-position: top;
  transform: scaleY(-1);
  margin-top: 5px;
  opacity: 0.32;
  -webkit-mask-image: linear-gradient(to top, rgba(0, 0, 0, 0.8), transparent 72%);
  mask-image: linear-gradient(to top, rgba(0, 0, 0, 0.8), transparent 72%);
  box-shadow: none;
}
.coverflow-caption {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 12.5%;
  z-index: 10;
  text-align: center;
  color: #fff;
  pointer-events: none;
  padding: 0 16px;
}
.coverflow-title {
  font-size: clamp(1.3rem, 3.4vw, 2.1rem);
  font-weight: 600;
  text-shadow: 0 2px 14px rgba(0, 0, 0, 0.8);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.coverflow-sub {
  margin-top: 6px;
  color: rgba(255, 255, 255, 0.65);
  font-size: clamp(0.85rem, 2vw, 1rem);
}
</style>

<template>
  <div
    class="coverflow"
    @wheel.prevent="onWheel"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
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
      >
        <img :src="item.album.coverSrc" :alt="`${item.album.title} cover`" draggable="false" />
        <img
          v-if="item.offset === 0"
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

const props = defineProps<{ albums: Album[] }>()
const emit = defineEmits<{ (e: 'select', album: Album): void }>()

const focusIndex = ref(0)

watch(
  () => props.albums,
  () => {
    if (focusIndex.value >= props.albums.length) focusIndex.value = 0
  },
)

const focused = computed(() => props.albums[focusIndex.value] ?? null)

const visibleItems = computed(() => {
  const items: { album: Album; offset: number }[] = []
  for (let offset = -4; offset <= 4; offset++) {
    const album = props.albums[focusIndex.value + offset]
    if (album) items.push({ album, offset })
  }
  return items
})

function itemStyle(offset: number) {
  const abs = Math.abs(offset)
  const sign = Math.sign(offset)
  return {
    transform: `translateX(${offset * 62}%) translateZ(${-abs * 120}px) rotateY(${-sign * Math.min(abs * 18 + 24, 62)}deg)`,
    zIndex: 10 - abs,
    opacity: abs > 3 ? 0.35 : 1 - abs * 0.12,
  }
}

function move(delta: number) {
  const next = focusIndex.value + delta
  if (next >= 0 && next < props.albums.length) focusIndex.value = next
}

let wheelLock = 0
function onWheel(event: WheelEvent) {
  const now = Date.now()
  if (now - wheelLock < 140) return
  const delta = Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX
  if (delta === 0) return
  wheelLock = now
  move(delta > 0 ? 1 : -1)
}

function onKeydown(event: KeyboardEvent) {
  // Do not steal arrows/Enter while the user types in the search box.
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
  if (event.key === 'ArrowRight') move(1)
  else if (event.key === 'ArrowLeft') move(-1)
  else if (event.key === 'Enter' && focused.value) emit('select', focused.value)
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => window.removeEventListener('keydown', onKeydown))

let dragStartX: number | null = null
let dragMoved = false
function onPointerDown(event: PointerEvent) {
  dragStartX = event.clientX
  dragMoved = false
}
function onPointerMove(event: PointerEvent) {
  if (dragStartX === null) return
  const dx = event.clientX - dragStartX
  if (Math.abs(dx) > 60) {
    move(dx < 0 ? 1 : -1)
    dragStartX = event.clientX
    dragMoved = true
  }
}
function onPointerUp() {
  dragStartX = null
}

function onItemClick(item: { album: Album; offset: number }) {
  if (dragMoved) {
    dragMoved = false
    return
  }
  if (item.offset === 0) emit('select', item.album)
  else focusIndex.value += item.offset
}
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
  background-size: cover;
  background-position: center right;
  filter: blur(48px) brightness(0.45);
  transition: background-image 0.4s ease;
}
.coverflow-stage {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  perspective: 1100px;
  transform-style: preserve-3d;
}
.coverflow-item {
  position: absolute;
  width: min(300px, 56vw);
  height: min(300px, 56vw);
  transition: transform 0.45s cubic-bezier(0.22, 0.9, 0.3, 1), opacity 0.45s ease;
  cursor: pointer;
}
.coverflow-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.65);
}
.coverflow-reflection {
  transform: scaleY(-1);
  margin-top: 6px;
  opacity: 0.35;
  -webkit-mask-image: linear-gradient(to top, rgba(0, 0, 0, 0.7), transparent 55%);
  mask-image: linear-gradient(to top, rgba(0, 0, 0, 0.7), transparent 55%);
  box-shadow: none !important;
}
.coverflow-caption {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 9%;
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

<script setup lang="ts">
// Themed dropdown for the admin: the native <select> popup
// renders with OS styling (white menu, blue highlight) that
// clashes with the dark console, so option fields use this
// instead — same dark surfaces, red accent, outside-click
// and Escape to close.
import { computed, onBeforeUnmount, ref } from 'vue'

const props = defineProps<{
  modelValue: string
  options: { value: string; label: string }[]
  block?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const open = ref(false)
const rootRef = ref<HTMLElement | null>(null)
const selectedLabel = computed(
  () => props.options.find((o) => o.value === props.modelValue)?.label ?? props.modelValue,
)

// The popover is teleported to <body> and fixed-positioned
// from the button's rect: the admin cards use backdrop-filter,
// which both creates a stacking context (an absolute menu
// paints under the following cards) and becomes the
// containing block for fixed descendants (the menu lands
// offset by the card). At body level neither applies.
const popStyle = ref<Record<string, string>>({})
function toggle() {
  if (!open.value && rootRef.value) {
    const r = rootRef.value.getBoundingClientRect()
    popStyle.value = { left: `${r.left}px`, top: `${r.bottom + 6}px`, minWidth: `${r.width}px` }
  }
  open.value = !open.value
}
function choose(value: string) {
  emit('update:modelValue', value)
  open.value = false
}
const popRef = ref<HTMLElement | null>(null)
function onDocPointerDown(e: PointerEvent) {
  const target = e.target as Node
  if (
    open.value &&
    rootRef.value && !rootRef.value.contains(target) &&
    popRef.value && !popRef.value.contains(target)
  ) open.value = false
}
function onDocKey(e: KeyboardEvent) {
  if (e.key === 'Escape') open.value = false
}
function onScrollOrResize() {
  if (open.value) open.value = false
}
document.addEventListener('pointerdown', onDocPointerDown)
document.addEventListener('keydown', onDocKey)
window.addEventListener('scroll', onScrollOrResize, true)
window.addEventListener('resize', onScrollOrResize)
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown)
  document.removeEventListener('keydown', onDocKey)
  window.removeEventListener('scroll', onScrollOrResize, true)
  window.removeEventListener('resize', onScrollOrResize)
})
</script>

<template>
  <div ref="rootRef" class="admin-select" :class="{ block, open }">
    <button type="button" class="admin-select-btn" :aria-expanded="open" @click="toggle">
      <span>{{ selectedLabel }}</span>
      <svg class="admin-select-caret" width="10" height="6" viewBox="0 0 10 6" aria-hidden="true">
        <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
      </svg>
    </button>
    <Teleport to="body">
      <div v-if="open" ref="popRef" class="admin-select-pop" role="listbox" :style="popStyle">
      <button
        v-for="opt in options"
        :key="opt.value"
        type="button"
        class="admin-select-opt"
        :class="{ selected: opt.value === modelValue }"
        role="option"
        :aria-selected="opt.value === modelValue"
        @click="choose(opt.value)"
      >
        <span>{{ opt.label }}</span>
        <span v-if="opt.value === modelValue" class="admin-select-check">✓</span>
      </button>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.admin-select { position: relative; display: inline-block; }
.admin-select.block { display: block; margin-top: 6px; }
.admin-select-btn {
  display: inline-flex; align-items: center; gap: 8px;
  background: rgba(255, 255, 255, 0.045); border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px; color: #f4f4f6; padding: 9px 12px; font: inherit; cursor: pointer;
  box-sizing: border-box; white-space: nowrap;
}
.admin-select.block .admin-select-btn { display: flex; width: 100%; justify-content: space-between; }
.admin-select-btn:focus-visible {
  outline: none; border-color: rgba(229, 45, 39, 0.65);
  box-shadow: 0 0 0 3px rgba(229, 45, 39, 0.18);
}
.admin-select-caret { opacity: 0.7; transition: transform 0.15s ease; flex: none; }
.admin-select.open .admin-select-caret { transform: rotate(180deg); }
.admin-select-pop {
  position: fixed; z-index: 2000;
  background: #2b2724; border: 1px solid rgba(255, 255, 255, 0.13); border-radius: 12px;
  padding: 5px; box-shadow: 0 16px 34px rgba(0, 0, 0, 0.5);
}
.admin-select-opt {
  display: flex; align-items: center; justify-content: space-between; gap: 14px; width: 100%;
  background: transparent; border: none; border-radius: 8px; color: #ececf0;
  padding: 8px 10px; font: inherit; cursor: pointer; white-space: nowrap; text-align: left;
}
.admin-select-opt:hover { background: rgba(255, 255, 255, 0.07); }
.admin-select-opt.selected { color: #fff; }
.admin-select-check { color: #e52d27; font-size: 12px; }
</style>

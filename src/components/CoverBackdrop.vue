<template>
  <!-- The reference's app backdrop: the current cover, blown up
       full-screen, under a fixed blur + dim layer (its
       .blur-backdrop, copied verbatim). Content pages that want
       the wash render this behind themselves and lift their own
       content above it. -->
  <div
    v-if="src"
    :key="src"
    class="cover-backdrop"
    :style="{ backgroundImage: `url(&quot;${src}&quot;)` }"
    aria-hidden="true"
  ></div>
  <div v-if="src" class="blur-backdrop" aria-hidden="true"></div>
</template>

<script setup lang="ts">
defineProps<{ src?: string }>()
</script>

<style scoped>
.cover-backdrop {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background-color: #151515;
  background-position: center;
  background-repeat: no-repeat;
  background-size: cover;
  /* The reference's covers are mostly dark, so its plain
     blur + 20% black reads near-black; a bright cover here
     would flood the stage. Darken and desaturate the wash
     itself so every cover lands at the same moody level. */
  filter: brightness(0.5) saturate(0.55);
  animation: backdrop-in 0.6s ease-out;
}
@keyframes backdrop-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
.blur-backdrop {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  background-color: rgba(0, 0, 0, 0.2);
  z-index: 0;
  pointer-events: none;
}
</style>

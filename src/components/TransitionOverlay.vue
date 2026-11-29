<template>
  <!-- The flyer image is created and animated imperatively by
       src/utils/pageTransition.ts (the reference does the same);
       this component is only its mount point. -->
  <div class="transition-overlay"></div>
</template>

<style scoped>
.transition-overlay {
  position: fixed;
  inset: 0;
  z-index: 2000;
  pointer-events: none;
}
</style>

<script setup lang="ts">
// Room connecting screen (OPENMUSIC-REPLICA §3.9): a slow-spinning
// record, the connecting label, the site line and the brand row —
// shown from navigation until the room welcome lands.
import { useSiteStore } from '../store/siteStore'
import recordSvg from '../assets/record.svg'

const site = useSiteStore()
</script>

<template>
  <div class="room-connecting">
    <img class="rc-record" :src="recordSvg" alt="" />
    <p class="rc-label">正在连接房间</p>
    <p class="rc-line">{{ site.config.description || 'No music, no life.' }}</p>
    <p class="rc-brand">NeedleDrop · 同频聆听</p>
  </div>
</template>

<style scoped>
.room-connecting {
  position: fixed;
  inset: 0;
  z-index: 1400;
  background: #09090b;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  color: #eceae5;
}
.rc-record {
  width: 96px;
  height: 96px;
  animation: rc-spin 3s linear infinite;
}
@keyframes rc-spin {
  to { transform: rotate(360deg); }
}
.rc-label {
  margin: 10px 0 0;
  font-size: 17px;
  font-weight: 600;
  letter-spacing: 0.06em;
}
.rc-line {
  margin: 0;
  font-size: 13px;
  color: #a1a1aa;
}
.rc-brand {
  margin: 26px 0 0;
  font-size: 11px;
  letter-spacing: 0.32em;
  color: rgba(236, 234, 229, 0.4);
}
</style>

<template>
  <div class="app-container relative" :class="{ 'public-ui': !isAdmin }">
    <!-- Fixed title area -->
    <div v-if="!isAdmin" class="title-container fixed z-10 top-0 left-0 right-0">
      <h1>{{ siteStore.title }}</h1>
    </div>

    <TransitionOverlay />

    <!-- Content area - only this part changes with the route -->
    <div class="content-container">
      <router-view v-slot="{ Component }">
        <keep-alive>
          <component :is="Component" />
        </keep-alive>
      </router-view>
    </div>
  </div>
  
  <!-- Footer area - fixed at the bottom -->
  <div v-if="!isAdmin" class="footer public-ui">
    <div class="flex items-center">
      <template v-if="siteStore.hasStats">
        <p class="footer-item f-stats flex items-center">
          <span class="online-dot"></span>
          Listening: {{ statsLoading ? '-' : (typeof activeUsers === 'number' ? activeUsers + 1 : activeUsers) }}
        </p>
        <p class="footer-item sep f-stats">|</p>
        <p class="footer-item f-stats">Today: {{ statsLoading ? '-' : (typeof todayVisitors === 'number' ? Math.max(todayVisitors, 1) : todayVisitors) }}</p>
        <p class="footer-item sep f-stats">|</p>
        <p class="footer-item f-stats">History: {{ statsLoading ? '-' : totalVisitors }}</p>
        <p class="footer-item sep f-stats">|</p>
      </template>
      <p v-if="siteStore.config.authorName" class="footer-item">
        <a v-if="siteStore.config.authorUrl" :href="siteStore.config.authorUrl" target="_blank" class="github-link">crafted by {{ siteStore.config.authorName }}</a>
        <span v-else>crafted by {{ siteStore.config.authorName }}</span>
      </p>
      <p v-if="siteStore.config.authorName" class="footer-item f-flower">|</p>
      <p class="footer-item f-flower">🌸 & ☕</p>
      <p class="footer-item sep">|</p>
      <p class="footer-item"><router-link to="/about" class="github-link">about</router-link></p>
      <p v-if="siteStore.config.neteaseEnabled" class="footer-item"><router-link to="/netease" class="github-link">音乐搜索</router-link></p>
      <p class="footer-item"><router-link to="/admin" class="github-link">管理</router-link></p>
    </div>
  </div>

  <!-- Session-level audio elements: rendered here, outside the
       routed views, so route changes never detach them from the
       document (a detached media element gets paused by the
       browser — see utils/audioElements). AlbumPlayer borrows
       them through the shared refs and wires its own handlers. -->
  <audio :ref="setAudioEl" preload="metadata" hidden></audio>
  <audio :ref="setScratchEl" :src="scratchSound" preload="auto" hidden></audio>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch } from 'vue';
import { useRoute } from 'vue-router';

// The admin console brings its own chrome; hide the site title/footer.
const route = useRoute();
const isAdmin = computed(() => route.path.startsWith('/admin'));
import { useSiteStore } from './store/siteStore';
import { useLibraryStore } from './store/libraryStore';
import TransitionOverlay from './components/TransitionOverlay.vue';
import { audioRef, scratchSoundRef } from './utils/audioElements';
import scratchSound from './assets/scratch.m4a';

const setAudioEl = (el: unknown) => { audioRef.value = (el as HTMLAudioElement) ?? null; };
const setScratchEl = (el: unknown) => { scratchSoundRef.value = (el as HTMLAudioElement) ?? null; };

const siteStore = useSiteStore();

const libraryStore = useLibraryStore();

// Boot splash (inline in index.html, painted before this bundle
// runs): fade it out once the library is ready — or has failed,
// in which case the browse view shows its own error message.
const bootStartedAt = Date.now();
const hideBootSplash = () => {
  const el = document.getElementById('boot-splash');
  if (!el) return;
  el.classList.add('boot-done');
  setTimeout(() => el.remove(), 500);
};
watch(
  () => libraryStore.isLoaded || !!libraryStore.error,
  (ready) => {
    if (!ready) return;
    // Keep the splash up briefly so a warm cache doesn't flash it.
    const wait = Math.max(0, 450 - (Date.now() - bootStartedAt));
    setTimeout(hideBootSplash, wait);
  },
);

// Statistics data
const totalVisitors = ref<number | string>('-');
const todayVisitors = ref<number | string>('-');
const activeUsers = ref<number | string>('-');
const statsLoading = ref<boolean>(true);
const statsError = ref<string | null>(null);

// Fetch statistics data
const fetchStats = async () => {
  try {
    statsLoading.value = true;
    statsError.value = null;
    
    // Fetch real data from the configured stats endpoint (site.json /
    // VITE_STATS_API_URL). When none is configured the footer hides the
    // stats segment entirely instead of showing placeholder dashes.
    const statsApiUrl = siteStore.statsApiUrl;
    if (!statsApiUrl) {
      statsLoading.value = false;
      return;
    }
    const response = await fetch(statsApiUrl);
    
    if (!response.ok) {
      throw new Error(`Failed to fetch stats: ${response.statusText}`);
    }
    
    const data = await response.json();
    totalVisitors.value = data.totalVisitors || 0;
    todayVisitors.value = data.todayVisitors || 0;
    // Store the original number of active users, will be incremented by 1 for display
    activeUsers.value = data.activeUsers || 0;
  } catch (error) {
    console.error('Failed to fetch stats:', error);
    statsError.value = error instanceof Error ? error.message : String(error);
    // Set default values on error
    totalVisitors.value = '-';
    todayVisitors.value = '-';
    activeUsers.value = '-';
  } finally {
    statsLoading.value = false;
  }
};

// Periodically refresh statistics
const setupStatsRefresh = () => {
  // Initial load
  fetchStats();
  
  // Refresh data every 60 seconds
  const intervalId = setInterval(fetchStats, 60000);
  
  // Clear the timer when the component is unmounted
  onUnmounted(() => {
    clearInterval(intervalId);
  });
};

// Fetch stats when the component is mounted
onMounted(() => {
  setupStatsRefresh();
  if (isAdmin.value) {
    // The console has its own sign-in flow; drop the public splash.
    hideBootSplash();
    return;
  }
  // Start the library load at the app root so the boot splash can
  // resolve on every public route; views reuse the cached result.
  void libraryStore.fetchLibrary();
});
</script>

<style>
/* Global styles */
body {
  margin: 0;
  padding: 0;
  background-color: #121212;
  color: #f3f3f3;
  font-family: 'Noto Serif SC', serif;
  overflow-x: hidden;
}

.app-container {
  min-height: 100vh;
  width: 100%;
  position: relative;
}

/* The public site is a player, not a document: dragging
   across it must not select text or ghost-drag cover images —
   the whole stage used to light up with selection highlight.
   Scoped to the public chrome and views via .public-ui (the
   admin console keeps normal selection); form fields inside
   keep text selection so the search box still works. */
.public-ui {
  user-select: none;
  -webkit-user-select: none;
}
.public-ui img {
  -webkit-user-drag: none;
}
.public-ui input,
.public-ui textarea {
  user-select: text;
  -webkit-user-select: text;
}

/* Page transition animations */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

/* ===== Desktop Styles ===== */

/* Title styles */
body.ipod-mode .title-container {
  display: none;
}
.title-container {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 120px;
  /* Purely decorative text — never a click shield: this bar
     spans the full width at z-index 1000 and was swallowing
     clicks meant for the now-playing pill beneath it. */
  pointer-events: none;
  width: 100%;
  display: flex;
  align-items: center;
  padding-left: 60px;
  z-index: 1000; /* Ensure it's on the top layer */
  box-sizing: border-box;
}

/* Title styles */
.title-container h1 {
  color: #FFFFFF;
  font-size: 32px;
  /* The reference's title face: LXGW WenKai (calligraphic kai) —
     the "artistic lettering" look — at its 32px size. */
  font-family: 'LXGW WenKai TC', 'LXGW WenKai', serif;
  font-weight: 400;
  letter-spacing: 0;
  line-height: 40px;
  margin: 30px 0;
  padding: 0;
  text-align: left;
  white-space: nowrap;
}

/* Content area styles */
.content-container {
  position: fixed;
  top: 120px; /* Same height as the title container */
  left: 30px;
  right: 30px;
  bottom: 14px; /* The footer floats in the corner; no band to clear */
  overflow-y: auto;
  overflow-x: hidden;
  padding: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: center; /* Vertically center */
}

/* Footer styles */
/* The footer is a floating capsule in the bottom-right corner —
   only as wide as its content — instead of a full-width band
   eating the bottom of every page. It idles slightly faded and
   comes to full opacity on hover. */
.footer {
  position: fixed;
  right: 16px;
  bottom: 12px;
  width: auto;
  max-width: calc(100vw - 32px);
  height: 34px;
  padding: 0 14px;
  display: flex;
  align-items: center;
  color: rgba(255, 255, 255, 0.62);
  font-size: 11.5px;
  z-index: 1000; /* Ensure it's on the top layer */
  box-sizing: border-box;
  background: rgba(10, 10, 12, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 999px;
  backdrop-filter: blur(10px);
  overflow: hidden;
  opacity: 0.82;
  transition: opacity 0.25s ease;
}
.footer:hover { opacity: 1; }
.footer-item:first-child { margin-left: 0; }

.footer-item {
  margin-left: 6px;
  white-space: nowrap;
}
.footer-item.sep { opacity: 0.35; margin-left: 6px; }

.online-dot {
  width: 5px;
  height: 5px;
  background-color: #4CAF50; /* Green */
  border-radius: 50%;
  display: inline-block;
  align-self: center;
  margin-right: 8px;
}

.github-link {
  color: inherit;
  text-decoration: underline;
  transition: color 0.2s ease;
}

.github-link:hover {
  color: #fff;
  text-decoration: underline;
}

/* ===== Mobile Styles ===== */
@media (max-width: 767px) {
  /* Mobile title styles */
  .title-container {
    height: 80px;
    padding-left: 30px;
  }
  
  .title-container h1 {
    width: 100%;
    font-size: 20px;
    margin: 0;
    text-align: left;
    margin-top: 10px;
  }

  /* Mobile content area styles */
  .content-container {
    top: 80px; /* Same height as the mobile title container */
    left: 30px;
    right: 30px;
    bottom: 12px; /* The footer floats in the corner; no band to clear */
  }
  
  /* Mobile footer styles */
  .footer {
    right: 10px;
    bottom: 10px;
    height: 32px;
    padding: 0 11px;
  }

  /* The full chain (stats trio + credit + flower + links) is
     ~600px: on a phone it clipped the trailing links. Mobile
     keeps the credit and the links, drops stats and the flower. */
  .f-stats, .f-flower { display: none; }
  
  .footer-item {
    font-size: 10px;
    margin-left: 5px;
  }
  
  .online-dot {
    width: 6px;
    height: 6px;
    margin-right: 3px;
  }
  
  /* Adjust layout on very small screens */
  @media (max-width: 480px) {
    .footer .flex {
      flex-direction: row;
      justify-content: flex-end;
      align-items: center;
      height: 100%;
    }
    
    .footer-item {
      font-size: 9px;
      margin-left: 3px;
    }
    
    .online-dot {
      width: 5px;
      height: 5px;
      margin-right: 2px;
    }
  }
}
</style>

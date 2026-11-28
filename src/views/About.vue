<template>
  <div class="about-page">
    <h2 class="about-title">{{ siteStore.title }}</h2>
    <p v-if="siteStore.config.subtitle" class="about-subtitle">{{ siteStore.config.subtitle }}</p>
    <div class="about-body">
      <p v-if="siteStore.config.about">{{ siteStore.config.about }}</p>
      <p v-else>{{ siteStore.config.description }}</p>
      <p class="about-meta">
        {{ albumCount }} albums · {{ trackCount }} tracks
      </p>
      <p v-if="siteStore.config.authorName" class="about-meta">
        crafted by
        <a v-if="siteStore.config.authorUrl" :href="siteStore.config.authorUrl" target="_blank">{{ siteStore.config.authorName }}</a>
        <span v-else>{{ siteStore.config.authorName }}</span>
      </p>
    </div>
    <router-link to="/" class="about-back">← back to the records</router-link>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useLibraryStore } from '../store/libraryStore'
import { useSiteStore } from '../store/siteStore'

const siteStore = useSiteStore()
const libraryStore = useLibraryStore()

const albumCount = computed(() => libraryStore.getAllAlbums.length)
const trackCount = computed(() =>
  libraryStore.getAllAlbums.reduce((n, a) => n + a.songs.length, 0),
)

onMounted(async () => {
  if (!libraryStore.isLoaded) await libraryStore.fetchLibrary()
})
</script>

<style scoped>
.about-page {
  max-width: 640px;
  margin: 0 auto;
  padding: 96px 24px 48px;
  color: #f3f3f3;
  text-align: center;
  font-family: 'Noto Serif SC', serif;
}
.about-title {
  font-size: 2rem;
  margin-bottom: 8px;
}
.about-subtitle {
  color: #aaa;
  margin-bottom: 24px;
}
.about-body p {
  line-height: 1.9;
  margin-bottom: 16px;
  white-space: pre-wrap;
}
.about-meta {
  color: #888;
  font-size: 0.9rem;
}
.about-meta a {
  color: #ddd;
}
.about-back {
  display: inline-block;
  margin-top: 24px;
  color: #bbb;
  text-decoration: none;
}
.about-back:hover {
  color: #fff;
}
</style>

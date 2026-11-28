import { defineStore } from 'pinia'
import { getSiteConfig, type SiteConfig } from '../config/site'

// Reactive view over the runtime site configuration loaded at startup
// (see src/config/site.ts and main.ts). Components read from here; the
// plain getSiteConfig() accessor serves non-component code (stores,
// services) that runs outside setup().
export const useSiteStore = defineStore('site', {
  state: (): { config: SiteConfig } => ({ config: getSiteConfig() }),
  getters: {
    title: (state) => state.config.title,
    mediaBaseUrl: (state) => state.config.mediaBaseUrl,
    statsApiUrl: (state) => state.config.statsApiUrl,
    hasStats: (state) => state.config.statsApiUrl !== '',
  },
  actions: {
    refresh() {
      this.config = getSiteConfig()
    },
  },
})

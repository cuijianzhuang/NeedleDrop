import { registerSW } from 'virtual:pwa-register'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import router from './router'
import './style.css'
import './assets/fonts/fonts.css'
import App from './App.vue'
import { updateCanonicalLink } from './utils/seo'
import { loadSiteConfig, applyUmami } from './config/site'
import { useSiteStore } from './store/siteStore'

registerSW({ immediate: true })

async function bootstrap() {
  // Runtime configuration first: /site.json decides title, media base,
  // stats and analytics for this deployment (see src/config/site.ts).
  const config = await loadSiteConfig()

  const app = createApp(App)
  const pinia = createPinia()

  app.use(pinia)
  app.use(router)

  useSiteStore(pinia).refresh()
  document.title = config.title
  applyUmami(config)

  // Initialize canonical link
  updateCanonicalLink(window.location.pathname)

  app.mount('#app')
}

void bootstrap()

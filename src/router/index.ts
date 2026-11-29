import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import AlbumBrowse from '../views/AlbumBrowse.vue'
import AlbumPlayer from '../views/AlbumPlayer.vue'
import About from '../views/About.vue'
import { useLibraryStore } from '../store/libraryStore'
import { updateCanonicalLink } from '../utils/seo'

async function ensureLibrary() {
  const libraryStore = useLibraryStore()
  if (!libraryStore.isLoaded) {
    await libraryStore.fetchLibrary()
  }
}

const routes: Readonly<RouteRecordRaw[]> = [
  {
    // Home is the Cover Flow browser (DESIGN.md §5.1).
    path: '/',
    name: 'AlbumBrowse',
    component: AlbumBrowse,
    beforeEnter: async (_to, _from, next) => {
      await ensureLibrary()
      next()
    }
  },
  {
    // Shareable per-album player page.
    path: '/album/:albumId',
    name: 'AlbumPlayer',
    component: AlbumPlayer,
    props: true,
    beforeEnter: async (_to, _from, next) => {
      await ensureLibrary()
      next()
    }
  },
  {
    // Player for whatever was playing last (or the first album).
    path: '/playing',
    name: 'NowPlaying',
    component: AlbumPlayer,
    beforeEnter: async (_to, _from, next) => {
      await ensureLibrary()
      next()
    }
  },
  {
    // Legacy browse URL from the original Vinyl-Vue routes.
    path: '/tower',
    redirect: '/?view=grid'
  },
  {
    path: '/about',
    name: 'About',
    component: About
  },
  {
    // NetEase search & play (Worker-proxied; see neteaseService).
    path: '/netease',
    name: 'NeteaseSearch',
    component: () => import('../views/NeteaseSearch.vue')
  },
  {
    // Admin console (ADMIN.md A3). Lazy-loaded, not linked from the
    // public navigation, and kept out of the index via robots meta.
    path: '/admin',
    name: 'Admin',
    component: () => import('../views/Admin.vue')
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/'
  }
]

const router = createRouter({
  history: createWebHistory(),
  routes
})

// Add a global before-guard to update the canonical tag
router.beforeEach((to, _from, next) => {
  // Update the canonical link on route change
  updateCanonicalLink(to.path)
  next()
})

export default router

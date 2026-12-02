import type { RouteRecordRaw } from 'vue-router'
import AlbumBrowse from '../views/AlbumBrowse.vue'
import AlbumPlayer from '../views/AlbumPlayer.vue'
import TogetherHome from '../views/TogetherHome.vue'
import TogetherRoom from '../views/TogetherRoom.vue'
import About from '../views/About.vue'
import { useLibraryStore } from '../store/libraryStore'

async function ensureLibrary() {
  const libraryStore = useLibraryStore()
  if (!libraryStore.isLoaded) {
    await libraryStore.fetchLibrary()
  }
}

export const routes: Readonly<RouteRecordRaw[]> = [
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
    // Listen Together: landing (create / join / recent rooms).
    path: '/together',
    name: 'TogetherHome',
    component: TogetherHome
  },
  {
    // A room link lands on the player with the room joined; the
    // room engine drives the ordinary player from there.
    path: '/together/:code',
    name: 'TogetherRoom',
    component: TogetherRoom,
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
    // Real server endpoints are not client routes. Reaching one here
    // means the request was answered by the SPA instead of the Worker
    // (service worker or hosting fallback). The old catch-all sent it
    // to '/', which silently swallowed the request — and dropped
    // ?gh_error= on the GitHub login bounce, which is how a failed
    // sign-in turned into "jumped to the homepage, no message".
    // Route those to /admin so its login screen can surface the error.
    path: '/api/:pathMatch(.*)*',
    redirect: (to) => ({ path: '/admin', query: to.query })
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/'
  }
]


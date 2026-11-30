import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    vue(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'NeedleDrop',
        short_name: 'NeedleDrop',
        description: 'No music, no life.',
        lang: 'zh-CN',
        theme_color: '#000000',
        background_color: '#000000',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Take over as soon as a new worker is installed, and drop the
        // caches previous versions created. Without cleanupOutdatedCaches
        // a stale runtime cache survives upgrades — that is how a single
        // failed request stayed cached as a 5xx and kept being replayed
        // long after the bug that produced it was fixed.
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        globPatterns: ['**/*.{js,css,html,svg,woff2,png}'],
        // The two self-hosted Noto Serif SC faces (GB2312 subsets,
        // ~1.4 MB each) stay out of the precache; they runtime-cache
        // on first use instead (rule below).
        globIgnores: ['**/fonts/NotoSerifSC-*.woff2'],
        navigateFallback: '/index.html',
        // /api/* must never be answered with the app shell: the
        // GitHub login button and the OAuth callback are top-level
        // navigations to /api/admin/github/*, and the fallback was
        // swallowing them — the browser landed on the homepage and
        // the request never reached the Worker (no audit row, no
        // pending state). API paths are endpoints, never SPA routes.
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            // Auth/admin endpoints must never touch the cache. These
            // are state-changing or session-bearing and several answer
            // with a 302 (GitHub OAuth login + callback); a cached
            // redirect gets replayed on the next login attempt and the
            // browser bounces straight back with a stale response, so
            // the user lands on the homepage and never signs in.
            urlPattern: ({ url }) =>
              url.pathname.startsWith('/api/admin/') || url.pathname.startsWith('/api/auth/'),
            handler: 'NetworkOnly',
          },
          {
            // Live config/library endpoints: fresh first, cache as
            // the offline fallback. GET only — POST/PUT/DELETE fall
            // through to the network untouched.
            urlPattern: ({ url, request }) =>
              url.pathname.startsWith('/api/') && request.method === 'GET',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'needledrop-api',
              // Never cache redirects: only genuine 200s are worth
              // holding for offline use.
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 32, maxAgeSeconds: 86400 },
            },
          },
          {
            urlPattern: /\.woff2$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'needledrop-fonts',
              expiration: { maxEntries: 12, maxAgeSeconds: 2592000 },
            },
          },
          {
            // Covers and other images (incl. the R2 media origin).
            urlPattern: /\.(?:png|jpe?g|webp|avif|gif)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'needledrop-images',
              expiration: { maxEntries: 200, maxAgeSeconds: 2592000 },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  }
})

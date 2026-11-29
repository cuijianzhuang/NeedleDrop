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
        globPatterns: ['**/*.{js,css,html,svg,woff2,png}'],
        // The two self-hosted Noto Serif SC faces are ~6 MB each —
        // far over the precache limit and pointless to precache;
        // they runtime-cache on first use instead (rule below).
        globIgnores: ['**/fonts/NotoSerifSC-*.woff2'],
        navigateFallback: '/index.html',
        runtimeCaching: [
          {
            // Live config/library endpoints: fresh first, cache as
            // the offline fallback.
            urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'needledrop-api',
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

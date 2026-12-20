import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'Winter Relief Dispatch',
        short_name: 'Winter Relief',
        description: 'Report someone sleeping out in the cold.',
        theme_color: '#7f1d1d',
        background_color: '#fff7ed',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        // Staff-only coordinator chunk (map) and large background artwork are not precached on citizens' phones.
        globIgnores: ['**/Coordinator-*', '**/assets/app-bg.png'],
        navigateFallback: '/index.html',
        // Never cache API responses (authenticated or not): no runtimeCaching entries on purpose.
        runtimeCaching: [],
        maximumFileSizeToCacheInBytes: 600 * 1024,
      },
    }),
  ],
  server: { port: 5173, host: '127.0.0.1' },
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'cashier-gold-logo.png',
        'apple-touch-icon.png',
        'pwa-192x192.png',
        'pwa-512x512.png',
        'pwa-maskable-512x512.png',
      ],
      manifest: {
        id: '/',
        name: 'Cashier Gold',
        short_name: 'Cashier Gold',
        description:
          'Cashier Gold multi-branch POS owner & admin dashboard with branch sync, inventory, purchases, returns, expenses, shifts, reports, and user management.',
        theme_color: '#0d1219',
        background_color: '#0d1219',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
        navigateFallbackDenylist: [/^\/api\//, /^\/health$/],
      },
      devOptions: {
        enabled: true,
        type: 'module',
      },
    }),
  ],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: false,
  },
  build: {
    rollupOptions: {
      output: {
        // Split the previously single ~850KB bundle so the browser can cache the
        // rarely-changing vendor code separately from app code that changes on every
        // release, and so first paint doesn't have to wait on code the app may not even
        // use on first load (eg. the capacitor native bridge only matters on
        // Android/iOS, never in the plain web/PWA build).
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-icons': ['lucide-react'],
          'vendor-capacitor': ['@capacitor/core'],
        },
      },
    },
  },
});

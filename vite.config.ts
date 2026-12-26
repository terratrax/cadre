import { execSync } from 'node:child_process';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

function resolveBuildSha(): string {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim() || 'dev';
  } catch {
    return 'dev';
  }
}

const isNativeBuild = process.env.CADRE_NATIVE === '1';

export default defineConfig({
  define: {
    __CADRE_BUILD_SHA__: JSON.stringify(resolveBuildSha()),
  },
  plugins: [
    react(),
    tailwindcss(),
    ...(isNativeBuild
      ? []
      : [
          VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'favicon.ico',
        'icon.svg',
        'apple-touch-icon.png',
        'pwa-192x192.png',
        'pwa-512x512.png',
        'pwa-maskable-512x512.png',
      ],
      manifest: {
        id: '/',
        name: 'Cadre Studio Camera',
        short_name: 'Cadre',
        description:
          'Camera-only DIY photoshoot companion with QR shoot loading and real-time pose and facial expression direction.',
        theme_color: '#0A0A0A',
        background_color: '#0A0A0A',
        display: 'standalone',
        start_url: '/app',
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
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2,wasm,task}'],
        globIgnores: [
          '.well-known/**',
          'samples/**',
          'audio/**',
          'marketing/**',
          '**/vision_wasm_module_internal.*',
          'assets/LandingPage-*.js',
          'assets/StudiosPage-*.js',
          'assets/PrivacyPage-*.js',
          'assets/SupportPage-*.js',
          'assets/SiteLayout-*.js',
          'assets/qrSvg-*.js',
          'assets/*-vietnamese-*.woff2',
          'assets/*-cyrillic*.woff2',
        ],
        maximumFileSizeToCacheInBytes: 15 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/samples/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'cadre-samples-v1',
              expiration: {
                maxEntries: 16,
                maxAgeSeconds: 2592000,
              },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && url.pathname.startsWith('/audio/director/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'cadre-voice-v2',
              expiration: {
                maxEntries: 512,
                maxAgeSeconds: 2592000,
              },
            },
          },
        ],
      },
      devOptions: {
        enabled: true,
        type: 'module',
      },
    }),
        ]),
  ],
  resolve: {
    alias: {
      '@': import.meta.dirname,
    },
  },
  server: {
    allowedHosts: ['.ts.net'],
  },
  preview: {
    allowedHosts: ['.ts.net'],
  },
});

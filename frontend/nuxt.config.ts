const appleLaunchScreens = [
  { href: '/splash/launch-750x1334.png', width: 375, height: 667, ratio: 2 },
  { href: '/splash/launch-828x1792.png', width: 414, height: 896, ratio: 2 },
  { href: '/splash/launch-1125x2436.png', width: 375, height: 812, ratio: 3 },
  { href: '/splash/launch-1170x2532.png', width: 390, height: 844, ratio: 3 },
  { href: '/splash/launch-1179x2556.png', width: 393, height: 852, ratio: 3 },
  { href: '/splash/launch-1206x2622.png', width: 402, height: 874, ratio: 3 },
  { href: '/splash/launch-1260x2736.png', width: 420, height: 912, ratio: 3 },
  { href: '/splash/launch-1284x2778.png', width: 428, height: 926, ratio: 3 },
  { href: '/splash/launch-1290x2796.png', width: 430, height: 932, ratio: 3 },
  { href: '/splash/launch-1320x2868.png', width: 440, height: 956, ratio: 3 },
  { href: '/splash/launch-1668x2388.png', width: 834, height: 1194, ratio: 2 },
  { href: '/splash/launch-2048x2732.png', width: 1024, height: 1366, ratio: 2 },
  { href: '/splash/launch-2064x2752.png', width: 1032, height: 1376, ratio: 2 },
] as const

const nativeBuild = process.env.NUXT_PUBLIC_NATIVE_BUILD === 'true'
const defaultDevicePairingOrigins = JSON.stringify([
  'https://chat.yoowee.ru',
  'https://chat.yoowee.com.de',
  'https://app.yvchat.local',
  'capacitor://app.yvchat.local',
])

export default defineNuxtConfig({
  compatibilityDate: '2026-08-11',
  ssr: false,
  devtools: { enabled: false },
  modules: ['@nuxt/eslint', ...(nativeBuild ? [] : ['@vite-pwa/nuxt'])],
  css: ['~/assets/main.css'],
  runtimeConfig: {
    public: {
      // `/` is prerendered into the PWA shell, so this value must exist at image
      // build time. Runtime-only container env cannot rewrite generated HTML.
      devicePairingOrigins: process.env.NUXT_PUBLIC_DEVICE_PAIRING_ORIGINS
        || defaultDevicePairingOrigins,
      apiOrigin: '',
      nativeBuild: false,
    },
  },
  app: {
    head: {
      title: 'yv-chat',
      meta: [
        {
          name: 'viewport',
          content: 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content',
        },
        { name: 'application-name', content: 'yv-chat' },
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-title', content: 'yv-chat' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
        { name: 'format-detection', content: 'telephone=no' },
        { id: 'yv-theme-color', name: 'theme-color', content: '#0a0b10' },
        { name: 'theme-color', content: '#0a0b10', media: '(prefers-color-scheme: dark)' },
        { name: 'theme-color', content: '#f4f2fb', media: '(prefers-color-scheme: light)' },
      ],
      link: [
        { rel: 'manifest', href: '/manifest.webmanifest' },
        { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/icons/favicon-32.png' },
        { rel: 'apple-touch-icon', sizes: '152x152', href: '/icons/apple-touch-icon-152.png' },
        { rel: 'apple-touch-icon', sizes: '167x167', href: '/icons/apple-touch-icon-167.png' },
        { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
        ...appleLaunchScreens.map(screen => ({
          rel: 'apple-touch-startup-image' as const,
          href: screen.href,
          media: `(device-width: ${screen.width}px) and (device-height: ${screen.height}px) and (-webkit-device-pixel-ratio: ${screen.ratio}) and (orientation: portrait)`,
        })),
      ],
    },
  },
  typescript: {
    strict: true,
    typeCheck: true,
  },
  nitro: {
    prerender: {
      routes: ['/'],
    },
  },
  routeRules: {
    '/**': {
      headers: {
        'cache-control': 'no-cache, no-store, must-revalidate',
      },
    },
    '/_nuxt/**': {
      headers: {
        'cache-control': 'public, max-age=31536000, immutable',
      },
    },
  },
  pwa: {
    registerType: 'prompt',
    manifest: {
      id: '/',
      name: 'yv-chat',
      short_name: 'yv-chat',
      description: 'Приватный мессенджер для доверенного круга',
      lang: 'ru',
      dir: 'ltr',
      start_url: '/',
      scope: '/',
      theme_color: '#0a0b10',
      background_color: '#07111f',
      display: 'standalone',
      orientation: 'any',
      categories: ['social', 'communication'],
      // Handled by public/sw-share.js on the device; iOS has no share target for PWAs.
      share_target: {
        action: '/share-target',
        method: 'POST',
        enctype: 'multipart/form-data',
        params: {
          title: 'title',
          text: 'text',
          url: 'url',
          files: [{ name: 'files', accept: ['*/*'] }],
        },
      },
      shortcuts: [
        { name: 'Чаты', url: '/chat', icons: [{ src: '/icons/icon-v3-any-192.png', sizes: '192x192', type: 'image/png' }] },
        { name: 'Комнаты для звонков', short_name: 'Комнаты', url: '/rooms', icons: [{ src: '/icons/icon-v3-any-192.png', sizes: '192x192', type: 'image/png' }] },
      ],
      // Shown in the install dialog of Chrome and Edge.
      screenshots: [
        { src: '/screenshots/chat-wide.png', sizes: '1280x800', type: 'image/png', form_factor: 'wide', label: 'Чаты на компьютере' },
        { src: '/screenshots/rooms-wide.png', sizes: '1280x800', type: 'image/png', form_factor: 'wide', label: 'Комнаты для звонков' },
        { src: '/screenshots/chat-narrow.png', sizes: '780x1688', type: 'image/png', form_factor: 'narrow', label: 'Чат на телефоне' },
        { src: '/screenshots/rooms-narrow.png', sizes: '780x1688', type: 'image/png', form_factor: 'narrow', label: 'Комнаты на телефоне' },
      ],
      icons: [
        { src: '/icons/icon-v3-any-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icons/icon-v3-any-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/icons/icon-v3-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
        { src: '/icons/icon-v3-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    },
    workbox: {
      importScripts: ['/sw-push.js', '/sw-share.js'],
      navigateFallback: '/',
      maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
      globPatterns: ['**/*.{css,html,ico,js,png,svg,wasm,webmanifest}'],
      globIgnores: [
        'splash/**/*.png',
        'screenshots/**/*.png',
        'icons/icon-v2-*.png',
        'crypto/v1/**/*',
        'crypto/v2/**/*',
        'crypto/v3/**/*',
        'crypto/v4/**/*',
        'crypto/v5/**/*',
        // Earlier bindings stay served for already-open Workers (rolling
        // compatibility) but only the current /crypto/v11/ binding is precached.
        'crypto/v6/**/*',
        'crypto/v7/**/*',
        'crypto/v8/**/*',
        'crypto/v9/**/*',
        'crypto/v10/**/*',
      ],
    },
  },
})

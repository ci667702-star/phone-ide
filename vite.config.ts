import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const CSP =
  "default-src 'self'; connect-src 'self' https://api.github.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'"

// 개발 서버는 인라인 스크립트와 웹소켓을 쓰므로 빌드에만 넣는다
const csp: Plugin = {
  name: 'csp',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
  ],
}

export default defineConfig({
  // 어느 HTTPS 호스트의 어느 폴더에 올려도 돌게 상대 경로로 만든다
  base: './',
  plugins: [
    react(),
    csp,
    VitePWA({
      // 편집 중에 저절로 새로고침되지 않게, 새 버전은 물어보고 바꾼다
      registerType: 'prompt',
      manifest: {
        name: '폰 IDE',
        short_name: '폰 IDE',
        lang: 'ko',
        display: 'standalone',
        start_url: './',
        scope: './',
        theme_color: '#F6F8F9',
        background_color: '#F6F8F9',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      // 앱 파일만 미리 담는다. runtimeCaching이 없어 api.github.com 응답은 캐시되지 않는다
      includeManifestIcons: false,
      workbox: { globPatterns: ['**/*.{js,css,html,svg,png}'] },
    }),
  ],
  test: {
    environment: 'jsdom',
    // globals를 켜야 @testing-library/react가 테스트마다 스스로 cleanup한다
    globals: true,
    setupFiles: './src/test-setup.ts',
  },
})

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    // globals를 켜야 @testing-library/react가 테스트마다 스스로 cleanup한다
    globals: true,
    setupFiles: './src/test-setup.ts',
  },
})

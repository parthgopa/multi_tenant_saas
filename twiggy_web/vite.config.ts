/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8010',
      '/ws/genie': {
        target: 'ws://127.0.0.1:8012',
        ws: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:8010',
        ws: true,
      },
      '/mcp': 'http://127.0.0.1:8011',
      '/partner/mcp': 'http://127.0.0.1:8011',
      '/agent': {
        target: 'http://127.0.0.1:8012',
        ws: true,
        rewrite: (path) => path.replace(/^\/agent/, ''),
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
  },
})

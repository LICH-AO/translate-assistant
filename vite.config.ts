import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'
import { fileURLToPath, URL } from 'node:url'

const rootDir = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  plugins: [react()],
  root: resolve(rootDir, 'src/renderer'),
  base: './',
  resolve: {
    alias: {
      '@renderer': resolve(rootDir, 'src/renderer/src'),
    },
  },
  build: {
    outDir: resolve(rootDir, 'out/renderer'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(rootDir, 'src/renderer/index.html'),
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
  },
})

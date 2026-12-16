import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  plugins: [
    react(),
    tailwindcss(),
  ],
  worker: { format: 'es' },
  build: {
    target: ['safari16', 'chrome111'],
    outDir: resolve(__dirname, 'dist/tauri'),
    emptyOutDir: true,
  },
})

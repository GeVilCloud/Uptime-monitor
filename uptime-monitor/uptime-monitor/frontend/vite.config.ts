import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: {
    // Запросы к /api уходят на локальный FastAPI, поэтому CORS не нужен
    proxy: { '/api': 'http://localhost:8000' },
  },
})

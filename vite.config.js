import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '')
  const rawBase = env.VITE_BASE_PATH || '/'
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`

  return {
    base,
    plugins: [react()],
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined
            if (id.includes('react-dom') || id.includes('/react/')) return 'vendor-react'
            if (id.includes('socket.io-client') || id.includes('engine.io-client')) return 'vendor-socket'
            if (id.includes('lucide-react')) return 'vendor-icons'
            if (id.includes('qrcode.react')) return 'vendor-qr'
            return undefined
          },
        },
      },
    },
    server: {
      allowedHosts: true,
      cors: true,
      hmr: false,
    },
    preview: {
      allowedHosts: true,
      cors: true,
    },
  }
})

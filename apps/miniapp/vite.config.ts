import { defineConfig, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const apiProxy = process.env.RAYL_API_PROXY ?? 'http://127.0.0.1:3000'

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  server: {
    fs: { allow: [searchForWorkspaceRoot(process.cwd())] },
    proxy: mode === 'api' && apiProxy ? { '/api': apiProxy } : undefined,
  },
}))

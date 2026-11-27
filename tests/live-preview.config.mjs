import { readFileSync } from 'node:fs'

const { hostname, port } = new URL(process.env.RAYL_LIVE_ORIGIN)

export default {
  preview: {
    host: hostname,
    port: Number(port),
    strictPort: true,
    https: {
      key: readFileSync(process.env.RAYL_LIVE_TLS_KEY),
      cert: readFileSync(process.env.RAYL_LIVE_TLS_CERT),
    },
    proxy: { '/api': process.env.RAYL_LIVE_API_URL },
  },
}

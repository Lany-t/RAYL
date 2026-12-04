import { systemMonitor } from './internal/system.js'
import { sql } from 'drizzle-orm'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import Fastify from 'fastify'
import type { ApiErrorCode } from '@rayl/shared'
import { authRoutes } from './auth/routes.js'
import type { AuthOptions } from './auth/routes.js'
import { ApiError } from './errors.js'

const requestErrors = new Map<number, ApiErrorCode>([
  [400, 'bad_request'],
  [413, 'body_too_large'],
  [415, 'unsupported_media_type'],
  [429, 'rate_limited'],
])

export function createApp(options: AuthOptions & { trustedProxy?: string }) {
  const app = Fastify({ bodyLimit: 16 * 1024, trustProxy: options.trustedProxy ?? false })
  const monitor = systemMonitor()
  app.addHook('onRequest', async (_request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff')
  })
  if (options.db) {
    const db = options.db
    app.get('/api/health', async (_request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const ok = await db.execute(sql`SELECT 1`).then(() => true, () => false)
      return reply.code(ok ? 200 : 503).send({ ok })
    })
  }
  app.addHook('onResponse', async (_req, reply) => { if (reply.statusCode >= 500) monitor.recordError() })
  app.register(cookie)
  app.register(rateLimit, { global: false })
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ code: 'not_found' }))
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) return reply.code(error.status).send({ code: error.code })
    const status = (error as { statusCode?: number }).statusCode ?? 500
    const code = requestErrors.get(status)
    if (code) return reply.code(status).send({ code })
    console.error('API request failed', request.id)
    return reply.code(500).send({ code: 'internal_error' })
  })
  app.register(authRoutes, { ...options, monitor, prefix: '/api' })
  return app
}

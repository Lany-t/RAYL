import { operationRoutes } from '../internal/routes.js'
import type { systemMonitor } from '../internal/system.js'
import type { Database } from '@rayl/database'
import { insightsRoutes } from '../insights/routes.js'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { adminAccessSchema, csrfTokenSchema, sessionSchema, telegramExchangeSchema } from '@rayl/shared'
import type { UserRole } from '@rayl/shared'
import { ApiError } from '../errors.js'
import { adminRoutes } from '../admin/routes.js'
import type { AdminOptions } from '../admin/routes.js'
import { applicationRoutes } from '../applications/routes.js'
import type { ApplicationsOptions } from '../applications/routes.js'
import { catalogRoutes } from '../catalog/routes.js'
import type { CatalogOptions } from '../catalog/routes.js'
import type { SessionStore } from './store.js'
import { telegramVerifier } from './telegram.js'
import { wantedRoutes } from '../wanted/routes.js'
import type { WantedStore } from '../wanted/store.js'

const sessionCookie = '__Host-rayl_session'
const sessionSeconds = 30 * 60
const cookieOptions = { path: '/', secure: true, httpOnly: true, sameSite: 'none', partitioned: true } as const

export type AuthOptions = {
  db?: Database
  telegramApp?: string
  monitor?: ReturnType<typeof systemMonitor>
  store: SessionStore
  botToken: string
  origin: string
  now?: () => Date
  catalogOptions?: CatalogOptions
  applicationsOptions?: ApplicationsOptions
  adminOptions?: AdminOptions
  wanted?: WantedStore
}

function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

function csrfToken(token: string) {
  return createHmac('sha256', token).update('rayl:csrf:v1').digest('hex')
}

export async function authRoutes(app: FastifyInstance, options: AuthOptions) {
  const { store, origin } = options
  const now = options.now ?? (() => new Date())
  const verifyTelegram = telegramVerifier(options.botToken)

  function requireOrigin(request: FastifyRequest) {
    if (request.headers.origin !== origin) throw new ApiError(403, 'forbidden')
  }

  async function findSession(request: FastifyRequest) {
    const token = request.cookies[sessionCookie]
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null
    const tokenHash = hashToken(token)
    const identity = await store.find(tokenHash, now())
    return identity ? { identity, tokenHash, csrf: csrfToken(token) } : null
  }

  async function requireSession(request: FastifyRequest, role?: UserRole) {
    const session = await findSession(request)
    if (!session) throw new ApiError(401, 'unauthorized')
    if (role && !session.identity.roles.includes(role) && !(role === 'moderator' && session.identity.roles.includes('admin'))) throw new ApiError(403, 'forbidden')
    return session
  }

  async function requireMutation(request: FastifyRequest, role?: UserRole) {
    const session = await requireSession(request, role)
    const supplied = csrfTokenSchema.safeParse(request.headers['x-csrf-token'])
    if (!supplied.success || !timingSafeEqual(Buffer.from(session.csrf, 'hex'), Buffer.from(supplied.data, 'hex'))) {
      throw new ApiError(403, 'forbidden')
    }
    return session
  }

  async function roleUser(request: FastifyRequest, role: UserRole, mutation = false) {
    return (await (mutation ? requireMutation(request, role) : requireSession(request, role))).identity.user.id
  }

  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(request.method)
    if (!readOnly || request.headers.origin !== undefined) requireOrigin(request)
  })

  app.post('/auth/telegram', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const contentType = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase()
    if (contentType !== 'application/json') throw new ApiError(415, 'unsupported_media_type')
    const body = telegramExchangeSchema.safeParse(request.body)
    if (!body.success) throw new ApiError(400, 'bad_request')

    const issuedAt = now()
    const telegramUser = verifyTelegram(body.data.initData, issuedAt)
    if (!telegramUser) throw new ApiError(401, 'invalid_init_data')

    const token = randomBytes(32).toString('base64url')
    const identity = await store.start({
      ...telegramUser,
      tokenHash: hashToken(token),
      now: issuedAt,
      expiresAt: new Date(issuedAt.getTime() + sessionSeconds * 1000),
    })
    if (identity === 'forbidden') throw new ApiError(403, 'forbidden')
    if (!identity) {
      const existing = await findSession(request)
      if (existing?.identity.user.telegramId !== telegramUser.telegramId.toString()) {
        throw new ApiError(409, 'init_data_used')
      }
      return sessionSchema.parse({ ...existing.identity, csrfToken: existing.csrf })
    }

    const session = sessionSchema.parse({ ...identity, csrfToken: csrfToken(token) })
    return reply.code(201).setCookie(sessionCookie, token, { ...cookieOptions, maxAge: sessionSeconds }).send(session)
  })

  app.get('/auth/session', async (request) => {
    const { identity, csrf } = await requireSession(request)
    return sessionSchema.parse({ ...identity, csrfToken: csrf })
  })

  app.post('/auth/logout', async (request, reply) => {
    const { tokenHash } = await requireMutation(request)
    await store.revoke(tokenHash, now())
    return reply.clearCookie(sessionCookie, cookieOptions).code(204).send()
  })

  app.get('/admin/access', async (request) => {
    await requireSession(request, 'admin')
    return adminAccessSchema.parse({ role: 'admin' })
  })

  if (options.db && options.monitor) {
    app.register(operationRoutes, { db: options.db, monitor: options.monitor, mediaDir: options.catalogOptions?.publicMediaDir,
      botToken: options.botToken, access: async (request, roles, mutation) => {
        const { identity } = mutation ? await requireMutation(request) : await requireSession(request)
        const role = roles.find(role => identity.roles.includes(role))
        if (!role) throw new ApiError(403, 'forbidden')
        return { id: identity.user.id, role, requestId: request.id }
      },
    })
    app.register(insightsRoutes, { db: options.db, user: roleUser, telegramApp: options.telegramApp })
  }
  if (options.catalogOptions) {
    app.register(catalogRoutes, {
      ...options.catalogOptions,
      sessionUser: async (request: FastifyRequest) => (await requireSession(request)).identity.user.id,
      mutationUser: async (request: FastifyRequest) => (await requireMutation(request)).identity.user.id,
      optionalUser: async (request: FastifyRequest) => (await findSession(request))?.identity.user.id,
    })
  }
  if (options.applicationsOptions) {
    app.register(applicationRoutes, { ...options.applicationsOptions, user: roleUser })
  }
  if (options.adminOptions) {
    app.register(adminRoutes, { ...options.adminOptions, user: roleUser })
  }
  if (options.wanted) app.register(wantedRoutes, { wanted: options.wanted, user: roleUser })
}

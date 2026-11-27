import {
  applicationIdSchema, applicationMediaParamsSchema, applicationSchema, applicationsSchema, availabilityCommandSchema,
  createApplicationSchema, photoLimits, reviewDecisionSchema, saveDraftSchema, sellerProfileEditSchema,
  uploadQuerySchema, versionSchema, videoLimits,
} from '@rayl/shared'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { z } from 'zod'
import { ApiError } from '../errors.js'
import { sendMedia } from '../media-response.js'
import { applicationMediaTypes } from './media.js'
import type { ApplicationsStore } from './store.js'

export type ApplicationsOptions = { applications: ApplicationsStore }
type RouteOptions = ApplicationsOptions & {
  user: (request: FastifyRequest, role: 'seller' | 'expert', mutation?: boolean) => Promise<string>
}

function validate<T>(schema: z.ZodType<T>, data: unknown, status: 400 | 404 = 400): T {
  const result = schema.safeParse(data)
  if (!result.success) throw new ApiError(status, status === 400 ? 'bad_request' : 'not_found')
  return result.data
}

const photoRate = { config: { rateLimit: { max: 24, timeWindow: '1 minute' } } }
const reviewRate = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }

export async function applicationRoutes(app: FastifyInstance, { applications, user }: RouteOptions) {
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) =>
    done(null, body))

  async function actor(request: FastifyRequest, role: 'seller' | 'expert') {
    return { id: await user(request, role, true), requestId: request.id }
  }
  const uploaders = new WeakMap<FastifyRequest, Awaited<ReturnType<typeof actor>>>()

  async function authorizeUpload(request: FastifyRequest) {
    uploaders.set(request, await actor(request, 'seller'))
  }

  app.get('/seller/profile', async (request) => applications.sellerProfile(await user(request, 'seller')))
  app.put('/seller/profile', reviewRate, async (request) => {
    const ownerId = await user(request, 'seller', true)
    return sellerProfileEditSchema.parse(await applications.updateSellerProfile(ownerId, validate(sellerProfileEditSchema, request.body)))
  })

  app.get('/applications', async (request) => applicationsSchema.parse(
    await applications.sellerList(await user(request, 'seller')),
  ))
  app.post('/applications', async (request, reply) => {
    const seller = await actor(request, 'seller')
    const { id } = validate(createApplicationSchema, request.body)
    return reply.code(201).send(applicationSchema.parse(await applications.create(id, seller)))
  })
  app.get('/applications/:id', async (request) => {
    const seller = await user(request, 'seller')
    const { id } = validate(applicationIdSchema, request.params, 404)
    return applicationSchema.parse(await applications.sellerDetail(id, seller))
  })
  app.put('/applications/:id', async (request) => {
    const seller = await actor(request, 'seller')
    const { id } = validate(applicationIdSchema, request.params, 404)
    const { version, fields } = validate(saveDraftSchema, request.body)
    return applicationSchema.parse(await applications.save(id, version, seller, fields))
  })

  app.post('/applications/:id/duplicate', reviewRate, async (request, reply) => {
    const seller = await actor(request, 'seller')
    const { id } = validate(applicationIdSchema, request.params, 404)
    const { id: copy } = validate(createApplicationSchema, request.body)
    return reply.code(201).send(applicationSchema.parse(await applications.duplicate(id, copy, seller)))
  })

  app.post('/applications/:id/availability', reviewRate, async (request) => {
    const seller = await actor(request, 'seller')
    const { id } = validate(applicationIdSchema, request.params, 404)
    const { version, availability } = validate(availabilityCommandSchema, request.body)
    return applicationSchema.parse(await applications.availability(id, version, availability, seller))
  })

  for (const command of ['submit', 'revise', 'publish', 'withdraw'] as const) {
    app.post('/applications/:id/' + command, async (request) => {
      const seller = await actor(request, 'seller')
      const { id } = validate(applicationIdSchema, request.params, 404)
      const { version } = validate(versionSchema, request.body)
      return applicationSchema.parse(await applications[command](id, version, seller))
    })
  }

  app.post('/applications/:id/photos', {
    ...photoRate, bodyLimit: photoLimits.bytes, onRequest: authorizeUpload,
  }, async (request) => {
    const seller = uploaders.get(request)!
    const { id } = validate(applicationIdSchema, request.params, 404)
    const { version } = validate(uploadQuerySchema, request.query)
    if (!Buffer.isBuffer(request.body)) throw new ApiError(415, 'unsupported_media_type')
    return applicationSchema.parse(await applications.upload(id, version, seller, request.body))
  })
  app.post('/applications/:id/video', {
    config: { rateLimit: { max: 6, timeWindow: '1 minute' } },
    bodyLimit: videoLimits.bytes,
    onRequest: authorizeUpload,
  }, async (request) => {
    const seller = uploaders.get(request)!
    const { id } = validate(applicationIdSchema, request.params, 404)
    const { version } = validate(uploadQuerySchema, request.query)
    if (!Buffer.isBuffer(request.body)) throw new ApiError(415, 'unsupported_media_type')
    return applicationSchema.parse(await applications.uploadVideo(id, version, seller, request.body))
  })

  app.get('/reviews', async (request) => applicationsSchema.parse(
    await applications.expertList(await user(request, 'expert')),
  ))
  app.get('/reviews/:id', async (request) => {
    const expert = await user(request, 'expert')
    const { id } = validate(applicationIdSchema, request.params, 404)
    return applicationSchema.parse(await applications.expertDetail(id, expert))
  })
  app.post('/reviews/:id/claim', reviewRate, async (request) => {
    const expert = await actor(request, 'expert')
    const { id } = validate(applicationIdSchema, request.params, 404)
    const { version } = validate(versionSchema, request.body)
    return applicationSchema.parse(await applications.claim(id, version, expert))
  })
  app.post('/reviews/:id/decision', reviewRate, async (request) => {
    const expert = await actor(request, 'expert')
    const { id } = validate(applicationIdSchema, request.params, 404)
    const decision = validate(reviewDecisionSchema, request.body)
    return applicationSchema.parse(await applications.decide(id, expert, decision))
  })

  for (const [purpose, path] of [['photo', 'photos'], ['video', 'video']] as const) {
    app.delete(`/applications/:id/${path}/:assetId`, async (request) => {
      const seller = await actor(request, 'seller')
      const { id, assetId } = validate(applicationMediaParamsSchema, request.params, 404)
      const { version } = validate(versionSchema, request.body)
      return applicationSchema.parse(await applications.removeMedia(id, version, seller, assetId, purpose))
    })
    for (const [role, prefix, read] of [
      ['seller', 'applications', applications.sellerMedia], ['expert', 'reviews', applications.expertMedia],
    ] as const) {
      app.get(`/${prefix}/:id/${path}/:assetId`, async (request, reply) => {
        const viewer = await user(request, role)
        const { id, assetId } = validate(applicationMediaParamsSchema, request.params, 404)
        const bytes = await read(id, assetId, viewer, purpose)
        return sendMedia(request, reply.header('Cross-Origin-Resource-Policy', 'same-origin'), applicationMediaTypes[purpose], bytes)
      })
    }
  }
}

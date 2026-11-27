import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  catalogIdSchema, paginationQuerySchema, wantedCreateSchema, wantedDetailSchema, wantedModerationQuerySchema,
  wantedModerationSchema, wantedOfferSchema, wantedPageSchema, wantedSchema,
} from '@rayl/shared'
import type { z } from 'zod'
import { ApiError } from '../errors.js'
import type { WantedStore } from './store.js'

type Role = 'buyer' | 'seller' | 'moderator'
type Options = {
  wanted: WantedStore
  user: (request: FastifyRequest, role: Role, mutation?: boolean) => Promise<string>
}
const rate = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }

function parse<T>(schema: z.ZodType<T>, data: unknown, status: 400 | 404 = 400) {
  const result = schema.safeParse(data)
  if (!result.success) throw new ApiError(status, status === 404 ? 'not_found' : 'bad_request')
  return result.data
}

export async function wantedRoutes(app: FastifyInstance, { wanted, user }: Options) {
  const id = (request: FastifyRequest) => parse(catalogIdSchema, request.params, 404).id
  const actor = async (request: FastifyRequest, role: Role) =>
    ({ id: await user(request, role, true), requestId: request.id })

  app.get('/wanted', async (request) =>
    wantedPageSchema.parse(await wanted.board(parse(paginationQuerySchema, request.query))))
  app.get('/wanted/:id', async (request) => wantedSchema.parse(await wanted.getPublic(id(request))))
  app.get('/wanted/mine', async (request) =>
    wantedPageSchema.parse(await wanted.mine(await user(request, 'buyer'), parse(paginationQuerySchema, request.query))))
  app.get('/wanted/mine/:id', async (request) =>
    wantedDetailSchema.parse(await wanted.owned(id(request), await user(request, 'buyer'))))
  app.post('/wanted', rate, async (request, reply) => {
    const buyer = await actor(request, 'buyer')
    const input = parse(wantedCreateSchema, request.body)
    return reply.code(201).send(wantedSchema.parse(await wanted.create(buyer, input)))
  })
  app.put('/wanted/mine/:id/close', rate, async (request) =>
    wantedSchema.parse(await wanted.close(id(request), await actor(request, 'buyer'))))
  app.post('/wanted/:id/offers', rate, async (request, reply) => {
    const seller = await user(request, 'seller', true)
    const { listingId } = parse(wantedOfferSchema, request.body)
    await wanted.offer(id(request), listingId, seller)
    return reply.code(204).send()
  })
  app.get('/admin/wanted', async (request) => {
    await user(request, 'moderator')
    const query = parse(wantedModerationQuerySchema, request.query)
    return wantedPageSchema.parse(await wanted.moderation(query.status, query))
  })
  app.put('/admin/wanted/:id', rate, async (request) => {
    const admin = await actor(request, 'moderator')
    const { decision } = parse(wantedModerationSchema, request.body)
    return wantedSchema.parse(await wanted.decide(id(request), admin, decision))
  })
}

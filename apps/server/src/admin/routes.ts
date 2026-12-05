import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  adminListingPageSchema, adminListingQuerySchema, adminListingSchema, adminReportSchema, adminReportsSchema,
  adminUserSchema, adminUserSearchSchema, adminUsersSchema, catalogIdSchema, changeRoleSchema, changeUserStateSchema,
  createReportSchema, moderateListingSchema, reportDecisionSchema, reportQueueQuerySchema, reportReceiptSchema,
} from '@rayl/shared'
import type { z } from 'zod'
import { ApiError } from '../errors.js'
import type { AdminStore } from './store.js'

export type AdminOptions = { admin: AdminStore }

type RouteOptions = AdminOptions & {
  user: (request: FastifyRequest, role: 'admin' | 'buyer' | 'moderator', mutation?: boolean) => Promise<string>
}

function validate<T>(schema: z.ZodType<T>, data: unknown, status: 400 | 404 = 400): T {
  const result = schema.safeParse(data)
  if (!result.success) throw new ApiError(status, status === 400 ? 'bad_request' : 'not_found')
  return result.data
}

export async function adminRoutes(app: FastifyInstance, { admin, user }: RouteOptions) {
  app.get('/admin/users', async (request) => {
    const actor = await user(request, 'admin')
    const { q, page } = validate(adminUserSearchSchema, request.query)
    return adminUsersSchema.parse(await admin.searchUsers(actor, q, page))
  })

  app.put('/admin/users/:id/roles', async (request) => {
    const actor = { id: await user(request, 'admin', true), requestId: request.id }
    const { id } = validate(catalogIdSchema, request.params, 404)
    const input = validate(changeRoleSchema, request.body)
    return adminUserSchema.parse(await admin.changeRole(id, actor, input))
  })

  app.put('/admin/users/:id/state', async (request) => {
    const actor = { id: await user(request, 'admin', true), requestId: request.id }
    const { id } = validate(catalogIdSchema, request.params, 404)
    return adminUserSchema.parse(await admin.changeUserState(id, actor, validate(changeUserStateSchema, request.body)))
  })

  app.get('/admin/listings', async (request) => {
    const actor = await user(request, 'moderator')
    return adminListingPageSchema.parse(await admin.listings(validate(adminListingQuerySchema, request.query), actor))
  })

  app.put('/admin/listings/:id/moderation', async (request) => {
    const actor = { id: await user(request, 'moderator', true), requestId: request.id }
    const { id } = validate(catalogIdSchema, request.params, 404)
    return adminListingSchema.parse(await admin.moderateListing(id, actor, validate(moderateListingSchema, request.body)))
  })

  app.post('/listings/:id/reports', { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (request, reply) => {
    const reporter = await user(request, 'buyer', true)
    const { id } = validate(catalogIdSchema, request.params, 404)
    const input = validate(createReportSchema, request.body)
    return reply.code(201).send(reportReceiptSchema.parse(await admin.createReport(id.toLowerCase(), reporter, input)))
  })

  app.get('/admin/reports', async (request) => {
    const actor = await user(request, 'moderator')
    return adminReportsSchema.parse(await admin.reportQueue(validate(reportQueueQuerySchema, request.query), actor))
  })

  app.put('/admin/reports/:id/decision', async (request) => {
    const actor = { id: await user(request, 'moderator', true), requestId: request.id }
    const { id } = validate(catalogIdSchema, request.params, 404)
    const input = validate(reportDecisionSchema, request.body)
    return adminReportSchema.parse(await admin.decideReport(id, actor, input))
  })
}

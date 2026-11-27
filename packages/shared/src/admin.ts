import { z } from 'zod'
import { sessionUserSchema, telegramUsernameSchema, userRoleSchema } from './auth.js'
import { paginationQuerySchema } from './catalog.js'

const reasonSchema = z.string().trim().min(1).max(1000).regex(/^[^\u0000]*$/u)
const reportOutcomeSchema = z.enum(['keep', 'withdraw'])
const canonicalId = z.uuid().transform((id) => id.toLowerCase())

export const adminUserSearchSchema = paginationQuerySchema.pick({ page: true }).extend({
  q: z.string().trim().min(1).max(257).regex(/^[^\u0000]*$/u),
})
export const adminUserSchema = sessionUserSchema.extend({
  telegramUsername: telegramUsernameSchema.nullable().optional(),
  state: z.enum(['active', 'suspended']),
  roles: z.array(userRoleSchema),
})
export const adminUsersSchema = z.strictObject({ items: z.array(adminUserSchema), hasNext: z.boolean().default(false) })
export const changeRoleSchema = z.strictObject({ role: z.enum(['buyer', 'seller', 'expert', 'admin', 'moderator']), enabled: z.boolean() })
export const changeUserStateSchema = z.strictObject({ suspended: z.boolean(), reason: reasonSchema })

export const adminListingQuerySchema = paginationQuerySchema.pick({ page: true }).extend({
  id: canonicalId.optional(),
})
export const adminListingSchema = z.strictObject({
  id: z.uuid(),
  version: z.number().int().nonnegative(),
  model: z.string().nullable(),
  sellerName: z.string(),
  published: z.boolean(),
  moderationReason: z.string().nullable(),
  views: z.number().int().nonnegative(),
  outbound: z.number().int().nonnegative(),
})
export const adminListingPageSchema = z.strictObject({ items: z.array(adminListingSchema), hasNext: z.boolean() })
export const moderateListingSchema = z.strictObject({
  version: z.number().int().nonnegative(),
  blocked: z.boolean(),
  reason: reasonSchema,
})

export const reportReceiptSchema = z.strictObject({ id: z.uuid() })
export const createReportSchema = reportReceiptSchema.extend({ id: canonicalId, publicationId: canonicalId, reason: reasonSchema })
export const reportDecisionSchema = z.strictObject({ outcome: reportOutcomeSchema, reason: reasonSchema })
export const reportQueueQuerySchema = paginationQuerySchema.pick({ page: true }).extend({
  state: z.enum(['open', 'resolved']).default('open'),
})

export const adminReportSchema = reportReceiptSchema.extend({
  listingId: z.uuid(),
  publicationId: z.uuid().nullable(),
  model: z.string().nullable(),
  reporter: sessionUserSchema.pick({ id: true, displayName: true }),
  reason: z.string(),
  createdAt: z.iso.datetime(),
  decision: z.strictObject({
    outcome: reportOutcomeSchema.nullable(),
    reason: z.string(),
    decidedAt: z.iso.datetime(),
  }).nullable(),
})
export const adminReportsSchema = z.strictObject({ items: z.array(adminReportSchema), hasNext: z.boolean() })

export type AdminUser = z.infer<typeof adminUserSchema>
export type AdminReport = z.infer<typeof adminReportSchema>
export type ChangeRole = z.infer<typeof changeRoleSchema>
export type ChangeUserState = z.infer<typeof changeUserStateSchema>
export type AdminListing = z.infer<typeof adminListingSchema>
export type AdminListingQuery = z.infer<typeof adminListingQuerySchema>
export type ModerateListing = z.infer<typeof moderateListingSchema>
export type CreateReport = z.infer<typeof createReportSchema>
export type ReportDecision = z.infer<typeof reportDecisionSchema>
export type ReportQueueQuery = z.infer<typeof reportQueueQuerySchema>

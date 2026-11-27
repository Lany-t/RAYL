import { z } from 'zod'
import { listingCardSchema, listingCategories, paginationQuerySchema } from './catalog.js'

export const wantedLimits = { active: 10, offers: 50, title: 120, brand: 120, size: 40, description: 500 } as const
const required = (length: number) => z.string().trim().min(1).max(length).refine((text) => !text.includes('\0'))
const fields = {
  title: required(wantedLimits.title),
  category: z.enum(listingCategories),
  brand: required(wantedLimits.brand).nullable(),
  size: required(wantedLimits.size).nullable(),
  description: required(wantedLimits.description).nullable(),
  budgetKopecks: z.number().int().positive().max(100_000_000_000).nullable(),
}
export const wantedCreateSchema = z.strictObject({ id: z.uuidv4(), ...fields })
export const wantedOfferSchema = z.strictObject({ listingId: z.uuid() })
export const wantedModerationSchema = z.strictObject({ decision: z.enum(['open', 'rejected']) })
export const wantedModerationQuerySchema = paginationQuerySchema.extend({
  status: z.enum(['pending', 'open']).optional().default('pending'),
})

export const wantedSchema = z.strictObject({
  id: z.uuid(), ...fields, status: z.enum(['pending', 'open', 'rejected', 'closed']),
  createdAt: z.iso.datetime(), openedAt: z.iso.datetime().nullable(),
})
export const wantedPageSchema = z.strictObject({ items: z.array(wantedSchema), hasNext: z.boolean() })
export const wantedDetailSchema = wantedSchema.extend({ offers: z.array(listingCardSchema) })

export type WantedCreate = z.infer<typeof wantedCreateSchema>
export type WantedModeration = z.infer<typeof wantedModerationSchema>['decision']
export type WantedRequest = z.infer<typeof wantedSchema>

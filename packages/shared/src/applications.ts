import { z } from 'zod'
import { listingAvailabilitySchema, listingCategories } from './catalog.js'

export const photoLimits = { count: 8, bytes: 8 * 1024 * 1024, edge: 6000, pixels: 24_000_000 } as const
export const videoLimits = { bytes: 32 * 1024 * 1024, seconds: 60, storedBytes: 8 * 1024 * 1024 } as const
export const videoReviewLimitations = 'Дистанционная проверка основана на предоставленных фотографиях и видео. Эксперт не осматривал вещь физически и не мог проверить признаки, которых нет в материалах.'

export const photoChecklist = {
  version: 'photo-working-1',
  label: 'Рабочий чек-лист по фото',
  limitations: 'Дистанционная проверка основана на предоставленных фотографиях. Эксперт не осматривал вещь физически и не мог проверить признаки, не видимые на снимках.',
  features: [
    { id: 'overview', label: 'Общий вид и пропорции' },
    { id: 'labels', label: 'Маркировка и ярлыки' },
    { id: 'construction', label: 'Материалы, швы и сборка' },
    { id: 'details', label: 'Логотипы, принты и фурнитура' },
    { id: 'condition', label: 'Видимые следы износа и дефекты' },
  ],
} as const

const version = z.number().int().nonnegative().max(2_147_483_647)
const enteredText = (max: number) => z.string().trim().min(1).max(max).refine((value) => !value.includes('\0'))
const nullableText = (max: number) => enteredText(max).nullable()
export const listingDescriptionMax = 2000
export const draftFieldsSchema = z.strictObject({
  model: nullableText(120),
  brand: nullableText(120),
  category: z.enum(listingCategories).nullable(),
  priceKopecks: z.number().int().positive().max(100_000_000_000).nullable(),
  size: nullableText(40),
  condition: nullableText(120),
  city: nullableText(120),
  tags: z.array(enteredText(40)).max(12),
  sellerUrl: z.url({ protocol: /^https$/ }).max(2048)
    .transform((value) => new URL(value).href).pipe(z.string().max(2048)).nullable(),
  description: nullableText(listingDescriptionMax).optional(),
  shipsOutsideAvito: z.boolean().nullable().optional(),
})
export const createApplicationSchema = z.strictObject({ id: z.uuidv4() })
export const versionSchema = z.strictObject({ version })
export const availabilityCommandSchema = versionSchema.extend({ availability: listingAvailabilitySchema })
export const uploadQuerySchema = z.strictObject({
  version: z.string().regex(/^(0|[1-9][0-9]{0,9})$/).transform(Number).pipe(version),
})
export const applicationIdSchema = z.strictObject({ id: z.uuid() })
export const applicationMediaParamsSchema = applicationIdSchema.extend({ assetId: z.uuid() })
export const saveDraftSchema = versionSchema.extend({ fields: draftFieldsSchema })
export const decisionResultSchema = z.enum(['changes_requested', 'approved', 'rejected'])
export const reviewDecisionSchema = versionSchema.extend({
  checklistVersion: z.literal(photoChecklist.version),
  features: z.array(z.enum(photoChecklist.features.map(({ id }) => id))).max(photoChecklist.features.length),
  result: decisionResultSchema,
  note: enteredText(2000),
  limitations: nullableText(1000),
  publicPhotoIds: z.array(z.uuid()).max(photoLimits.count),
  reviewedVideo: z.boolean().optional(),
  publicVideoId: z.uuid().optional(),
}).refine((decision) =>
  new Set(decision.features).size === decision.features.length &&
  new Set(decision.publicPhotoIds).size === decision.publicPhotoIds.length &&
  (decision.result === 'approved' ? decision.features.length > 0 : decision.publicPhotoIds.length === 0) &&
  (!decision.publicVideoId || (decision.result === 'approved' && decision.reviewedVideo === true)),
)

export const applicationStatusSchema = z.enum([
  'draft', 'submitted', 'in_review', 'changes_requested', 'approved', 'rejected',
])
const date = z.iso.datetime()
const storedText = z.string().nullable()
const summaryFields = {
  id: z.uuid(),
  version,
  revisionId: z.uuid(),
  revisionNumber: z.number().int().positive(),
  status: applicationStatusSchema,
  model: storedText,
  brand: storedText,
  updatedAt: date,
  publishedRevisionNumber: z.number().int().positive().nullable(),
  moderationReason: z.string().nullable().optional(),
  availability: listingAvailabilitySchema.optional(),
  archived: z.boolean().optional(),
}
export const applicationsSchema = z.strictObject({ items: z.array(z.strictObject(summaryFields)) })
const decisionSchema = z.strictObject({
  date, method: z.enum(['photo', 'photo_video', 'in_person']), checklistVersion: z.string(),
  features: z.array(z.string()), result: decisionResultSchema,
  note: z.string().nullable(), limitations: z.string().nullable(),
})
export const applicationSchema = z.strictObject({
  ...summaryFields,
  fields: z.strictObject({
    model: storedText, brand: storedText, category: storedText, size: storedText,
    condition: storedText, city: storedText, sellerUrl: storedText, tags: z.array(z.string()),
    priceKopecks: draftFieldsSchema.shape.priceKopecks,
    description: storedText.optional(), shipsOutsideAvito: z.boolean().nullable().optional(),
  }),
  photos: z.array(z.strictObject({ id: z.uuid() })),
  video: z.strictObject({ id: z.uuid() }).nullable().optional(),
  decision: decisionSchema.nullable(),
  previousDecision: z.strictObject({ revisionNumber: summaryFields.revisionNumber, decision: decisionSchema }).optional(),
  sellerHosts: z.array(z.string()),
  priceHistory: z.array(z.strictObject({
    date, priceKopecks: z.number().int().positive().max(100_000_000_000), currency: z.string().regex(/^[A-Z]{3}$/),
  })).optional(),
})

export type DraftFields = z.infer<typeof draftFieldsSchema>
export type ReviewDecision = z.infer<typeof reviewDecisionSchema>
export type ApplicationStatus = z.infer<typeof applicationStatusSchema>
export type Application = z.infer<typeof applicationSchema>
export type ApplicationSummary = z.infer<typeof applicationsSchema>['items'][number]

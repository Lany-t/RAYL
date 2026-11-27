import { z } from 'zod'

export const listingCategories = ['clothing', 'shoes', 'accessories'] as const
export const listingAvailabilitySchema = z.enum(['available', 'reserved', 'sold'])
export const catalogPageLimit = 10_000
export const catalogQueryLength = 120

const textFilter = z.string().trim().max(catalogQueryLength).refine((value) => !value.includes('\0')).optional()
const positiveInteger = z.string().regex(/^[1-9][0-9]*$/).transform(Number)
const pageQuery = {
  page: positiveInteger.pipe(z.number().int().max(catalogPageLimit)).optional().default(1),
  limit: positiveInteger.pipe(z.number().int().max(48)).optional().default(20),
}

export const paginationQuerySchema = z.strictObject(pageQuery)
export const catalogFiltersSchema = z.strictObject({
  q: textFilter,
  category: z.enum(listingCategories).optional(),
  brand: textFilter,
  size: textFilter,
})
export const catalogQuerySchema = catalogFiltersSchema.extend(pageQuery)

export const publicImageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'] as const
export const publicMediaTypes = [...publicImageTypes, 'video/mp4', 'video/webm'] as const

const mediaUrlSchema = z.string().regex(/^\/api\/listings\/[a-f0-9-]{36}\/materials\/[a-f0-9-]{36}$/)
const publicMaterialSchema = z.strictObject({ url: mediaUrlSchema, mimeType: z.enum(publicMediaTypes) })
const publicDateSchema = z.iso.datetime()
const sellerFields = {
  id: z.uuid(),
  displayName: z.string(),
  publicNickname: z.string().nullable(),
}
const publicSellerSchema = z.strictObject(sellerFields)

export const listingCardSchema = z.strictObject({
  id: z.uuid(),
  model: z.string().nullable(),
  brand: z.string().nullable(),
  category: z.string().nullable(),
  priceKopecks: z.number().int().positive().max(100_000_000_000).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  size: z.string().nullable(),
  condition: z.string().nullable(),
  city: z.string().nullable(),
  tags: z.array(z.string()),
  availability: listingAvailabilitySchema.optional(),
  publishedAt: publicDateSchema,
  image: mediaUrlSchema.nullable(),
})

export const listingPageSchema = z.strictObject({ items: z.array(listingCardSchema), hasNext: z.boolean() })
export const priceCheckSchema = z.strictObject({
  comparison: z.strictObject({
    count: z.number().int().min(3),
    currency: z.string().regex(/^[A-Z]{3}$/),
    minKopecks: z.number().int().positive(),
    medianKopecks: z.number().int().positive(),
    maxKopecks: z.number().int().positive(),
  }).nullable(),
})
export const favoritesSchema = z.strictObject({ items: z.array(listingCardSchema) })

export const listingDetailSchema = listingCardSchema.extend({
  publicationId: z.uuid(),
  checkId: z.uuid().optional(),
  seller: publicSellerSchema,
  sellerUrl: z.url({ protocol: /^https$/ }).refine((value) => {
    const url = new URL(value)
    return !url.username && !url.password
  }).nullable(),
  description: z.string().nullable().optional(),
  shipsOutsideAvito: z.boolean().nullable().optional(),
  history: z.array(z.strictObject({
    date: publicDateSchema,
    method: z.enum(['photo', 'photo_video', 'in_person']),
    features: z.array(z.string()),
    result: z.literal('approved'),
    summary: z.string().nullable(),
    limitations: z.string().nullable(),
    materials: z.array(publicMaterialSchema),
  })),
})

export const sellerProfileSchema = z.strictObject({ ...sellerFields, listings: listingPageSchema })
export const sellerProfileEditSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(257).regex(/^[^\u0000-\u001f\u007f]*$/u),
  publicNickname: z.string().trim().regex(/^@[a-z\d_]{5,32}$/i).nullable(),
})
export const listingActivitySchema = z.strictObject({
  key: z.uuid().optional(),
  publicationId: z.uuid().transform((id) => id.toLowerCase()),
  event: z.enum(['view', 'outbound']),
})
export const catalogIdSchema = z.strictObject({ id: z.uuid() })
export const materialIdSchema = catalogIdSchema.extend({ assetId: z.uuid() })

export type CatalogQuery = z.infer<typeof catalogQuerySchema>
export type PaginationQuery = z.infer<typeof paginationQuerySchema>
export type ListingCard = z.infer<typeof listingCardSchema>
export type ListingPage = z.infer<typeof listingPageSchema>
export type ListingDetail = z.infer<typeof listingDetailSchema>
export type SellerProfile = z.infer<typeof sellerProfileSchema>
export type SellerProfileEdit = z.infer<typeof sellerProfileEditSchema>
export type ListingActivity = z.infer<typeof listingActivitySchema>
export type PublicMaterial = z.infer<typeof publicMaterialSchema>

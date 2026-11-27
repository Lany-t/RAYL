import { z } from 'zod'
import { listingCardSchema } from './catalog.js'

export const wishlistLimits = { lists: 20, items: 60, title: 60 } as const
const title = z.string().trim().min(1).max(wishlistLimits.title).refine((value) => !value.includes('\0'))
const itemId = z.uuid().transform((value) => value.toLowerCase())

export const wishlistTitleSchema = z.strictObject({ id: z.uuidv4(), title })
export const wishlistCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('rename'), title }),
  z.strictObject({ type: z.literal('share'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('item'), listingId: itemId, enabled: z.boolean() }),
])

export const wishlistSummarySchema = z.strictObject({
  id: z.uuid(), title, shareToken: z.uuid().nullable(), count: z.number().int().nonnegative(),
})
export const wishlistsSchema = z.strictObject({ items: z.array(wishlistSummarySchema) })
export const wishlistSchema = wishlistSummarySchema.extend({
  items: z.array(z.strictObject({ id: z.uuid(), card: listingCardSchema.nullable() })),
})
export const wishlistVoteSchema = z.strictObject({ listingId: itemId.nullable() })
export const sharedWishlistSchema = z.strictObject({
  title, items: z.array(listingCardSchema),
  votes: z.array(z.strictObject({ id: z.uuid(), count: z.number().int().nonnegative() })).optional(),
  votedFor: z.uuid().nullable().optional(),
})

export type WishlistCommand = z.infer<typeof wishlistCommandSchema>
export type WishlistSummary = z.infer<typeof wishlistSummarySchema>

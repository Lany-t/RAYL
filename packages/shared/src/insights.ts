import { z } from 'zod'

const count = z.number().int().nonnegative()
const ratio = z.number().nonnegative().nullable()
const ranking = z.array(z.object({ label: z.string(), n: count }))
export const insightsSchema = z.object({
  environment: z.enum(['test','production']), since: z.string(), from: z.iso.date(), to: z.iso.date(),
  audience: z.object({ total: count, new: count, active: count, returning: count, dau: count, wau: count, mau: count }),
  catalog: z.object({ active: count, published: count, withdrawn: count, views: count, viewers: count,
    outbound: count, visitors: count, favorites: count, perUser: ratio, conversion: ratio }),
  funnel: z.object({ opened: count, browsed: count, viewed: count, saved: count, clicked: count }),
  days: z.array(z.object({ day: z.string(), n: count })),
  retention: z.array(z.object({ day: count, eligible: count, returned: count })),
  ranks: z.object({ products: ranking, brands: ranking, categories: ranking, sizes: ranking, queries: ranking,
    emptyQueries: ranking, unmetBrands: ranking, unmetCategories: ranking, filters: ranking }),
})
export const campaignInputSchema = z.strictObject({ id: z.uuid(), name: z.string().trim().min(1).max(120),
  placement: z.string().trim().min(1).max(120), sourceId: z.uuid(), launchedOn: z.iso.date(),
  spendKopecks: z.number().int().min(0).max(1_000_000_000_000), comment: z.string().trim().max(2000) })
export const sourceInputSchema = z.strictObject({ id: z.uuid(), name: z.string().trim().min(1).max(100) })
export const spendInputSchema = z.strictObject({ previous: z.number().int().nonnegative(),
  spendKopecks: campaignInputSchema.shape.spendKopecks })
export const marketingSchema = z.object({
  environment: z.enum(['test','production']), since: z.string(), sources: z.array(sourceInputSchema),
  campaigns: z.array(campaignInputSchema.extend({ link: z.string().nullable(), acquired: count, active: count,
    repeatVisitors: count, views: count, outbound: count, returned: count, eligible: count, cac: ratio, cpc: ratio })),
})
export type Insights = z.infer<typeof insightsSchema>
export type Campaign = z.infer<typeof marketingSchema>['campaigns'][number]

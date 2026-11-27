import { z } from 'zod'

const text = (limit: number) => z.string().trim().max(limit).regex(/^[^\u0000]*$/u)
export const staffRole = z.enum(['founder', 'finance', 'admin', 'moderator', 'expert'])
export const sellerStatus = z.enum(['prospect', 'onboarding', 'active', 'inactive', 'ended'])
export const staffOption = z.object({ id: z.uuid(), name: z.string() })
export const sellerInput = z.strictObject({ status: sellerStatus, note: text(2000), manager: z.uuid().nullable(), version: z.int().nonnegative() })
export const sellerFilter = z.strictObject({ q: text(100).default(''), status: sellerStatus.optional(), sort: z.enum(['name','activity','listings']).default('activity'), page: z.coerce.number().int().min(1).max(10000).default(1) })
export const sellerRows = z.object({ managers: z.array(staffOption), hasNext: z.boolean(), items: z.array(sellerInput.extend({
 id: z.uuid(), name: z.string(), registered: z.string(), connected: z.string().nullable(), activeAt: z.string().nullable(), active: z.int(), pending: z.int(),
 approved: z.int(), rejected: z.int(), views: z.coerce.number(), outbound: z.int(), complaints: z.int(),
})) })
export const financeInput = z.strictObject({ id: z.uuid(), kind: z.enum(['expense','income','investment']), category: text(80).min(1),
 day: z.iso.date(), amount: z.int().positive().max(100000000000), comment: text(1000) })
export const financeReport = z.object({ balance: z.coerce.number(), monthly: z.coerce.number(), advertising: z.coerce.number(), infrastructure: z.coerce.number(),
 runway: z.coerce.number().nullable(), hasNext: z.boolean(),
 months: z.array(z.object({month:z.string(),expenses:z.coerce.number()})).default([]),
 items: z.array(z.object({ id: z.uuid(), kind: z.string(), category: z.string(), day: z.string(), amount: z.coerce.number(), comment: z.string() })) })
export const reviewCommand = z.strictObject({ kind: z.enum(['comment','transfer','second','release']), version: z.int().nonnegative(), next: z.uuid().nullable().default(null), note: text(1000).min(1) })
export const reviewFilter = z.strictObject({ brand: text(100).default(''), category: text(100).default(''), status: z.enum(['submitted','in_review','approved','rejected','changes_requested']).optional(),
 hours: z.coerce.number().int().min(0).max(87600).default(0), page: z.coerce.number().int().min(1).max(10000).default(1) })
export const reviewBoard = z.object({ experts: z.array(staffOption.extend({ load: z.int(), completed: z.int(), requested: z.int(), mean: z.coerce.number().nullable(), median: z.coerce.number().nullable() })),
 counts: z.array(z.object({ status: z.string(), count: z.int() })), hasNext: z.boolean(), items: z.array(z.object({ id: z.uuid(), version: z.int(), model: z.string().nullable(), status: z.string(), brand: z.string().nullable(), category: z.string().nullable(), hours: z.coerce.number(), expert: z.uuid().nullable(), owner: z.uuid() })) })
export const reviewHistory = z.array(z.object({ kind: z.string(), name: z.string(), previous: z.string().nullable(), next: z.string().nullable(), note: z.string(), date: z.string() }))
export const referenceInput = z.strictObject({ id: z.uuid(), brand: text(100).min(1), topic: text(150).min(1), body: text(6000).min(1) })
export const references = z.array(referenceInput)
export const auditPage = z.object({ hasNext: z.boolean(), items: z.array(z.object({ id: z.uuid(), actor: z.string().nullable(), action: z.string(), object: z.string(), target: z.string(), date: z.string() })) })
export const internalSummary = z.object({ queued: z.int(), complaints: z.int().optional(), backup: z.string().nullable().optional() })
export const systemReport = z.object({ database: z.boolean(), media: z.boolean().nullable(), bot: z.boolean().nullable(), cpu: z.number().nullable(), rss: z.number(), disk: z.number().nullable(), errors: z.int(), started: z.string(), backup: z.string().nullable(), restored: z.string().nullable(), version: z.string().nullable(), deployed: z.string().nullable() })
export const receipt = z.object({ ok: z.literal(true) })

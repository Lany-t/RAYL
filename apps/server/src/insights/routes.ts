import { randomBytes } from 'node:crypto'
import { schema } from '@rayl/database'
import type { Database, DatabaseTransaction } from '@rayl/database'
import { campaignInputSchema, sourceInputSchema, spendInputSchema } from '@rayl/shared'
import type { UserRole } from '@rayl/shared'
import { sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { lockCurrentRole } from '../auth/roles.js'
import { ApiError } from '../errors.js'
import { pruneEvents } from './events.js'
import { analytics, marketing } from './report.js'

export type InsightsOptions = {
  db: Database
  user: (request: FastifyRequest, role: UserRole, mutation?: boolean) => Promise<string>
  telegramApp?: string
}

function parse<T>(schema: z.ZodType<T>, value: unknown) {
  const input = schema.safeParse(value)
  if (!input.success) throw new ApiError(400,'bad_request')
  return input.data
}
const dateRange = z.strictObject({ from: z.iso.date(), to: z.iso.date() })
  .refine(({ from,to }) => from <= to && to <= new Date().toISOString().slice(0,10))
const writes = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }

export async function insightsRoutes(app: FastifyInstance, { db,user,telegramApp }: InsightsOptions) {
  // One lightweight task per monolith instance. Cleanup errors expose no query or credentials.
  const cleanup = () => { void pruneEvents(db).catch(() => app.log.error('Analytics retention cleanup failed')) }
  const timer = setInterval(cleanup, 6*60*60*1000)
  timer.unref()
  app.addHook('onReady', async () => { await pruneEvents(db).catch(() => app.log.error('Analytics retention cleanup failed')) })
  app.addHook('onClose', async () => { clearInterval(timer) })

  app.get('/internal/analytics', async (r) => {
    const actor = await user(r,'founder')
    const { from,to } = parse(dateRange,r.query)
    return db.transaction(async (tx) => {
      await lockCurrentRole(tx,actor,'founder')
      return analytics(tx,from,to)
    }, { isolationLevel: 'repeatable read' })
  })
  app.get('/internal/marketing', async (r) => {
    const actor = await user(r,'founder')
    return db.transaction(async (tx) => {
      await lockCurrentRole(tx,actor,'founder')
      return marketing(tx,telegramApp)
    }, { isolationLevel: 'repeatable read' })
  })
  async function audit(tx: DatabaseTransaction, actorId: string, requestId: string, objectType: string, objectId: string,
    action: string, reason?: string) {
    await tx.insert(schema.auditEvents).values({ actorId,requestId,objectType,objectId,action,reason })
  }
  app.post('/internal/marketing/sources', writes, async (r) => {
    const actor = await user(r,'founder',true)
    const { id,name } = parse(sourceInputSchema,r.body)
    return db.transaction(async (tx) => {
      await lockCurrentRole(tx,actor,'founder')
      const created = await tx.execute(sql`INSERT INTO marketing_sources(id,name) VALUES(${id},${name})
        ON CONFLICT DO NOTHING RETURNING id`)
      if (created.rows.length) await audit(tx,actor,r.id,'marketing_source',id,'source_created')
      else if (!(await tx.execute(sql`SELECT 1 FROM marketing_sources WHERE id=${id} AND name=${name}`)).rows.length) {
        throw new ApiError(409,'version_conflict')
      }
      return { id }
    })
  })
  app.post('/internal/marketing/campaigns', writes, async (r) => {
    const actor = await user(r,'founder',true)
    const c = parse(campaignInputSchema,r.body)
    return db.transaction(async (tx) => {
      await lockCurrentRole(tx,actor,'founder')
      const token = 'm_'+randomBytes(12).toString('base64url')
      const created = await tx.execute(sql`INSERT INTO marketing_campaigns
        (id,name,source_id,token,placement,launched_on,spend_kopecks,comment)
        SELECT ${c.id},${c.name},id,${token},${c.placement},${c.launchedOn},${c.spendKopecks},${c.comment}
        FROM marketing_sources WHERE id=${c.sourceId} ON CONFLICT(id) DO NOTHING RETURNING id`)
      if (created.rows.length) await audit(tx,actor,r.id,'marketing_campaign',c.id,'campaign_created',
        'Расходы в копейках: '+c.spendKopecks)
      else if (!(await tx.execute(sql`SELECT 1 FROM marketing_campaigns WHERE id=${c.id} AND name=${c.name}
        AND source_id=${c.sourceId} AND placement=${c.placement} AND launched_on=${c.launchedOn}
        AND spend_kopecks=${c.spendKopecks} AND comment=${c.comment}`)).rows.length) throw new ApiError(409,'version_conflict')
      return { id: c.id }
    })
  })
  app.put('/internal/marketing/campaigns/:id/spend', writes, async (r) => {
    const actor = await user(r,'founder',true)
    const { id } = parse(z.object({ id:z.uuid() }),r.params)
    const { previous,spendKopecks } = parse(spendInputSchema,r.body)
    return db.transaction(async (tx) => {
      await lockCurrentRole(tx,actor,'founder')
      const [current] = (await tx.execute<{amount:number}>(sql`SELECT spend_kopecks::float8 amount
        FROM marketing_campaigns WHERE id=${id} FOR UPDATE`)).rows
      if (!current) throw new ApiError(404,'not_found')
      if (current.amount !== spendKopecks) {
        if (current.amount !== previous) throw new ApiError(409,'version_conflict')
        await tx.execute(sql`UPDATE marketing_campaigns SET spend_kopecks=${spendKopecks} WHERE id=${id}`)
        await audit(tx,actor,r.id,'marketing_campaign',id,'campaign_spend_updated',previous+' → '+spendKopecks+' коп.')
      }
      return { id }
    })
  })
}

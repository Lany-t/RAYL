import type { Database, DatabaseTransaction as Tx } from '@rayl/database'
import { auditPage, financeInput, internalSummary, paginationQuerySchema, receipt, referenceInput, references, reviewCommand, reviewFilter,
  sellerFilter, sellerInput, type UserRole } from '@rayl/shared'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { lockCurrentRole } from '../auth/roles.js'
import { ApiError } from '../errors.js'
import { book, finances, sellers, updateSeller } from './business.js'
import { changeReview, reviewNotes, reviews } from './reviews.js'
import type { systemMonitor } from './system.js'

export type Actor = { id:string; role: UserRole; requestId:string }
type Options = { db:Database; monitor:ReturnType<typeof systemMonitor>; mediaDir?:string; botToken?:string;
  access:(request:FastifyRequest,roles:UserRole[],mutation:boolean)=>Promise<Actor> }
const staff: UserRole[]=['founder','admin']
const experts: UserRole[]=[...staff,'expert']
function parse<T>(schema:z.ZodType<T>,data:unknown) {
  const value=schema.safeParse(data)
  if(!value.success) throw new ApiError(400,'bad_request')
  return value.data
}
const id=(req:FastifyRequest)=>parse(z.object({id:z.uuid()}),req.params).id
const page=(req:FastifyRequest)=>parse(paginationQuerySchema.pick({page:true}),req.query).page
async function audit(tx:Tx,actor:Actor,target:string,action:string,type:string) {
  await tx.execute(sql`INSERT INTO audit_events(actor_id,object_id,object_type,action,request_id)
    VALUES(${actor.id},${target},${type},${action},${actor.requestId})`)
}

export async function operationRoutes(app:FastifyInstance, options:Options) {
  async function run<T>(req:FastifyRequest, roles:UserRole[], body:(tx:Tx,actor:Actor)=>Promise<T>) {
    const actor=await options.access(req,roles,req.method!=='GET' && req.method!=='HEAD')
    return options.db.transaction(async tx=>{
      await lockCurrentRole(tx,actor.id,actor.role)
      if(actor.role==='finance') await lockCurrentRole(tx,actor.id,'founder')
      return body(tx,actor)
    })
  }
  app.get('/internal/sellers',req=>run(req,staff,tx=>sellers(tx,parse(sellerFilter,req.query))))
  app.get('/internal/overview',req=>run(req,['founder','admin','moderator','expert'],async(tx,a)=>{
    const moderation=a.role==='admin'||a.role==='moderator'
    const [summary]=(await tx.execute(sql`SELECT
      (SELECT count(*)::int FROM listing_revisions r JOIN listings l ON l.working_revision_id=r.id
        WHERE r.status='submitted' AND l.owner_id<>${a.id}) AS queued
      ${moderation ? sql`, (SELECT count(*)::int FROM reports WHERE decided_at IS NULL) AS complaints` : sql``}
      ${a.role==='founder' ? sql`, (SELECT to_json(succeeded_at) FROM backup_status) AS backup` : sql``}`)).rows
    return internalSummary.parse(summary)
  }))
  app.put('/internal/sellers/:id',req=>run(req,staff,async(tx,a)=>{
    const target=id(req)
    await updateSeller(tx,target,parse(sellerInput,req.body))
    await audit(tx,a,target,'seller_contact_updated','user')
    return receipt.parse({ok:true})
  }))
  app.get('/internal/finance',req=>run(req,['finance'],tx=>finances(tx,page(req))))
  app.post('/internal/finance',req=>run(req,['finance'],async(tx,a)=>{
    const entry=parse(financeInput,req.body)
    if(await book(tx,a.id,entry)) await audit(tx,a,entry.id,'book_'+entry.kind,'finance')
    return {ok:true}
  }))
  app.get('/internal/reviews',req=>run(req,experts,(tx,a)=>reviews(tx,a,parse(reviewFilter,req.query))))
  app.get('/internal/reviews/:id/notes',req=>run(req,experts,(tx,a)=>reviewNotes(tx,a,id(req))))
  app.post('/internal/reviews/:id',req=>run(req,experts,async(tx,a)=>{
    const cmd=parse(reviewCommand,req.body),revision=id(req)
    await changeReview(tx,a,revision,cmd)
    await audit(tx,a,revision,'review_'+cmd.kind,'listing_revision')
    return {ok:true}
  }))
  app.get('/internal/reference',req=>run(req,experts,async tx=>{
    const { q, page:current }=parse(z.strictObject({q:z.string().max(100).default(''),page:z.coerce.number().int().min(1).max(10000).default(1)}),req.query)
    return references.parse((await tx.execute(sql`SELECT id,brand,topic,body FROM expert_reference
      WHERE strpos(rayl_search_text(brand || ' ' || topic || ' ' || body),rayl_search_text(${q}))>0
      ORDER BY created_at DESC,id LIMIT 20 OFFSET ${(current-1)*20}`)).rows)
  }))
  app.post('/internal/reference',req=>run(req,experts,async(tx,a)=>{
    const data=parse(referenceInput,req.body)
    const result=await tx.execute(sql`INSERT INTO expert_reference(id,brand,topic,body,author_id)
      VALUES(${data.id},${data.brand},${data.topic},${data.body},${a.id}) ON CONFLICT DO NOTHING`)
    if(!result.rowCount) throw new ApiError(409,'version_conflict')
    await audit(tx,a,data.id,'reference_added','reference')
    return {ok:true}
  }))
  app.get('/internal/system',{config:{rateLimit:{max:20,timeWindow:'1 minute'}}},req=>run(req,['founder'],tx=>options.monitor.report(tx,options.mediaDir,options.botToken)))
  app.get('/internal/audit',req=>run(req,['founder'],async tx=>{
    const rows=(await tx.execute(sql`SELECT a.id,u.display_name AS actor,a.action,a.object_type AS object,a.object_id AS target,
      to_json(a.occurred_at) AS date FROM audit_events a LEFT JOIN users u ON u.id=a.actor_id
      ORDER BY a.occurred_at DESC,a.id DESC LIMIT 31 OFFSET ${(page(req)-1)*30}`)).rows
    return auditPage.parse({items:rows.slice(0,30),hasNext:rows.length>30})
  }))
}

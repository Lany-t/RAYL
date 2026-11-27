import type { DatabaseTransaction as Tx } from '@rayl/database'
import { financeReport, sellerRows, type financeInput, type sellerFilter, type sellerInput } from '@rayl/shared'
import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import { ApiError } from '../errors.js'

export async function sellers(tx: Tx, filter: z.infer<typeof sellerFilter>) {
  const sort = { name:sql`name,id`, activity:sql`last_active DESC NULLS LAST,id`, listings:sql`active DESC,id` }[filter.sort]
  const items=(await tx.execute(sql`WITH contacts AS (
    SELECT u.id,coalesce(u.public_display_name,u.display_name) AS name,to_json(u.created_at) AS registered,
    to_json(coalesce((SELECT min(a.occurred_at) FROM audit_events a
      WHERE a.object_type='user' AND a.object_id=u.id::text AND a.action='grant_role:seller'),ur.assigned_at)) AS connected,
    coalesce(c.status,'active') AS status,coalesce(c.note,'') AS note,c.manager_id AS manager,coalesce(c.version,0) AS version,
    greatest(u.updated_at,(SELECT max(e.occurred_at) FROM analytics_business_events e WHERE e.user_id=u.id),
      (SELECT max(r.updated_at) FROM listings l JOIN listing_revisions r ON r.listing_id=l.id WHERE l.owner_id=u.id)) AS last_active,
    (SELECT count(*)::int FROM listings l JOIN publications p ON p.listing_id=l.id AND p.withdrawn_at IS NULL
      WHERE l.owner_id=u.id AND l.availability<>'sold' AND l.moderation_reason IS NULL AND u.state='active') AS active,
    (SELECT count(*)::int FROM listings l JOIN listing_revisions r ON r.id=l.working_revision_id
      WHERE l.owner_id=u.id AND r.status IN ('submitted','in_review')) AS pending,
    (SELECT count(*)::int FROM listings l JOIN listing_revisions r ON r.listing_id=l.id WHERE l.owner_id=u.id AND r.status='approved') AS approved,
    (SELECT count(*)::int FROM listings l JOIN listing_revisions r ON r.listing_id=l.id WHERE l.owner_id=u.id AND r.status='rejected') AS rejected,
    (SELECT count(*) FROM analytics_business_events e JOIN listings l ON l.id=e.listing_id WHERE l.owner_id=u.id AND e.kind='view') AS views,
    (SELECT count(DISTINCT e.user_id)::int FROM analytics_business_events e JOIN listings l ON l.id=e.listing_id WHERE l.owner_id=u.id AND e.kind='outbound') AS outbound,
    (SELECT count(*)::int FROM reports r JOIN listings l ON l.id=r.listing_id WHERE l.owner_id=u.id) AS complaints
    FROM users u LEFT JOIN user_roles ur ON ur.user_id=u.id AND ur.role='seller' LEFT JOIN seller_contacts c ON c.user_id=u.id
    WHERE (ur.user_id IS NOT NULL OR c.user_id IS NOT NULL)
    AND strpos(rayl_user_search(u.id,u.telegram_id,u.telegram_username,u.display_name,u.public_display_name,u.public_nickname,u.telegram_first_name,u.telegram_last_name),rayl_search_text(${filter.q}))>0
    AND (${filter.status ?? null}::text IS NULL OR coalesce(c.status,'active')=${filter.status ?? null}))
    SELECT id,name,registered,connected,status,note,manager,version,active,pending,approved,rejected,views,outbound,complaints,
      to_json(last_active) AS "activeAt" FROM contacts ORDER BY ${sort} LIMIT 21 OFFSET ${(filter.page-1)*20}`)).rows
  const managers=(await tx.execute(sql`SELECT u.id,u.display_name AS name FROM users u WHERE u.state='active'
    AND EXISTS(SELECT 1 FROM user_roles r WHERE r.user_id=u.id AND r.role IN ('admin','founder')) ORDER BY name,u.id`)).rows
  return sellerRows.parse({items:items.slice(0,20),hasNext:items.length>20,managers})
}

export async function updateSeller(tx: Tx,id:string,input:z.infer<typeof sellerInput>) {
  const seller=await tx.execute(sql`SELECT id FROM users WHERE id=${id} FOR NO KEY UPDATE`)
  if (!seller.rowCount) throw new ApiError(404,'not_found')
  if(input.manager) {
    const manager=await tx.execute(sql`SELECT 1 FROM users u JOIN user_roles r ON r.user_id=u.id WHERE u.id=${input.manager}
      AND u.state='active' AND r.role IN ('admin','founder') FOR SHARE OF u,r`)
    if(!manager.rowCount) throw new ApiError(400,'bad_request')
  }
  const current=await tx.execute<{version:number}>(sql`SELECT version FROM seller_contacts WHERE user_id=${id}`)
  if (!current.rowCount && input.status !== 'prospect' && input.status !== 'onboarding') {
    const existingSeller = await tx.execute(sql`SELECT 1 FROM user_roles WHERE user_id=${id} AND role='seller'`)
    if (!existingSeller.rowCount) throw new ApiError(400,'bad_request')
  }
  if ((current.rows[0]?.version ?? 0)!==input.version) throw new ApiError(409,'version_conflict')
  await tx.execute(sql`INSERT INTO seller_contacts(user_id,status,note,manager_id)
    VALUES(${id},${input.status},${input.note},${input.manager})
    ON CONFLICT(user_id) DO UPDATE SET status=excluded.status,note=excluded.note,manager_id=excluded.manager_id,version=seller_contacts.version+1`)
}

export async function finances(tx:Tx,page:number) {
  const ledger=sql`WITH ledger AS (
    SELECT id,kind,category,day,amount_kopecks AS amount,comment FROM finance_entries
    UNION ALL SELECT id,'expense','Реклама',launched_on,spend_kopecks,name FROM marketing_campaigns WHERE spend_kopecks>0
  ), booked AS (SELECT * FROM ledger WHERE day <= (now() AT TIME ZONE 'Europe/Moscow')::date)`
  const summary=(await tx.execute(sql`${ledger}, totals AS (
    SELECT coalesce(sum(CASE WHEN kind='expense' THEN -amount ELSE amount END),0) AS balance,
    coalesce(sum(amount) FILTER(WHERE kind='expense' AND day>=date_trunc('month',now() AT TIME ZONE 'Europe/Moscow')::date),0) AS monthly,
    coalesce(sum(amount) FILTER(WHERE kind='expense' AND category='Реклама'),0) AS advertising,
    coalesce(sum(amount) FILTER(WHERE kind='expense' AND category='Инфраструктура'),0) AS infrastructure,
    sum(amount) FILTER(WHERE kind='expense' AND day>(now() AT TIME ZONE 'Europe/Moscow')::date-30) AS burn
    FROM booked), months AS (
      SELECT date_trunc('month',day::timestamp)::date AS month,sum(amount) AS expenses FROM booked
      WHERE kind='expense' GROUP BY 1 ORDER BY 1 DESC LIMIT 12
    ) SELECT *,greatest(balance,0)/nullif(burn,0) AS runway,
      coalesce((SELECT jsonb_agg(months ORDER BY month DESC) FROM months),'[]'::jsonb) AS months FROM totals`)).rows[0]
  const items=(await tx.execute(sql`${ledger} SELECT id,kind,category,day::text,amount,comment FROM booked ORDER BY day DESC,id DESC LIMIT 31 OFFSET ${(page-1)*30}`)).rows
  return financeReport.parse({...summary,hasNext:items.length>30,items:items.slice(0,30)})
}

export async function book(tx:Tx,user:string,entry:z.infer<typeof financeInput>) {
  if(entry.day>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date())) throw new ApiError(400,'bad_request')
  const result=await tx.execute(sql`INSERT INTO finance_entries(id,kind,category,amount_kopecks,day,comment,author_id)
    VALUES(${entry.id},${entry.kind},${entry.category},${entry.amount},${entry.day},${entry.comment},${user})
    ON CONFLICT DO NOTHING`)
  if(result.rowCount) return true
  const same=await tx.execute(sql`SELECT 1 FROM finance_entries WHERE id=${entry.id} AND kind=${entry.kind} AND category=${entry.category}
    AND amount_kopecks=${entry.amount} AND day=${entry.day} AND comment=${entry.comment} AND author_id=${user}`)
  if(!same.rowCount) throw new ApiError(409,'version_conflict')
  return false
}

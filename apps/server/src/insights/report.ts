import type { DatabaseTransaction } from '@rayl/database'
import { insightsSchema, marketingSchema } from '@rayl/shared'
import { sql } from 'drizzle-orm'

type Tx = DatabaseTransaction
export const dayMs = 86_400_000
export async function installation(tx: Tx) {
  const [row] = (await tx.execute<{environment: string; since: string}>(sql`
    SELECT environment, to_char(greatest(started_at, now()-interval '180 days') AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS since FROM analytics_installation`)).rows
  return row
}

export async function analytics(tx: Tx, from: string, to: string) {
  const start = from + 'T00:00:00Z'
  const end = new Date(Date.parse(to + 'T00:00:00Z') + dayMs).toISOString()
  const info = await installation(tx)
  const period = sql`SELECT * FROM analytics_business_events WHERE occurred_at >= ${start} AND occurred_at < ${end}`
  const [audience] = (await tx.execute(sql`
    WITH observed AS (
      SELECT DISTINCT e.user_id,u.created_at FROM (${period}) e JOIN users u ON u.id=e.user_id
    ), activity AS (
      SELECT user_id,max(occurred_at) AS last FROM analytics_business_events
      WHERE occurred_at >= ${end}::timestamptz-interval '30 days' AND occurred_at < ${end} GROUP BY user_id
    ) SELECT (SELECT count(*)::int FROM analytics_business_users WHERE created_at < ${end}) AS total,
      (SELECT count(*)::int FROM analytics_business_users WHERE created_at >= ${start} AND created_at < ${end}) AS new,
      (SELECT count(*)::int FROM observed) AS active,
      (SELECT count(*)::int FROM observed WHERE created_at < ${start}) AS returning,
      count(*) FILTER (WHERE last >= ${end}::timestamptz-interval '1 day')::int AS dau,
      count(*) FILTER (WHERE last >= ${end}::timestamptz-interval '7 days')::int AS wau,count(*)::int AS mau FROM activity`)).rows
  const [catalog] = (await tx.execute(sql`
    WITH e AS (${period}), stock AS (
      SELECT p.*,l.availability,l.moderation_reason,u.state FROM publications p
      JOIN analytics_business_listings l ON l.id=p.listing_id JOIN users u ON u.id=l.owner_id
    ), searches AS (
      SELECT details @> '{"empty":true}' AS empty
      FROM e WHERE kind='catalog' AND (details @> '{"searched":true}' OR details ? 'q')
    ), counts AS (SELECT
      count(*) FILTER (WHERE kind='view')::int AS views, count(DISTINCT user_id) FILTER (WHERE kind='view')::int AS viewers,
      count(*) FILTER (WHERE kind='outbound')::int AS outbound, count(DISTINCT user_id) FILTER (WHERE kind='outbound')::int AS visitors,
      count(*) FILTER (WHERE kind='favorite')::int AS favorites, count(DISTINCT user_id)::int AS active_users FROM e
    ) SELECT counts.*,
      (SELECT count(*)::int FROM searches) AS searches,
      (SELECT count(*)::int FROM searches WHERE empty) AS "emptySearches",
      (SELECT count(*)::int FROM stock WHERE withdrawn_at IS NULL AND availability <> 'sold' AND state='active' AND moderation_reason IS NULL) AS active,
      (SELECT count(DISTINCT listing_id)::int FROM stock WHERE published_at >= ${start} AND published_at < ${end}) AS published,
      (SELECT count(DISTINCT listing_id)::int FROM stock WHERE withdrawn_at >= ${start} AND withdrawn_at < ${end}) AS withdrawn,
      views::float8/nullif(active_users,0) AS "perUser",
      (SELECT count(DISTINCT o.user_id) FROM e o WHERE o.kind='outbound' AND EXISTS
        (SELECT 1 FROM e v WHERE v.kind='view' AND v.user_id=o.user_id AND v.listing_id=o.listing_id
        AND (v.occurred_at,v.id)<(o.occurred_at,o.id)))::float8/nullif(viewers,0) AS conversion FROM counts`)).rows

  const [funnel] = (await tx.execute(sql`
    WITH e AS (${period}), opens AS (SELECT user_id,min(occurred_at) t FROM e WHERE kind='open' GROUP BY user_id),
    catalog AS (SELECT c.user_id,min(c.occurred_at) t FROM e c JOIN opens o USING(user_id)
      WHERE c.kind='catalog' AND c.occurred_at>=o.t GROUP BY c.user_id),
    views AS (SELECT v.user_id,v.listing_id,min(v.occurred_at) t FROM e v JOIN catalog c USING(user_id)
      WHERE v.kind='view' AND v.occurred_at>=c.t GROUP BY v.user_id,v.listing_id)
    SELECT (SELECT count(*)::int FROM opens) opened,(SELECT count(*)::int FROM catalog) browsed,
      (SELECT count(DISTINCT user_id)::int FROM views) viewed,
      count(DISTINCT e.user_id) FILTER(WHERE e.kind='favorite')::int saved,
      count(DISTINCT e.user_id) FILTER(WHERE e.kind='outbound')::int clicked
      FROM e JOIN views v USING(user_id,listing_id) WHERE e.occurred_at>=v.t`)).rows
  const days = (await tx.execute(sql`
    WITH dates AS (SELECT generate_series(greatest(${from}::date,left(${info.since},10)::date)::timestamp,
      ${to}::date::timestamp,interval '1 day')::date AS d), counts AS (
      SELECT (occurred_at AT TIME ZONE 'UTC')::date d,count(DISTINCT user_id)::int n FROM (${period}) e GROUP BY 1)
    SELECT dates.d::text AS day,coalesce(n,0)::int AS n FROM dates LEFT JOIN counts USING(d) ORDER BY dates.d`)).rows
  const retention = (await tx.execute(sql`
    WITH cohort AS (SELECT u.id,(u.created_at AT TIME ZONE 'UTC')::date AS registered FROM analytics_business_users u
      WHERE u.created_at >= greatest(${start}::timestamptz,${info.since}::timestamptz) AND u.created_at < ${end}),
    visits AS (SELECT DISTINCT user_id,(occurred_at AT TIME ZONE 'UTC')::date AS day FROM analytics_business_events
      WHERE occurred_at >= ${start} AND occurred_at < ${end})
    SELECT days.n AS day,count(c.id)::int AS eligible,count(v.user_id)::int AS returned
    FROM (VALUES (1),(7),(30)) days(n) LEFT JOIN cohort c
      ON c.registered+days.n < least((now() AT TIME ZONE 'UTC')::date,${to}::date+1)
    LEFT JOIN visits v ON v.user_id=c.id AND v.day=c.registered+days.n GROUP BY days.n ORDER BY days.n`)).rows
  const data = (await tx.execute<{dimension:string; label:string; n:number}>(sql`
    WITH e AS (${period}), terms AS (
      SELECT v.* FROM e JOIN publications p ON p.id=e.publication_id JOIN listing_revisions r ON r.id=p.revision_id
      CROSS JOIN LATERAL (VALUES ('products',concat_ws(' · ',r.brand,r.model)::text,e.listing_id::text),
        ('brands',lower(r.brand),lower(r.brand)), ('categories',r.category,r.category), ('sizes',lower(r.size),lower(r.size))) v(dimension,label,key)
      WHERE e.kind='view'
      UNION ALL
      SELECT v.* FROM e CROSS JOIN LATERAL (VALUES
        ('unmetBrands',CASE WHEN e.details->>'empty'='true' THEN e.details->>'brand' END,e.details->>'brand'),
        ('unmetCategories',CASE WHEN e.details->>'empty'='true' THEN e.details->>'category' END,e.details->>'category'),
        ('filters',CASE WHEN e.details ? 'brand' THEN 'Бренд' END,'brand'),
        ('filters',CASE WHEN e.details ? 'category' THEN 'Категория' END,'category'),
        ('filters',CASE WHEN e.details ? 'size' THEN 'Размер' END,'size')) v(dimension,label,key) WHERE e.kind='catalog'
    ), totals AS (SELECT dimension,key,max(label) label,count(*)::int n FROM terms WHERE nullif(label,'') IS NOT NULL
      GROUP BY dimension,key),
    ranked AS (SELECT *,row_number() OVER(PARTITION BY dimension ORDER BY n DESC,label,key) rank FROM totals)
    SELECT dimension,label,n FROM ranked WHERE rank<=10 ORDER BY dimension,rank`)).rows
  const dimensions = ['products','brands','categories','sizes','unmetBrands','unmetCategories','filters']
  const ranks = Object.fromEntries(dimensions.map((key) => [key,data.filter((r) => r.dimension === key)]))
  const report = insightsSchema.parse({ ...info, from, to, audience, catalog, funnel, retention, days, ranks })
  // A Mini App already open during deployment may still require the retired fields.
  return { ...report, ranks: { ...report.ranks, queries: [], emptyQueries: [] } }
}

export async function marketing(tx: Tx, telegramApp?: string) {
  const info = await installation(tx)
  const sources = (await tx.execute(sql`SELECT id,name FROM marketing_sources ORDER BY lower(name),id`)).rows
  const rows = (await tx.execute<{token:string}>(sql`
    WITH users_acquired AS (SELECT a.*,u.created_at FROM marketing_acquisitions a JOIN analytics_business_users u ON u.id=a.user_id),
    observed AS (SELECT a.campaign_id,a.user_id,a.created_at,count(e.id)::int events,
      count(*) FILTER(WHERE e.kind='view')::int views,count(*) FILTER(WHERE e.kind='outbound')::int outbound,
      bool_or((e.occurred_at AT TIME ZONE 'UTC')::date > (a.created_at AT TIME ZONE 'UTC')::date) returned
      FROM users_acquired a LEFT JOIN analytics_business_events e ON e.user_id=a.user_id GROUP BY a.campaign_id,a.user_id,a.created_at),
    k AS (SELECT campaign_id,count(*)::int acquired,count(*) FILTER(WHERE events>0)::int active,
      sum(views)::int views,sum(outbound)::int outbound,count(*) FILTER(WHERE returned)::int returned,
      count(*) FILTER(WHERE (created_at AT TIME ZONE 'UTC')::date < (now() AT TIME ZONE 'UTC')::date)::int eligible
      FROM observed GROUP BY campaign_id),
    repeat AS (SELECT e.campaign_id,count(DISTINCT e.user_id)::int visits FROM analytics_business_events e JOIN users u ON u.id=e.user_id
      WHERE e.campaign_id IS NOT NULL AND e.kind='open' AND NOT EXISTS (
        SELECT 1 FROM users_acquired a WHERE a.user_id=e.user_id AND a.campaign_id=e.campaign_id
        AND e.occurred_at=u.created_at) GROUP BY e.campaign_id)
    SELECT c.id,c.token,c.name,c.source_id AS "sourceId",c.placement,c.comment,c.launched_on::text AS "launchedOn",
      c.spend_kopecks::float8 AS "spendKopecks",coalesce(k.acquired,0) acquired,coalesce(k.active,0) active,
      coalesce(k.views,0) views,coalesce(k.outbound,0) outbound,coalesce(k.returned,0) returned,coalesce(k.eligible,0) eligible,
      coalesce(repeat.visits,0) AS "repeatVisitors",c.spend_kopecks::float8/nullif(k.acquired,0) AS cac,
      CASE WHEN c.launched_on >= left(${info.since},10)::date THEN c.spend_kopecks::float8/nullif(k.outbound,0) END AS cpc
    FROM marketing_campaigns c LEFT JOIN k ON k.campaign_id=c.id LEFT JOIN repeat ON repeat.campaign_id=c.id
    ORDER BY c.launched_on DESC,c.name,c.id`)).rows
  return marketingSchema.parse({ ...info, sources, campaigns: rows.map(({token,...campaign}) => ({
    ...campaign, link: telegramApp ? telegramApp.replace(/\/$/, '')+'?startapp='+token : null,
  })) })
}

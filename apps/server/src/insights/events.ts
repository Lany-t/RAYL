import type { Database, DatabaseTransaction } from '@rayl/database'
import type { CatalogQuery } from '@rayl/shared'
import { sql } from 'drizzle-orm'

type SearchDetails = { empty: boolean; searched?: true; brand?: string; size?: string; category?: string }

type Event = {
  kind: 'open' | 'catalog' | 'view' | 'outbound' | 'favorite'
  listingId?: string
  publicationId?: string
  campaignId?: string
  details?: SearchDetails
  key?: string
  time?: Date
}

// Filter values are user input. Only keep short catalog-like values.
function term(value?: string) {
  const text = value?.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
  return text && /^[\p{L}\p{N}][\p{L}\p{N} '-]{0,59}$/u.test(text) && !/\d{5}/.test(text)
    && text.replace(/\D/g, '').length < 7 ? text : undefined
}

export function searchDetails(query: CatalogQuery, empty: boolean) {
  const details: SearchDetails = { empty }
  if (query.q) details.searched = true
  for (const key of ['brand', 'size', 'category'] as const) {
    const value = term(query[key])
    if (value) details[key] = value
  }
  return details
}

export async function recordEvent(tx: DatabaseTransaction, userId: string, e: Event) {
  // Serialize the per-account ceiling across requests/instances. Duplicate retries also
  // meet unique indexes, independent of process memory or the number of open sessions.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 2514))`)
  const result = await tx.execute(sql`
    INSERT INTO analytics_events (user_id,kind,listing_id,publication_id,campaign_id,details,event_key,occurred_at)
    SELECT u.id,${e.kind},${e.listingId ?? null}::uuid,${e.publicationId ?? null}::uuid,${e.campaignId ?? null}::uuid,
      ${JSON.stringify(e.details ?? {})}::jsonb,${e.key ?? null}::uuid,coalesce(${e.time?.toISOString() ?? null}::timestamptz, now())
    FROM analytics_business_users u WHERE u.id=${userId}
      AND (${e.listingId ?? null}::uuid IS NULL OR EXISTS
        (SELECT 1 FROM analytics_business_listings l WHERE l.id=${e.listingId ?? null} AND l.owner_id <> u.id))
      AND (SELECT count(*) FROM (SELECT 1 FROM analytics_events a WHERE a.user_id=u.id
        AND a.occurred_at >= now()-interval '1 hour' LIMIT 120) recent) < 120
    ON CONFLICT DO NOTHING RETURNING id`)
  return result.rows.length > 0
}

export async function recordLaunch(tx: DatabaseTransaction, userId: string, created: boolean, time: Date, token?: string) {
  const campaign = token && /^m_[a-zA-Z0-9_-]{16}$/.test(token)
    ? (await tx.execute<{id: string}>(sql`SELECT id FROM marketing_campaigns WHERE token=${token}
        AND launched_on <= (${time.toISOString()}::timestamptz AT TIME ZONE 'UTC')::date`)).rows[0] : undefined
  if (created && campaign) {
    await tx.execute(sql`INSERT INTO marketing_acquisitions(user_id,campaign_id)
      SELECT id,${campaign.id} FROM analytics_business_users WHERE id=${userId} ON CONFLICT DO NOTHING`)
  }
  await recordEvent(tx, userId, { kind: 'open', campaignId: campaign?.id, time })
}

export async function pruneEvents(db: Database) {
  await db.execute(sql`DELETE FROM analytics_events WHERE occurred_at < now()-interval '180 days'`)
}

import { schema } from '@rayl/database'
import type { DatabaseTransaction } from '@rayl/database'
import { and, eq, isNull, sql } from 'drizzle-orm'

const { auditEvents, listingStatusEvents, publications } = schema

// Callers hold the listing row lock so publication changes share one order.
export async function withdrawActive(
  tx: DatabaseTransaction, actor: { id: string; requestId: string }, listingId: string, now: Date,
  target?: { revisionId?: string; reason: string },
) {
  const [active] = await tx.update(publications)
    .set({ withdrawnAt: sql`greatest(${now.toISOString()}::timestamptz, ${publications.publishedAt})` })
    .where(and(eq(publications.listingId, listingId), isNull(publications.withdrawnAt),
      target?.revisionId ? eq(publications.revisionId, target.revisionId) : undefined))
    .returning({ revisionId: publications.revisionId, checkId: publications.checkId })
  if (!active) return false
  await tx.insert(listingStatusEvents).values({
    ...active, actorId: actor.id, fromStatus: 'approved', toStatus: 'approved',
    publicationAction: 'withdrawn', reason: target?.reason,
  })
  await tx.insert(auditEvents).values({
    actorId: actor.id, objectType: 'listing', objectId: listingId, action: 'withdraw', requestId: actor.requestId,
  })
  return true
}

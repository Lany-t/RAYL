import { schema } from '@rayl/database'
import type { Database } from '@rayl/database'
import type { Application, ApplicationSummary } from '@rayl/shared'
import { and, asc, desc, eq, isNotNull, isNull, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { ApiError } from '../errors.js'
import { applicationMediaTypes } from './media.js'
import type { MediaPurpose } from './media.js'

const { applicationMedia, checks, listingRevisions, listings, listingStatusEvents, mediaAssets,
  publications, revisionMedia } = schema
const publishedRevision = alias(listingRevisions, 'published_revision')
export type ApplicationReader = Pick<Database, 'select'>

export function revisionRows(db: ApplicationReader) {
  return db.select({
    id: listings.id, ownerId: listings.ownerId, workingRevisionId: listings.workingRevisionId,
    availability: listings.availability, moderationReason: listings.moderationReason,
    archived: sql<boolean>`exists (select 1 from ${publications} where ${publications.listingId} = ${listings.id})`,
    version: listings.version, revision: listingRevisions, publishedRevisionNumber: publishedRevision.revisionNumber,
  }).from(listingRevisions)
    .innerJoin(listings, eq(listings.id, listingRevisions.listingId))
    .leftJoin(publications, and(eq(publications.listingId, listings.id), isNull(publications.withdrawnAt)))
    .leftJoin(publishedRevision, eq(publishedRevision.id, publications.revisionId))
}

export type RevisionRow = Awaited<ReturnType<typeof revisionRows>>[number]

export function summary(row: RevisionRow): ApplicationSummary {
  const { revision } = row
  return {
    id: row.id, version: row.version, revisionId: revision.id, revisionNumber: revision.revisionNumber,
    status: revision.status, model: revision.model, brand: revision.brand, updatedAt: revision.updatedAt.toISOString(),
    publishedRevisionNumber: row.publishedRevisionNumber,
    availability: row.availability,
    moderationReason: row.moderationReason,
    archived: row.publishedRevisionNumber === null && (row.archived || row.availability === 'sold'),
  }
}

export async function findRevision(db: ApplicationReader, filter: SQL) {
  const [row] = await revisionRows(db).where(filter).limit(1)
  if (!row) throw new ApiError(404, 'not_found')
  return row
}

export function privateMediaItems(db: ApplicationReader, row: RevisionRow, purpose?: MediaPurpose) {
  const photo = eq(revisionMedia.purpose, 'photo')
  const video = and(eq(revisionMedia.purpose, 'video'), eq(mediaAssets.mimeType, applicationMediaTypes.video))
  return db.select({ id: revisionMedia.assetId, position: revisionMedia.position, purpose: revisionMedia.purpose }).from(revisionMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, revisionMedia.assetId))
    .innerJoin(applicationMedia, eq(applicationMedia.assetId, mediaAssets.id))
    .where(and(
      eq(revisionMedia.revisionId, row.revision.id), eq(mediaAssets.ownerId, row.ownerId),
      purpose === 'photo' ? photo : purpose === 'video' ? video : or(photo, video),
      eq(mediaAssets.status, 'ready'), eq(applicationMedia.visibility, 'private'),
    )).orderBy(asc(revisionMedia.position), asc(revisionMedia.assetId))
}

export async function privateMedia(db: ApplicationReader, row: RevisionRow, assetId: string, purpose: MediaPurpose) {
  const [item] = await db.select({ bytes: applicationMedia.bytes }).from(revisionMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, revisionMedia.assetId))
    .innerJoin(applicationMedia, eq(applicationMedia.assetId, mediaAssets.id))
    .where(and(
      eq(revisionMedia.revisionId, row.revision.id), eq(revisionMedia.purpose, purpose),
      purpose === 'video' ? eq(mediaAssets.mimeType, applicationMediaTypes.video) : undefined,
      eq(mediaAssets.id, assetId), eq(mediaAssets.ownerId, row.ownerId),
      eq(mediaAssets.status, 'ready'), eq(applicationMedia.visibility, 'private'),
    )).limit(1)
  if (!item) throw new ApiError(404, 'not_found')
  return item.bytes
}

export function revisionCheck(db: ApplicationReader, revisionId: string, expertId?: string) {
  return db.select().from(checks).where(and(isNull(checks.releasedAt), eq(checks.revisionId, revisionId),
    expertId ? eq(checks.expertId, expertId) : undefined)).orderBy(desc(checks.createdAt), desc(checks.id)).limit(1)
}

async function closedDecision(
  db: ApplicationReader, revisionId: string, expertId?: string,
): Promise<Application['decision']> {
  const [decision] = await revisionCheck(db, revisionId, expertId)
  if (!decision?.closedAt || !decision.result) return null
  const [event] = await db.select({ reason: listingStatusEvents.reason }).from(listingStatusEvents)
    .where(and(eq(listingStatusEvents.checkId, decision.id), eq(listingStatusEvents.toStatus, decision.result),
      isNull(listingStatusEvents.publicationAction)))
    .orderBy(desc(listingStatusEvents.occurredAt)).limit(1)
  return {
    date: decision.closedAt.toISOString(), method: decision.method, checklistVersion: decision.checklistVersion,
    result: decision.result, features: decision.inspectedFeatures,
    note: event?.reason ?? decision.publicSummary, limitations: decision.limitations,
  }
}

export async function detail(
  db: ApplicationReader, row: RevisionRow, sellerHosts: string[], expertId?: string,
): Promise<Application> {
  const { model, brand, category, priceKopecks, size, condition, city, tags, sellerUrl,
    description, shipsOutsideAvito } = row.revision
  const media = await privateMediaItems(db, row)
  const video = media.find(({ purpose }) => purpose === 'video')
  const decision = await closedDecision(db, row.revision.id, expertId)
  const previousNumber = row.revision.revisionNumber - 1
  let previousDecision: Application['previousDecision']
  if (!decision && !expertId && previousNumber > 0) {
    const [previous] = await db.select({ id: listingRevisions.id }).from(listingRevisions).where(and(
      eq(listingRevisions.listingId, row.id), eq(listingRevisions.revisionNumber, previousNumber),
      eq(listingRevisions.status, 'changes_requested'),
    ))
    const requested = previous && await closedDecision(db, previous.id)
    if (requested) previousDecision = { revisionNumber: previousNumber, decision: requested }
  }
  return {
    ...summary(row),
    fields: { model, brand, category, priceKopecks, size, condition, city, tags, sellerUrl, description, shipsOutsideAvito },
    photos: media.filter(({ purpose }) => purpose === 'photo').map(({ id }) => ({ id })),
    video: video ? { id: video.id } : null,
    decision, previousDecision, sellerHosts,
    priceHistory: expertId ? undefined : await publishedPrices(db, row.id),
  }
}

async function publishedPrices(db: ApplicationReader, id: string) {
  const prices = await db.select({
    date: publications.publishedAt,
    priceKopecks: listingRevisions.priceKopecks,
    currency: listingRevisions.currency,
  }).from(publications).innerJoin(listingRevisions, eq(listingRevisions.id, publications.revisionId))
    .where(and(eq(publications.listingId, id), isNotNull(listingRevisions.priceKopecks)))
    .orderBy(desc(publications.publishedAt), desc(publications.id)).limit(100)
  return prices.flatMap((price, index) => {
    const older = prices[index + 1]
    if (price.priceKopecks === null || (price.priceKopecks === older?.priceKopecks && price.currency === older.currency)) return []
    return [{ ...price, priceKopecks: price.priceKopecks, date: price.date.toISOString() }]
  })
}

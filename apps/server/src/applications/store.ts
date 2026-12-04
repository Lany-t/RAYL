import { schema } from '@rayl/database'
import type { Database, DatabaseTransaction } from '@rayl/database'
import { photoChecklist, photoLimits, videoReviewLimitations } from '@rayl/shared'
import type { Application, ApplicationStatus, DraftFields, ReviewDecision, SellerProfileEdit } from '@rayl/shared'
import { and, desc, DrizzleQueryError, eq, exists, isNull, ne, notExists, or, sql } from 'drizzle-orm'
import { lockCurrentRole } from '../auth/roles.js'
import { allowedSellerLink } from '../catalog/store.js'
import { ApiError } from '../errors.js'
import { storeMedia } from './media.js'
import type { MediaPurpose } from './media.js'
import { normalizePhoto, publicDerivative } from './photos.js'
import { withdrawActive } from './publication.js'
import { detail, findRevision, privateMedia, privateMediaItems, revisionCheck, revisionRows, summary } from './queries.js'
import type { RevisionRow } from './queries.js'
import { normalizeVideo } from './video.js'

const { auditEvents, checkMedia, checks, listingRevisions, listings, listingStatusEvents,
  mediaAssets, publications, reports, revisionMedia, users } = schema
type Transaction = DatabaseTransaction
type Actor = { id: string; requestId: string }
type Revision = RevisionRow['revision']
// PostgreSQL requires read-write transactions for the role row locks.
const consistentRead = { isolationLevel: 'repeatable read', accessMode: 'read write' } as const
const currentRevision = eq(listingRevisions.id, listings.workingRevisionId)
const invalidTransition = () => new ApiError(409, 'invalid_transition')
const notFound = () => new ApiError(404, 'not_found')

function requireStatus(row: RevisionRow, ...allowed: ApplicationStatus[]) {
  if (!allowed.includes(row.revision.status)) throw invalidTransition()
}

function audit(tx: Transaction, actor: Actor, objectType: 'listing' | 'listing_revision', objectId: string, action: string) {
  return tx.insert(auditEvents).values({ actorId: actor.id, objectType, objectId, action, requestId: actor.requestId })
}

async function transition(
  tx: Transaction, actor: Actor, revision: Revision, toStatus: ApplicationStatus,
  decision?: { checkId: string; reason?: string },
) {
  await tx.update(listingRevisions).set({ status: toStatus }).where(eq(listingRevisions.id, revision.id))
  await tx.insert(listingStatusEvents).values({
    revisionId: revision.id, actorId: actor.id, fromStatus: revision.status, toStatus, ...decision,
  })
}

export function applicationsStore(db: Database, sellerHosts: ReadonlySet<string>, ffmpeg = 'ffmpeg') {
  const hosts = [...sellerHosts].sort()
  const owned = (id: string, ownerId: string) => and(eq(listings.id, id), eq(listings.ownerId, ownerId), currentRevision)!
  const expertTarget = (id: string, expertId: string) =>
    and(eq(listingRevisions.id, id), ne(listings.ownerId, expertId))!
  const assigned = (tx: Transaction, expertId: string) => exists(
    tx.select({ id: checks.id }).from(checks)
      .where(and(isNull(checks.releasedAt), eq(checks.revisionId, listingRevisions.id), eq(checks.expertId, expertId))),
  )

  function readWithRole<T>(
    userId: string, role: 'seller' | 'expert', read: (tx: Transaction) => Promise<T>, config?: typeof consistentRead,
  ) {
    const run = () => db.transaction(async (tx) => {
      await lockCurrentRole(tx, userId, role)
      return read(tx)
    }, config)
    if (!config) return run()

    return run().catch((error: unknown) => {
      const cause = error instanceof DrizzleQueryError ? error.cause : error
      if (!(cause instanceof Error && 'code' in cause && cause.code === '40001')) throw error
      // A concurrent update can invalidate the snapshot while the role rows are being locked.
      return run()
    })
  }

  async function ownerMutation(
    id: string, version: number, actor: Actor, change: (tx: Transaction, row: RevisionRow) => Promise<void>,
  ) {
    return db.transaction(async (tx) => {
      await lockCurrentRole(tx, actor.id, 'seller')
      const [listing] = await tx.select({ version: listings.version }).from(listings)
        .where(and(eq(listings.id, id), eq(listings.ownerId, actor.id))).for('update')
      if (!listing) throw notFound()
      if (listing.version !== version) throw new ApiError(409, 'version_conflict')
      const row = await findRevision(tx, owned(id, actor.id))
      await change(tx, row)
      return finish(tx, id, owned(id, actor.id), hosts)
    })
  }

  async function expertMutation(
    id: string, version: number, actor: Actor,
    change: (tx: Transaction, row: RevisionRow) => Promise<void>, claim = false,
  ) {
    const filter = expertTarget(id, actor.id)
    return db.transaction(async (tx) => {
      await lockCurrentRole(tx, actor.id, 'expert')
      const [listing] = await tx.select({ id: listings.id, version: listings.version }).from(listings)
        .innerJoin(listingRevisions, eq(listingRevisions.listingId, listings.id))
        .where(filter).for('update', { of: listings })
      if (!listing) throw notFound()
      if (!claim) {
        const [check] = await revisionCheck(tx, id, actor.id)
        if (!check) throw notFound()
      }
      if (listing.version !== version) throw new ApiError(409, 'version_conflict')
      const row = await findRevision(tx, filter)
      if (row.workingRevisionId !== id) throw invalidTransition()
      await change(tx, row)
      return finish(tx, listing.id, filter, [], actor.id)
    })
  }

  async function finish(tx: Transaction, id: string, filter: ReturnType<typeof owned>, allowedHosts: string[], expertId?: string) {
    await tx.update(listings).set({ version: sql`${listings.version} + 1` }).where(eq(listings.id, id))
    const row = await findRevision(tx, filter)
    await tx.update(listingRevisions).set({ updatedAt: new Date() }).where(eq(listingRevisions.id, row.revision.id))
    return detail(tx, await findRevision(tx, filter), allowedHosts, expertId)
  }

  async function newDraft(tx: Transaction, id: string, actor: Actor, previousRow?: RevisionRow, duplicate = false) {
    const previous = previousRow?.revision
    const [draft] = await tx.insert(listingRevisions).values({
      listingId: id, revisionNumber: duplicate ? 1 : (previous?.revisionNumber ?? 0) + 1,
      model: previous?.model, brand: previous?.brand, category: previous?.category,
      priceKopecks: previous?.priceKopecks, currency: previous?.currency, size: previous?.size,
      condition: previous?.condition, city: previous?.city, tags: previous?.tags, sellerUrl: duplicate ? null : previous?.sellerUrl,
      description: previous?.description, shipsOutsideAvito: previous?.shipsOutsideAvito,
    }).returning({ id: listingRevisions.id })
    const links = !duplicate && previousRow ? await privateMediaItems(tx, previousRow) : []
    if (links?.length) {
      await tx.insert(revisionMedia).values(links.map(({ id: assetId, position, purpose }) => ({
        assetId, position, revisionId: draft.id, purpose,
      })))
    }
    await tx.update(listings).set({ workingRevisionId: draft.id }).where(eq(listings.id, id))
    await tx.insert(listingStatusEvents).values({
      revisionId: draft.id, actorId: actor.id, toStatus: 'draft',
      reason: duplicate ? 'listing_duplicated' : previous ? 'revision_created' : null,
    })
  }

  return {
    sellerProfile(ownerId: string) {
      return readWithRole(ownerId, 'seller', async (tx) => {
        const [profile] = await tx.select({
          displayName: sql<string>`coalesce(${users.publicDisplayName}, ${users.displayName})`,
          publicNickname: users.publicNickname,
        }).from(users).where(eq(users.id, ownerId))
        if (!profile) throw notFound()
        return profile
      })
    },
    updateSellerProfile(ownerId: string, profile: SellerProfileEdit) {
      return db.transaction(async (tx) => {
        await lockCurrentRole(tx, ownerId, 'seller', true)
        await tx.update(users).set({ publicDisplayName: profile.displayName, publicNickname: profile.publicNickname })
          .where(eq(users.id, ownerId))
        return profile
      })
    },
    sellerList(ownerId: string) {
      return readWithRole(ownerId, 'seller', async (tx) => {
        const rows = await revisionRows(tx).where(and(eq(listings.ownerId, ownerId), currentRevision))
          .orderBy(desc(listingRevisions.updatedAt), desc(listingRevisions.id))
        return { items: rows.map(summary) }
      })
    },
    sellerDetail(id: string, ownerId: string) {
      return readWithRole(ownerId, 'seller', async (tx) => detail(tx, await findRevision(tx, owned(id, ownerId)), hosts), consistentRead)
    },
    sellerMedia(id: string, assetId: string, ownerId: string, purpose: MediaPurpose) {
      return readWithRole(ownerId, 'seller', async (tx) =>
        privateMedia(tx, await findRevision(tx, owned(id, ownerId)), assetId, purpose), consistentRead)
    },
    async create(id: string, actor: Actor) {
      return db.transaction(async (tx) => {
        await lockCurrentRole(tx, actor.id, 'seller')
        const [created] = await tx.insert(listings).values({ id, ownerId: actor.id }).onConflictDoNothing()
          .returning({ id: listings.id })
        if (created) await newDraft(tx, id, actor)
        return detail(tx, await findRevision(tx, owned(id, actor.id)), hosts)
      })
    },
    async duplicate(sourceId: string, id: string, actor: Actor) {
      if (sourceId === id) throw new ApiError(400, 'bad_request')
      return db.transaction(async (tx) => {
        await lockCurrentRole(tx, actor.id, 'seller')
        const source = await findRevision(tx, owned(sourceId, actor.id))
        const [created] = await tx.insert(listings).values({ id, ownerId: actor.id }).onConflictDoNothing()
          .returning({ id: listings.id })
        if (created) {
          await newDraft(tx, id, actor, source, true)
          await audit(tx, actor, 'listing', id, 'duplicate')
        }
        return detail(tx, await findRevision(tx, owned(id, actor.id)), hosts)
      })
    },
    availability(id: string, version: number, availability: NonNullable<Application['availability']>, actor: Actor) {
      return ownerMutation(id, version, actor, async (tx, row) => {
        if (row.availability === availability || row.publishedRevisionNumber === null) throw invalidTransition()
        if (availability === 'sold' && !await withdrawActive(tx, actor, id, new Date())) throw invalidTransition()
        await tx.update(listings).set({ availability }).where(eq(listings.id, id))
        await audit(tx, actor, 'listing', id, 'availability_' + availability)
      })
    },
    save(id: string, version: number, actor: Actor, fields: DraftFields) {
      return ownerMutation(id, version, actor, async (tx, row) => {
        requireStatus(row, 'draft')
        const sellerUrl = allowedSellerLink(fields.sellerUrl, sellerHosts)
        if (fields.sellerUrl && !sellerUrl) throw new ApiError(400, 'seller_url_not_allowed')
        await tx.update(listingRevisions).set({ ...fields, sellerUrl }).where(eq(listingRevisions.id, row.revision.id))
      })
    },
    upload(id: string, version: number, actor: Actor, bytes: Buffer) {
      return ownerMutation(id, version, actor, async (tx, row) => {
        requireStatus(row, 'draft')
        if ((await privateMediaItems(tx, row, 'photo')).length >= photoLimits.count) throw new ApiError(400, 'photo_limit')
        const [last] = await tx.select({ position: revisionMedia.position }).from(revisionMedia)
          .where(and(eq(revisionMedia.revisionId, row.revision.id), eq(revisionMedia.purpose, 'photo')))
          .orderBy(desc(revisionMedia.position)).limit(1)
        const photo = await normalizePhoto(bytes)
        const assetId = await storeMedia(tx, actor.id, photo, 'photo', 'private')
        await tx.insert(revisionMedia).values({
          revisionId: row.revision.id, assetId, purpose: 'photo', position: (last?.position ?? -1) + 1,
        })
      })
    },
    uploadVideo(id: string, version: number, actor: Actor, bytes: Buffer) {
      return ownerMutation(id, version, actor, async (tx, row) => {
        requireStatus(row, 'draft')
        if ((await privateMediaItems(tx, row, 'video')).length) throw new ApiError(400, 'video_limit')
        const video = await normalizeVideo(ffmpeg, bytes, 'private')
        const assetId = await storeMedia(tx, actor.id, video, 'video', 'private')
        await tx.insert(revisionMedia).values({ revisionId: row.revision.id, assetId, purpose: 'video', position: 0 })
      })
    },
    removeMedia(id: string, version: number, actor: Actor, assetId: string, purpose: MediaPurpose) {
      return ownerMutation(id, version, actor, async (tx, row) => {
        requireStatus(row, 'draft')
        if (!(await privateMediaItems(tx, row, purpose)).some(({ id }) => id === assetId)) throw notFound()
        await tx.delete(revisionMedia).where(and(eq(revisionMedia.revisionId, row.revision.id), eq(revisionMedia.assetId, assetId)))
        await tx.delete(mediaAssets).where(and(eq(mediaAssets.id, assetId),
          notExists(tx.select({ id: revisionMedia.assetId }).from(revisionMedia).where(eq(revisionMedia.assetId, assetId))),
          notExists(tx.select({ id: checkMedia.sourceAssetId }).from(checkMedia).where(
            or(eq(checkMedia.sourceAssetId, assetId), eq(checkMedia.publicAssetId, assetId)))),
        ))
      })
    },
    submit(id: string, version: number, actor: Actor) {
      return ownerMutation(id, version, actor, async (tx, row) => {
        requireStatus(row, 'draft')
        const { model, brand, category, priceKopecks, size, condition, city, sellerUrl } = row.revision
        if (!model || !brand || !category || !priceKopecks || !size || !condition || !city || !sellerUrl ||
          !(await privateMediaItems(tx, row, 'photo')).length) {
          throw new ApiError(400, 'incomplete_draft')
        }
        if (!allowedSellerLink(sellerUrl, sellerHosts)) throw new ApiError(400, 'seller_url_not_allowed')
        await transition(tx, actor, row.revision, 'submitted')
      })
    },
    revise(id: string, version: number, actor: Actor) {
      return ownerMutation(id, version, actor, async (tx, row) => {
        requireStatus(row, 'changes_requested', 'approved', 'rejected')
        await newDraft(tx, id, actor, row)
      })
    },
    publish(id: string, version: number, actor: Actor) {
      return ownerMutation(id, version, actor, async (tx, row) => {
        requireStatus(row, 'approved')
        if (row.moderationReason) throw new ApiError(409, 'moderated_revision')
        const [moderation] = await tx.select({ id: reports.id }).from(reports)
          .innerJoin(publications, eq(publications.id, reports.publicationId))
          .where(and(eq(publications.revisionId, row.revision.id), eq(reports.outcome, 'withdraw'))).limit(1)
        if (moderation) throw new ApiError(409, 'moderated_revision')
        if (row.publishedRevisionNumber === row.revision.revisionNumber) throw invalidTransition()
        const [approval] = await tx.select({ id: checks.id }).from(checks)
          .where(and(eq(checks.revisionId, row.revision.id), eq(checks.result, 'approved')))
          .orderBy(desc(checks.closedAt), desc(checks.id)).limit(1)
        if (!approval) throw invalidTransition()
        const now = new Date()
        await withdrawActive(tx, actor, id, now)
        if (row.availability === 'sold') await tx.update(listings).set({ availability: 'available' }).where(eq(listings.id, id))
        await tx.insert(publications).values({ listingId: id, revisionId: row.revision.id, checkId: approval.id, publishedAt: now })
        await tx.insert(listingStatusEvents).values({
          revisionId: row.revision.id, actorId: actor.id, fromStatus: 'approved', toStatus: 'approved',
          checkId: approval.id, publicationAction: 'published',
        })
        await audit(tx, actor, 'listing', id, 'publish')
      })
    },
    withdraw(id: string, version: number, actor: Actor) {
      return ownerMutation(id, version, actor, async (tx) => {
        if (!await withdrawActive(tx, actor, id, new Date())) throw invalidTransition()
      })
    },
    expertList(expertId: string) {
      return readWithRole(expertId, 'expert', async (tx) => {
        const existingCheck = tx.select({ id: checks.id }).from(checks)
          .where(and(eq(checks.revisionId, listingRevisions.id), isNull(checks.releasedAt)))
        const rows = await revisionRows(tx).where(and(ne(listings.ownerId, expertId), or(
          and(eq(listingRevisions.status, 'submitted'), currentRevision, notExists(existingCheck)), assigned(tx, expertId),
        ))).orderBy(sql`CASE ${listingRevisions.status} WHEN 'in_review' THEN 0 WHEN 'submitted' THEN 1 ELSE 2 END`,
          desc(listingRevisions.updatedAt), desc(listingRevisions.id))
        return { items: rows.map(summary) }
      })
    },
    expertDetail(id: string, expertId: string) {
      return readWithRole(expertId, 'expert', async (tx) => {
        const [check] = await revisionCheck(tx, id, expertId)
        if (!check) throw notFound()
        return detail(tx, await findRevision(tx, expertTarget(id, expertId)), [], expertId)
      }, consistentRead)
    },
    expertMedia(id: string, assetId: string, expertId: string, purpose: MediaPurpose) {
      return readWithRole(expertId, 'expert', async (tx) => {
        const [check] = await revisionCheck(tx, id, expertId)
        if (!check) throw notFound()
        return privateMedia(tx, await findRevision(tx, expertTarget(id, expertId)), assetId, purpose)
      }, consistentRead)
    },
    claim(id: string, version: number, actor: Actor) {
      return expertMutation(id, version, actor, async (tx, row) => {
        requireStatus(row, 'submitted')
        const [existing] = await revisionCheck(tx, id)
        if (existing) throw invalidTransition()
        const [check] = await tx.insert(checks).values({
          revisionId: id, expertId: actor.id, method: 'photo', checklistVersion: photoChecklist.version,
        }).returning({ checkId: checks.id })
        await transition(tx, actor, row.revision, 'in_review', check)
        await audit(tx, actor, 'listing_revision', id, 'claim')
      }, true)
    },
    decide(id: string, actor: Actor, decision: ReviewDecision) {
      return expertMutation(id, decision.version, actor, async (tx, row) => {
        requireStatus(row, 'in_review')
        const [check] = await revisionCheck(tx, id, actor.id)
        if (!check || check.closedAt || check.checklistVersion !== decision.checklistVersion) throw invalidTransition()
        const photoIds = new Set((await privateMediaItems(tx, row, 'photo')).map(({ id }) => id))
        const [video] = decision.reviewedVideo ? await privateMediaItems(tx, row, 'video') : []
        if ((decision.reviewedVideo && !video) || (decision.publicVideoId && decision.publicVideoId !== video?.id)) {
          throw new ApiError(400, 'bad_request')
        }
        for (const sourceAssetId of decision.publicPhotoIds) {
          if (!photoIds.has(sourceAssetId)) throw new ApiError(400, 'bad_request')
        }
        for (const sourceAssetId of decision.publicPhotoIds) {
          const derivative = await publicDerivative(await privateMedia(tx, row, sourceAssetId, 'photo'))
          const publicAssetId = await storeMedia(tx, row.ownerId, derivative, 'photo', 'public')
          await tx.insert(checkMedia).values({ checkId: check.id, sourceAssetId, publicAssetId })
        }
        if (video) {
          let publicAssetId: string | null = null
          if (decision.publicVideoId) {
            const derivative = await normalizeVideo(ffmpeg, await privateMedia(tx, row, video.id, 'video'), 'public')
            publicAssetId = await storeMedia(tx, row.ownerId, derivative, 'video', 'public')
          }
          await tx.insert(checkMedia).values({ checkId: check.id, sourceAssetId: video.id, publicAssetId })
        }
        const limitations = [video ? videoReviewLimitations : photoChecklist.limitations, decision.limitations].filter(Boolean).join('\n\n')
        await tx.update(checks).set({
          closedAt: new Date(), result: decision.result, limitations, method: video ? 'photo_video' : 'photo',
          inspectedFeatures: photoChecklist.features.filter(({ id }) => decision.features.includes(id)).map(({ label }) => label),
          publicSummary: decision.result === 'approved' ? decision.note : null,
        }).where(eq(checks.id, check.id))
        await transition(tx, actor, row.revision, decision.result, { checkId: check.id, reason: decision.note })
        await audit(tx, actor, 'listing_revision', id, decision.result)
      })
    },
  }
}

export type ApplicationsStore = ReturnType<typeof applicationsStore>

import { schema } from '@rayl/database'
import type { Database, DatabaseTransaction } from '@rayl/database'
import { buyerText, catalogPageLimit, wantedLimits } from '@rayl/shared'
import type { PaginationQuery, WantedCreate, WantedModeration } from '@rayl/shared'
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { lockCurrentRole } from '../auth/roles.js'
import type { CatalogStore } from '../catalog/store.js'
import { ApiError } from '../errors.js'

const { auditEvents, listings, users, wantedOffers, wantedRequests } = schema
type Actor = { id: string; requestId: string }
type RequestRow = typeof wantedRequests.$inferSelect
const publicFields = {
  id: wantedRequests.id, title: wantedRequests.title, category: wantedRequests.category,
  brand: wantedRequests.brand, size: wantedRequests.size, description: wantedRequests.description,
  budgetKopecks: wantedRequests.budgetKopecks, status: wantedRequests.status,
  createdAt: wantedRequests.createdAt, openedAt: wantedRequests.openedAt,
}
const notFound = () => new ApiError(404, 'not_found')
const invalidTransition = () => new ApiError(409, 'invalid_transition')
const preferenceLimit = () => new ApiError(409, 'preference_limit')
const publicOwner = eq(users.state, 'active')

function record({ createdAt, openedAt, ...fields }: Omit<RequestRow, 'buyerId'>) {
  return { ...fields, createdAt: createdAt.toISOString(), openedAt: openedAt?.toISOString() ?? null }
}

async function audit(tx: DatabaseTransaction, actor: Actor, id: string, action: string) {
  await tx.insert(auditEvents).values({ actorId: actor.id, objectType: 'wanted_request', objectId: id, action, requestId: actor.requestId })
}

export function wantedStore(db: Database, catalog: CatalogStore) {
  async function page(query: PaginationQuery, where: SQL | undefined, ...sort: SQL[]) {
    const rows = await db.select(publicFields).from(wantedRequests).innerJoin(users, eq(users.id, wantedRequests.buyerId))
      .where(where).orderBy(...sort, desc(wantedRequests.id)).limit(query.limit + 1).offset((query.page - 1) * query.limit)
    return { items: rows.slice(0, query.limit).map(record), hasNext: rows.length > query.limit && query.page < catalogPageLimit }
  }

  return {
    board(query: PaginationQuery) {
      return page(query, and(eq(wantedRequests.status, 'open'), publicOwner), desc(wantedRequests.openedAt))
    },
    mine(userId: string, query: PaginationQuery) {
      return page(query, eq(wantedRequests.buyerId, userId), desc(wantedRequests.createdAt))
    },
    moderation(status: 'pending' | 'open', query: PaginationQuery) {
      return page(query, eq(wantedRequests.status, status), asc(wantedRequests.createdAt))
    },

    async getPublic(id: string) {
      const [listing] = await db.select(publicFields).from(wantedRequests).innerJoin(users, eq(users.id, wantedRequests.buyerId))
        .where(and(eq(wantedRequests.id, id), eq(wantedRequests.status, 'open'), publicOwner))
      if (!listing) throw notFound()
      return record(listing)
    },

    async owned(id: string, userId: string) {
      return db.transaction(async (tx) => {
        const [request] = await tx.select(publicFields).from(wantedRequests)
          .where(and(eq(wantedRequests.id, id), eq(wantedRequests.buyerId, userId)))
        if (!request) throw notFound()
        const offers = await tx.select({ id: wantedOffers.listingId }).from(wantedOffers).where(eq(wantedOffers.requestId, id))
          .orderBy(desc(wantedOffers.createdAt), desc(wantedOffers.listingId))
        const byId = new Map((await catalog.publicCards(offers.map((offer) => offer.id), tx)).map((offer) => [offer.id, offer]))
        return { ...record(request), offers: offers.flatMap(({ id: offerId }) => byId.get(offerId) ?? []) }
      }, { accessMode: 'read only', isolationLevel: 'repeatable read' })
    },

    async create(actor: Actor, input: WantedCreate) {
      return db.transaction(async (tx) => {
        await lockCurrentRole(tx, actor.id, 'buyer', true)
        const [existing] = await tx.select(publicFields).from(wantedRequests)
          .where(and(eq(wantedRequests.id, input.id), eq(wantedRequests.buyerId, actor.id)))
        if (existing) return record(existing)
        const [{ total }] = await tx.select({ total: count() }).from(wantedRequests)
          .where(and(eq(wantedRequests.buyerId, actor.id), inArray(wantedRequests.status, ['pending', 'open'])))
        if (total >= wantedLimits.active) throw preferenceLimit()
        const [request] = await tx.insert(wantedRequests).values({ ...input, buyerId: actor.id })
          .onConflictDoNothing().returning(publicFields)
        if (!request) throw notFound()
        await audit(tx, actor, request.id, 'submit')
        return record(request)
      })
    },

    async close(id: string, actor: Actor) {
      return db.transaction(async (tx) => {
        await lockCurrentRole(tx, actor.id, 'buyer')
        const [request] = await tx.select(publicFields).from(wantedRequests)
          .where(and(eq(wantedRequests.id, id), eq(wantedRequests.buyerId, actor.id))).for('update')
        if (!request) throw notFound()
        if (request.status === 'closed') return record(request)
        if (request.status === 'rejected') throw invalidTransition()
        await tx.update(wantedRequests).set({ status: 'closed' }).where(eq(wantedRequests.id, id))
        await audit(tx, actor, id, 'close')
        return record({ ...request, status: 'closed' })
      })
    },

    async decide(id: string, actor: Actor, decision: WantedModeration) {
      return db.transaction(async (tx) => {
        await lockCurrentRole(tx, actor.id, 'moderator')
        const [request] = await tx.select(publicFields).from(wantedRequests).where(eq(wantedRequests.id, id)).for('update')
        if (!request) throw notFound()
        if (request.status === decision) return record(request)
        if (request.status !== 'pending' && !(request.status === 'open' && decision === 'rejected')) throw invalidTransition()
        const openedAt = decision === 'open' ? new Date() : request.openedAt
        await tx.update(wantedRequests).set({ status: decision, openedAt }).where(eq(wantedRequests.id, id))
        await audit(tx, actor, id, decision === 'open' ? 'publish' : 'reject')
        return record({ ...request, status: decision, openedAt })
      })
    },

    async offer(requestId: string, listingId: string, sellerId: string) {
      await db.transaction(async (tx) => {
        await lockCurrentRole(tx, sellerId, 'seller')
        const [request] = await tx.select({
          ...publicFields, buyerId: wantedRequests.buyerId,
        }).from(wantedRequests).innerJoin(users, eq(users.id, wantedRequests.buyerId))
          .where(and(eq(wantedRequests.id, requestId), eq(wantedRequests.status, 'open'), publicOwner))
          .for('update', { of: wantedRequests })
        if (!request) throw notFound()
        if (request.buyerId === sellerId) throw invalidTransition()
        const [listing] = await tx.select({ id: listings.id }).from(listings)
          .where(and(eq(listings.id, listingId), eq(listings.ownerId, sellerId)))
        if (!listing) throw notFound()
        const target = and(eq(wantedOffers.listingId, listingId), eq(wantedOffers.requestId, requestId))
        if ((await tx.select({ id: wantedOffers.listingId }).from(wantedOffers).where(target)).length) return
        const [card] = await catalog.publicCards([listingId], tx)
        if (!card || card.availability !== 'available') throw notFound()
        if (card.category !== request.category || (request.brand && buyerText(card.brand ?? '') !== buyerText(request.brand))
          || (request.size && buyerText(card.size ?? '') !== buyerText(request.size))
          || (request.budgetKopecks !== null && (card.currency !== 'RUB' || card.priceKopecks === null || card.priceKopecks > request.budgetKopecks))) {
          throw new ApiError(400, 'bad_request')
        }
        const [{ total }] = await tx.select({ total: count() }).from(wantedOffers).where(eq(wantedOffers.requestId, requestId))
        if (total >= wantedLimits.offers) throw preferenceLimit()
        await tx.insert(wantedOffers).values({ listingId, requestId })
      })
    },
  }
}

export type WantedStore = ReturnType<typeof wantedStore>

import { randomUUID } from 'node:crypto'
import { schema } from '@rayl/database'
import type { Database } from '@rayl/database'
import { wishlistLimits } from '@rayl/shared'
import type { WishlistCommand } from '@rayl/shared'
import { and, count, desc, eq, inArray } from 'drizzle-orm'
import { ApiError } from '../errors.js'
import type { CatalogStore } from './store.js'

const { users, wishlistItems, wishlists, wishlistVotes } = schema
const ownerFields = { id: wishlists.id, title: wishlists.title, shareToken: wishlists.shareToken }
const reading = { accessMode: 'read only', isolationLevel: 'repeatable read' } as const
const notFound = () => new ApiError(404, 'not_found')
const limitReached = () => new ApiError(409, 'preference_limit')
const owns = (id: string, userId: string) => and(eq(wishlists.id, id), eq(wishlists.ownerId, userId))

export function wishlistStore(db: Database, catalog: CatalogStore) {
  async function items(connection: Pick<Database, 'select'>, wishlistId: string) {
    const rows = await connection.select({ id: wishlistItems.listingId }).from(wishlistItems)
      .where(eq(wishlistItems.wishlistId, wishlistId)).orderBy(desc(wishlistItems.addedAt), desc(wishlistItems.listingId))
    const cards = await catalog.publicCards(rows.map(({ id }) => id), connection)
    const byId = new Map(cards.map((card) => [card.id, card]))
    return rows.map(({ id }) => ({ id, card: byId.get(id) ?? null }))
  }

  async function detail(connection: Pick<Database, 'select'>, id: string, userId: string) {
    const [list] = await connection.select(ownerFields).from(wishlists).where(owns(id, userId))
    if (!list) throw notFound()
    const entries = await items(connection, id)
    return { ...list, count: entries.length, items: entries }
  }

  function sharedQuery(connection: Pick<Database, 'select'>, token: string) {
    return connection.select({ id: wishlists.id, title: wishlists.title }).from(wishlists)
      .innerJoin(users, eq(wishlists.ownerId, users.id))
      .where(and(eq(wishlists.shareToken, token), eq(users.state, 'active')))
  }

  async function shared(connection: Pick<Database, 'select'>, list: { id: string; title: string }, viewerId?: string) {
    const cards = (await items(connection, list.id)).flatMap(({ card }) => card ? [card] : [])
    const ids = cards.map(({ id }) => id)
    if (!ids.length) return { title: list.title, items: cards, votes: [], votedFor: null }
    const eligible = and(eq(wishlistVotes.wishlistId, list.id), inArray(wishlistVotes.listingId, ids))
    const votes = await connection.select({ id: wishlistVotes.listingId, count: count() }).from(wishlistVotes)
      .innerJoin(users, eq(users.id, wishlistVotes.voterId)).where(and(eligible, eq(users.state, 'active')))
      .groupBy(wishlistVotes.listingId)
    const [own] = viewerId ? await connection.select({ id: wishlistVotes.listingId }).from(wishlistVotes)
      .where(and(eligible, eq(wishlistVotes.voterId, viewerId))) : []
    return { title: list.title, items: cards, votes, votedFor: own?.id ?? null }
  }

  return {
    async list(userId: string) {
      const rows = await db.select({ ...ownerFields, count: count(wishlistItems.listingId) })
        .from(wishlists).leftJoin(wishlistItems, eq(wishlistItems.wishlistId, wishlists.id))
        .where(eq(wishlists.ownerId, userId)).groupBy(wishlists.id).orderBy(desc(wishlists.createdAt), desc(wishlists.id))
      return { items: rows }
    },

    get(id: string, userId: string) {
      return db.transaction((tx) => detail(tx, id, userId), reading)
    },

    async getShared(token: string, viewerId?: string) {
      return db.transaction(async (tx) => {
        const [list] = await sharedQuery(tx, token)
        if (!list) throw notFound()
        return shared(tx, list, viewerId)
      }, reading)
    },

    async vote(token: string, voterId: string, listingId: string | null) {
      return db.transaction(async (tx) => {
        const [list] = await sharedQuery(tx, token).for('update', { of: wishlists })
        if (!list) throw notFound()
        const target = and(eq(wishlistVotes.wishlistId, list.id), eq(wishlistVotes.voterId, voterId))
        if (listingId) {
          const [saved] = await tx.select({ id: wishlistItems.listingId }).from(wishlistItems)
            .where(and(eq(wishlistItems.wishlistId, list.id), eq(wishlistItems.listingId, listingId)))
          if (!saved || !(await catalog.publicCards([listingId], tx)).length) throw notFound()
          await tx.insert(wishlistVotes).values({ wishlistId: list.id, voterId, listingId }).onConflictDoUpdate({
            target: [wishlistVotes.wishlistId, wishlistVotes.voterId], set: { listingId },
          })
        } else {
          await tx.delete(wishlistVotes).where(target)
        }
        return shared(tx, list, voterId)
      })
    },
    async create(id: string, userId: string, title: string) {
      return db.transaction(async (tx) => {
        const [owner] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, userId), eq(users.state, 'active')))
          .for('no key update')
        if (!owner) throw notFound()
        const [existing] = await tx.select({ id: wishlists.id }).from(wishlists).where(owns(id, userId))
        if (!existing) {
          const [{ total }] = await tx.select({ total: count() }).from(wishlists).where(eq(wishlists.ownerId, userId))
          if (total >= wishlistLimits.lists) throw limitReached()
          await tx.insert(wishlists).values({ id, ownerId: userId, title }).onConflictDoNothing()
        }
        return detail(tx, id, userId)
      })
    },

    async update(id: string, userId: string, command: WishlistCommand) {
      return db.transaction(async (tx) => {
        const [list] = await tx.select(ownerFields).from(wishlists).where(owns(id, userId)).for('update')
        if (!list) throw notFound()
        if (command.type === 'rename') {
          await tx.update(wishlists).set({ title: command.title }).where(eq(wishlists.id, id))
        } else if (command.type === 'share') {
          await tx.update(wishlists).set({ shareToken: command.enabled ? list.shareToken ?? randomUUID() : null })
            .where(eq(wishlists.id, id))
        } else {
          const target = and(eq(wishlistItems.wishlistId, id), eq(wishlistItems.listingId, command.listingId))
          if (command.enabled) {
            const [existing] = await tx.select({ id: wishlistItems.listingId }).from(wishlistItems).where(target)
            if (!existing) {
              const [{ total }] = await tx.select({ total: count() }).from(wishlistItems).where(eq(wishlistItems.wishlistId, id))
              if (total >= wishlistLimits.items) throw limitReached()
              if (!(await catalog.publicCards([command.listingId], tx)).length) throw notFound()
              await tx.insert(wishlistItems).values({ wishlistId: id, listingId: command.listingId })
            }
          } else {
            await tx.delete(wishlistItems).where(target)
          }
        }
        return detail(tx, id, userId)
      })
    },

    async remove(id: string, userId: string) {
      await db.delete(wishlists).where(owns(id, userId))
    },
  }
}

export type WishlistStore = ReturnType<typeof wishlistStore>

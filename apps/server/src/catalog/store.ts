import { schema } from '@rayl/database'
import type { Database } from '@rayl/database'
import { alias } from 'drizzle-orm/pg-core'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { and, asc, count, desc, eq, exists, gte, inArray, isNotNull, isNull, lt, lte, ne, notExists, notInArray, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { buyerStateSchema, catalogPageLimit, changeBuyerState, emptyBuyerState, publicImageTypes, publicMediaTypes } from '@rayl/shared'
import type { BuyerCommand, BuyerState, CatalogFilters, CatalogQuery, ListingActivity, ListingCard, PaginationQuery } from '@rayl/shared'
import { ApiError } from '../errors.js'
import { recordEvent, searchDetails } from '../insights/events.js'

const { applicationMedia, buyerNotificationDeliveries, buyerPreferences, checkMedia, checks, favorites, listingDailyMetrics, listingRevisions, listings, mediaAssets,
  publications, revisionMedia, userRoles, users } = schema
const original = alias(checkMedia, 'original_check_media')
const earlierPublication = alias(publications, 'earlier_publication')
const earlierRevision = alias(listingRevisions, 'earlier_revision')
const publicName = sql<string>`coalesce(${users.publicDisplayName}, ${users.displayName})`.as('seller_display_name')
const sellerFields = { id: users.id, displayName: publicName, publicNickname: users.publicNickname }

export function allowedSellerLink(value: string | null, hosts: ReadonlySet<string>) {
  const url = value ? URL.parse(value) : null
  return url?.protocol === 'https:' && !url.username && !url.password && !url.port && hosts.has(url.hostname)
    ? url.href : null
}

export function catalogStore(db: Database, sellerHosts: ReadonlySet<string> = new Set()) {
  const derivatives = db.select({ id: mediaAssets.id, mimeType: mediaAssets.mimeType, checkId: checkMedia.checkId })
    .from(checkMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, checkMedia.publicAssetId))
    .where(and(
      eq(mediaAssets.status, 'ready'),
      inArray(mediaAssets.mimeType, publicMediaTypes),
      notExists(db.select({ id: applicationMedia.assetId }).from(applicationMedia)
        .where(and(eq(applicationMedia.assetId, mediaAssets.id), eq(applicationMedia.visibility, 'private')))),
      notExists(db.select({ id: original.sourceAssetId }).from(original).where(eq(original.sourceAssetId, mediaAssets.id))),
      notExists(db.select({ id: revisionMedia.assetId }).from(revisionMedia).where(eq(revisionMedia.assetId, mediaAssets.id))),
    )).as('approved_media')

  const live = db.select({
    id: publications.listingId,
    publicationId: publications.id,
    revisionNumber: listingRevisions.revisionNumber,
    revisionId: publications.revisionId,
    checkId: publications.checkId,
    sellerId: listings.ownerId,
    availability: listings.availability,
    displayName: publicName,
    publicNickname: users.publicNickname,
    sellerUrl: listingRevisions.sellerUrl,
    description: listingRevisions.description,
    shipsOutsideAvito: listingRevisions.shipsOutsideAvito,
    model: listingRevisions.model,
    brand: listingRevisions.brand,
    category: listingRevisions.category,
    priceKopecks: listingRevisions.priceKopecks,
    currency: listingRevisions.currency,
    size: listingRevisions.size,
    condition: listingRevisions.condition,
    city: listingRevisions.city,
    tags: listingRevisions.tags,
    publishedAt: publications.publishedAt,
  }).from(publications)
    .innerJoin(listings, eq(listings.id, publications.listingId))
    .innerJoin(listingRevisions, eq(listingRevisions.id, publications.revisionId))
    .innerJoin(users, eq(users.id, listings.ownerId))
    .where(and(isNull(publications.withdrawnAt), isNull(listings.moderationReason),
      ne(listings.availability, 'sold'), eq(users.state, 'active')))
    .as('live')

  const thumbnail = db.select({ id: derivatives.id }).from(derivatives)
    .where(and(eq(derivatives.checkId, live.checkId), inArray(derivatives.mimeType, publicImageTypes)))
    .orderBy(derivatives.id).limit(1)
  const cardFields = {
    id: live.id, model: live.model, brand: live.brand, category: live.category, priceKopecks: live.priceKopecks,
    currency: live.currency, size: live.size, condition: live.condition, city: live.city, tags: live.tags,
    availability: live.availability,
    publishedAt: live.publishedAt,
    imageId: sql<string | null>`(${thumbnail})`,
  }
  const newest = [desc(live.publishedAt), desc(live.id)] as const

  const materialUrl = (listingId: string, assetId: string) => `/api/listings/${listingId}/materials/${assetId}`
  function card({ imageId, publishedAt, ...fields }: Omit<ListingCard, 'image' | 'publishedAt'> & {
    imageId: string | null
    publishedAt: Date
  }): ListingCard {
    return { ...fields, publishedAt: publishedAt.toISOString(), image: imageId ? materialUrl(fields.id, imageId) : null }
  }

  async function page(query: PaginationQuery, filter: SQL | undefined, connection: Pick<Database, 'select'> = db) {
    const rows = await connection.select(cardFields).from(live).where(filter).orderBy(...newest)
      .limit(query.limit + 1).offset((query.page - 1) * query.limit)
    return { items: rows.slice(0, query.limit).map(card), hasNext: rows.length > query.limit && query.page < catalogPageLimit }
  }

  const normalized = (field: AnyPgColumn, value: string) =>
    sql`lower(normalize(${field}, NFKC)) = lower(normalize(${value}::text, NFKC))`

  function filter({ q, category, brand, size }: CatalogFilters) {
    const searchable = sql`normalize(concat_ws(' ', ${live.model}, ${live.brand},
      ${live.category}, CASE ${live.category} WHEN 'clothing' THEN 'одежда'
        WHEN 'shoes' THEN 'обувь' WHEN 'accessories' THEN 'аксессуары' END,
      ${live.size}, ${live.condition}, ${live.city},
      array_to_string(${live.tags}, ' ')), NFKC)`
    const words = q?.normalize('NFKC').split(/\s+/u).filter(Boolean) ?? []
    return and(
      category ? eq(live.category, category) : undefined,
      brand ? normalized(live.brand, brand) : undefined,
      size ? normalized(live.size, size) : undefined,
      ...words.map((word) => sql`strpos(lower(${searchable}), lower(${word})) > 0`),
    )
  }

  async function readBuyerState(connection: Pick<Database, 'select'>, userId: string) {
    const [row] = await connection.select({ state: buyerPreferences.state }).from(buyerPreferences)
      .where(eq(buyerPreferences.userId, userId))
    return row ? buyerStateSchema.parse(row.state) : emptyBuyerState()
  }

  function followsFilter(state: BuyerState) {
    return or(
      ...state.follows.map(({ kind, value }) => kind === 'seller' ? eq(live.sellerId, value)
        : normalized(kind === 'brand' ? live.brand : live.size, value)),
      ...state.searches.map(filter),
    )
  }

  async function publicCards(ids: string[], connection: Pick<Database, 'select'> = db) {
    if (!ids.length) return []
    const rows = await connection.select(cardFields).from(live).where(inArray(live.id, ids))
    return rows.map(card)
  }

  async function buyerLibrary(state: BuyerState, connection: Pick<Database, 'select'> = db) {
    const ids = [...new Set([...state.history, ...state.compare, ...state.hidden, ...state.prices.map(({ id }) => id)])]
    return { state, items: await publicCards(ids, connection) }
  }

  return {
    publicCards,

    list(query: CatalogQuery) {
      return page(query, filter(query))
    },

    async similar(id: string) {
      const [target] = await db.select({ category: live.category, brand: live.brand, model: live.model })
        .from(live).where(eq(live.id, id))
      if (!target) return null
      if (!target.category && !target.brand) return { items: [], hasNext: false }
      const sameBrand = target.brand ? normalized(live.brand, target.brand) : sql`false`
      const sameModel = target.model ? normalized(live.model, target.model) : sql`false`
      const rows = await db.select(cardFields).from(live).where(and(
        ne(live.id, id), or(sameBrand, target.category ? eq(live.category, target.category) : undefined),
      )).orderBy(sql`case when ${sameBrand} and ${sameModel} then 0 when ${sameBrand} then 1 else 2 end`, ...newest).limit(12)
      return { items: rows.map(card), hasNext: false }
    },

    async buyerLibrary(userId: string) {
      return buyerLibrary(await readBuyerState(db, userId))
    },

    async buyerFeed(userId: string, query: CatalogQuery, following: boolean) {
      const state = await readBuyerState(db, userId)
      const matches = following ? followsFilter(state) : undefined
      if (following && !matches) return { items: [], hasNext: false }
      return page(query, and(filter(query), matches,
        state.hidden.length ? notInArray(live.id, state.hidden) : undefined))
    },

    async priceCheck(id: string) {
      const [target] = await db.select({
        model: live.model, brand: live.brand, size: live.size, condition: live.condition, category: live.category,
        currency: live.currency,
      }).from(live).where(eq(live.id, id))
      if (!target) return null
      if (!target.model || !target.brand || !target.category) return { comparison: null }
      const [prices] = await db.select({
        count: count(),
        minKopecks: sql<number | null>`min(${live.priceKopecks})`.mapWith(Number),
        medianKopecks: sql<number | null>`round(percentile_cont(0.5) within group (order by ${live.priceKopecks}))`.mapWith(Number),
        maxKopecks: sql<number | null>`max(${live.priceKopecks})`.mapWith(Number),
      }).from(live).where(and(
        ne(live.id, id), eq(live.availability, 'available'), eq(live.currency, target.currency),
        eq(live.category, target.category), normalized(live.brand, target.brand), normalized(live.model, target.model),
        target.size ? normalized(live.size, target.size) : undefined,
        target.condition ? normalized(live.condition, target.condition) : undefined,
        isNotNull(live.priceKopecks),
      ))
      if (prices.count < 3 || prices.minKopecks === null || prices.medianKopecks === null || prices.maxKopecks === null) {
        return { comparison: null }
      }
      return { comparison: { ...prices, currency: target.currency } }
    },

    async notificationEvents(connection: Pick<Database, 'select'>, userId: string, since: Date) {
      const state = await readBuyerState(connection, userId)
      const fields = {
        listingId: live.id, model: live.model, brand: live.brand, priceKopecks: live.priceKopecks, currency: live.currency,
      }
      const eligible = and(gte(live.publishedAt, since), ne(live.sellerId, userId), eq(live.availability, 'available'),
        state.hidden.length ? notInArray(live.id, state.hidden) : undefined)
      const notSent = (key: SQL<string>) => notExists(connection.select({ key: buyerNotificationDeliveries.eventKey })
        .from(buyerNotificationDeliveries).where(and(eq(buyerNotificationDeliveries.userId, userId),
          eq(buyerNotificationDeliveries.eventKey, key))))
      const oldest = [asc(live.publishedAt), asc(live.id)] as const
      const following = followsFilter(state)
      const listingKey = sql<string>`'listing:' || ${live.id}::text`
      const firstPublished = notExists(connection.select({ id: earlierPublication.id }).from(earlierPublication)
        .where(and(eq(earlierPublication.listingId, live.id), lt(earlierPublication.publishedAt, since))))
      const arrivals = following ? await connection.select({
        ...fields, eventKey: listingKey,
      }).from(live).where(and(eligible, following, firstPublished, notSent(listingKey))).orderBy(...oldest).limit(3) : []

      const matchingWatch = or(...state.prices.map(({ id, currency, price }) =>
        and(eq(live.id, id), eq(live.currency, currency), lt(live.priceKopecks, price))))
      const previousPrice = connection.select({ price: earlierRevision.priceKopecks }).from(earlierPublication)
        .innerJoin(earlierRevision, eq(earlierPublication.revisionId, earlierRevision.id)).where(and(
          eq(earlierPublication.listingId, live.id), eq(earlierRevision.currency, live.currency),
          lt(earlierRevision.revisionNumber, live.revisionNumber), lte(earlierPublication.publishedAt, live.publishedAt),
        )).orderBy(desc(earlierRevision.revisionNumber), desc(earlierPublication.publishedAt)).limit(1)
      const priceKey = sql<string>`'price:' || ${live.revisionId}::text`
      const drops = matchingWatch ? await connection.select({
        ...fields, eventKey: priceKey,
      }).from(live).where(and(eligible, matchingWatch, sql`${live.priceKopecks} < (${previousPrice})`, notSent(priceKey)))
        .orderBy(...oldest).limit(3) : []

      const decisionKey = sql<string>`'decision:' || ${checks.id}::text`
      const decisions = await connection.select({
        eventKey: decisionKey, kind: checks.result, listingId: listings.id, model: listingRevisions.model, brand: listingRevisions.brand,
      }).from(checks).innerJoin(listingRevisions, eq(checks.revisionId, listingRevisions.id))
        .innerJoin(listings, eq(listings.workingRevisionId, listingRevisions.id)).where(and(
          eq(listings.ownerId, userId), gte(checks.closedAt, since), isNotNull(checks.result), notSent(decisionKey),
          exists(connection.select({ id: userRoles.userId }).from(userRoles)
            .where(and(eq(userRoles.userId, userId), eq(userRoles.role, 'seller')))),
        )).orderBy(asc(checks.closedAt), asc(checks.id)).limit(2)
      return [
        ...decisions.flatMap(({ kind, ...entry }) => kind ? [{ ...entry, kind, priceKopecks: null, currency: 'RUB' }] : []),
        ...drops.map((entry) => ({ ...entry, kind: 'price' as const })),
        ...arrivals.map((entry) => ({ ...entry, kind: 'listing' as const })),
      ].slice(0, 6)
    },

    async updateBuyerLibrary(userId: string, command: BuyerCommand) {
      return db.transaction(async (tx) => {
        await tx.insert(buyerPreferences).values({ userId, state: emptyBuyerState() }).onConflictDoNothing()
        const [row] = await tx.select({ state: buyerPreferences.state }).from(buyerPreferences)
          .where(eq(buyerPreferences.userId, userId)).for('update')
        const state = buyerStateSchema.parse(row.state)
        const details: Parameters<typeof changeBuyerState>[2] = {}
        if ('id' in command && (command.type === 'view' || command.enabled)) {
          const [target] = await tx.select({ price: live.priceKopecks, currency: live.currency })
            .from(live).where(eq(live.id, command.id))
          if (!target || (command.type === 'price' && target.price === null)) throw new ApiError(404, 'not_found')
          if (command.type === 'price' && target.price !== null) details.price = { ...target, id: command.id, price: target.price }
        }
        if (command.type === 'follow' && command.kind === 'seller' && command.enabled) {
          const [seller] = await tx.select({ label: live.displayName }).from(live).where(eq(live.sellerId, command.value)).limit(1)
          if (!seller) throw new ApiError(404, 'not_found')
          details.sellerLabel = seller.label
        }
        const changed = changeBuyerState(state, command, details)
        if (!changed) throw new ApiError(409, 'preference_limit')
        if (JSON.stringify(state) !== JSON.stringify(changed)) {
          await tx.update(buyerPreferences).set({ state: changed }).where(eq(buyerPreferences.userId, userId))
        }
        return buyerLibrary(changed, tx)
      })
    },

    async listing(id: string) {
      const material = sql`jsonb_build_object('id', ${derivatives.id}, 'mimeType', ${derivatives.mimeType})`
      const approvedMaterials = db.select({
        items: sql`coalesce(jsonb_agg(DISTINCT ${material} ORDER BY ${material}), '[]'::jsonb)`,
      }).from(derivatives).where(eq(derivatives.checkId, live.checkId))
      const [row] = await db.select({
        ...cardFields,
        publicationId: live.publicationId,
        checkId: live.checkId,
        seller: { id: live.sellerId, displayName: live.displayName, publicNickname: live.publicNickname },
        sellerUrl: live.sellerUrl,
        description: live.description,
        shipsOutsideAvito: live.shipsOutsideAvito,
        date: checks.closedAt,
        method: checks.method,
        features: checks.inspectedFeatures,
        summary: checks.publicSummary,
        limitations: checks.limitations,
        materials: sql<{ id: string; mimeType: string }[]>`(${approvedMaterials})`,
      }).from(live).innerJoin(checks, eq(checks.id, live.checkId)).where(eq(live.id, id))
      if (!row || !row.date) return null

      const { publicationId, checkId, seller, sellerUrl, description, shipsOutsideAvito,
        date, method, features, summary, limitations, materials, ...fields } = row
      return {
        ...card(fields), publicationId, checkId, seller, sellerUrl: allowedSellerLink(sellerUrl, sellerHosts),
        description, shipsOutsideAvito,
        history: [{
          date: date.toISOString(), method, features, result: 'approved', summary, limitations,
          materials: materials.map(({ id: assetId, mimeType }) => ({ url: materialUrl(fields.id, assetId), mimeType })),
        }],
      }
    },

    async seller(id: string, query: PaginationQuery) {
      return db.transaction(async (tx) => {
        const [seller] = await tx.select(sellerFields).from(users).where(and(
          eq(users.id, id),
          sql`exists (select 1 from ${live} where ${live.sellerId} = ${users.id})`,
        ))
        if (!seller) return null
        return { ...seller, listings: await page(query, eq(live.sellerId, id), tx) }
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
    },

    recordCatalog(userId: string, query: CatalogQuery, empty: boolean) {
      return db.transaction((tx) => recordEvent(tx, userId, { kind: 'catalog', details: searchDetails(query, empty) }))
    },

    async recordActivity(id: string, { publicationId, event, key }: ListingActivity, userId?: string) {
      return db.transaction(async (tx) => {
        const [listing] = await tx.select({ sellerUrl: live.sellerUrl }).from(live)
          .where(and(eq(live.id, id), eq(live.publicationId, publicationId)))
        if (!listing || (event === 'outbound' && !allowedSellerLink(listing.sellerUrl, sellerHosts))) return false
        if (userId && !await recordEvent(tx, userId, { kind: event, listingId: id, publicationId, key })) return true
        const column = event === 'view' ? 'views' : 'outbound'
        await tx.insert(listingDailyMetrics)
          .values({ listingId: id, day: sql`(now() at time zone 'UTC')::date`, [column]: 1 })
          .onConflictDoUpdate({
            target: [listingDailyMetrics.listingId, listingDailyMetrics.day],
            set: { [column]: sql`${listingDailyMetrics[column]} + 1` },
          })
        return true
      })
    },

    async material(id: string, assetId: string) {
      const [material] = await db.select({
        id: derivatives.id, mimeType: derivatives.mimeType, bytes: applicationMedia.bytes,
      }).from(live)
        .innerJoin(derivatives, eq(derivatives.checkId, live.checkId))
        .leftJoin(applicationMedia, and(eq(applicationMedia.assetId, derivatives.id), eq(applicationMedia.visibility, 'public')))
        .where(and(eq(live.id, id), eq(derivatives.id, assetId))).limit(1)
      return material ?? null
    },

    async favorites(userId: string) {
      const items = await db.select(cardFields).from(live)
        .innerJoin(favorites, and(eq(favorites.listingId, live.id), eq(favorites.userId, userId)))
        .orderBy(...newest)
      return { items: items.map(card) }
    },

    async addFavorite(userId: string, listingId: string) {
      return db.transaction(async (tx) => {
        const [target] = await tx.select({ publicationId: live.publicationId }).from(live).where(eq(live.id, listingId))
        if (!target) return false
        const [added] = await tx.insert(favorites).values({ userId, listingId }).onConflictDoNothing().returning({ id: favorites.listingId })
        if (added) await recordEvent(tx, userId, { kind: 'favorite', listingId, publicationId: target.publicationId })
        return true
      })
    },

    async removeFavorite(userId: string, listingId: string) {
      await db.delete(favorites).where(and(eq(favorites.userId, userId), eq(favorites.listingId, listingId)))
    },
  }
}

export type CatalogStore = ReturnType<typeof catalogStore>

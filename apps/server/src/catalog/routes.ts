import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  buyerCommandSchema, buyerLibrarySchema, buyerNotificationCommandSchema, buyerNotificationSettingSchema, catalogIdSchema,
  catalogQuerySchema, favoritesSchema, listingActivitySchema, listingDetailSchema, listingPageSchema, materialIdSchema, paginationQuerySchema,
  priceCheckSchema, sellerProfileSchema, sharedWishlistSchema, wishlistCommandSchema, wishlistSchema, wishlistsSchema,
  wishlistTitleSchema, wishlistVoteSchema,
} from '@rayl/shared'
import type { z } from 'zod'
import { ApiError } from '../errors.js'
import { sendMedia } from '../media-response.js'
import type { CatalogStore } from './store.js'
import type { NotificationStore } from './notifications.js'
import type { WishlistStore } from './wishlists.js'

export type CatalogOptions = {
  catalog: CatalogStore
  publicMediaDir?: string
  notifications?: NotificationStore
  wishlists?: WishlistStore
}

type RouteOptions = CatalogOptions & {
  sessionUser: (request: FastifyRequest) => Promise<string>
  mutationUser: (request: FastifyRequest) => Promise<string>
  optionalUser: (request: FastifyRequest) => Promise<string | undefined>
}

function validate<T>(schema: z.ZodType<T>, data: unknown, status: 400 | 404 = 400): T {
  const result = schema.safeParse(data)
  if (!result.success) throw new ApiError(status, status === 400 ? 'bad_request' : 'not_found')
  return result.data
}

export async function catalogRoutes(app: FastifyInstance, options: RouteOptions) {
  const { catalog, publicMediaDir, sessionUser, mutationUser, optionalUser, notifications, wishlists } = options

  app.get('/listings', async (request) => {
    const query = validate(catalogQuerySchema, request.query)
    const userId = query.page === 1 && request.headers['x-csrf-token']
      ? await mutationUser(request).catch(error => {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return undefined
        throw error
      }) : undefined
    const page = await catalog.list(query)
    if (userId) await catalog.recordCatalog(userId, query, page.items.length === 0)
      .catch(() => request.log.warn('Could not record catalog visit'))
    return listingPageSchema.parse(page)
  })

  app.get('/listings/:id', async (request) => {
    const { id } = validate(catalogIdSchema, request.params, 404)
    const listing = await catalog.listing(id)
    if (!listing) throw new ApiError(404, 'not_found')
    return listingDetailSchema.parse(listing)
  })

  app.post('/listings/:id/activity', {
    bodyLimit: 256, config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const { id } = validate(catalogIdSchema, request.params, 404)
    const activity = validate(listingActivitySchema, request.body)
    const userId = request.headers['x-csrf-token'] ? await mutationUser(request) : undefined
    if (!await catalog.recordActivity(id.toLowerCase(), activity, userId)) throw new ApiError(404, 'not_found')
    return reply.code(204).send()
  })

  app.get('/listings/:id/similar', async (request) => {
    const { id } = validate(catalogIdSchema, request.params, 404)
    const similar = await catalog.similar(id)
    if (!similar) throw new ApiError(404, 'not_found')
    return listingPageSchema.parse(similar)
  })

  app.get('/listings/:id/price-check', async (request) => {
    const { id } = validate(catalogIdSchema, request.params, 404)
    const priceCheck = await catalog.priceCheck(id)
    if (!priceCheck) throw new ApiError(404, 'not_found')
    return priceCheckSchema.parse(priceCheck)
  })

  if (notifications) {
    app.get('/buyer/notifications', async (request) =>
      buyerNotificationSettingSchema.parse(await notifications.setting(await sessionUser(request))))
    app.put('/buyer/notifications', { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (request) => {
      const userId = await mutationUser(request)
      const { enabled } = validate(buyerNotificationCommandSchema, request.body)
      return buyerNotificationSettingSchema.parse(await notifications.setEnabled(userId, enabled))
    })
  }

  if (wishlists) {
    const mutationRate = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }
    app.get('/wishlists', async (request) =>
      wishlistsSchema.parse(await wishlists.list(await sessionUser(request))))
    app.post('/wishlists', mutationRate, async (request, reply) => {
      const userId = await mutationUser(request)
      const { id, title } = validate(wishlistTitleSchema, request.body)
      return reply.code(201).send(wishlistSchema.parse(await wishlists.create(id, userId, title)))
    })
    app.get('/wishlists/:id', async (request) => {
      const userId = await sessionUser(request)
      const { id } = validate(catalogIdSchema, request.params, 404)
      return wishlistSchema.parse(await wishlists.get(id, userId))
    })
    app.put('/wishlists/:id', mutationRate, async (request) => {
      const userId = await mutationUser(request)
      const { id } = validate(catalogIdSchema, request.params, 404)
      const command = validate(wishlistCommandSchema, request.body)
      return wishlistSchema.parse(await wishlists.update(id, userId, command))
    })
    app.delete('/wishlists/:id', mutationRate, async (request, reply) => {
      const userId = await mutationUser(request)
      const { id } = validate(catalogIdSchema, request.params, 404)
      await wishlists.remove(id, userId)
      return reply.code(204).send()
    })
    app.get('/shared/wishlists/:id', async (request) => {
      const { id } = validate(catalogIdSchema, request.params, 404)
      return sharedWishlistSchema.parse(await wishlists.getShared(id, await optionalUser(request)))
    })
    app.put('/shared/wishlists/:id/vote', mutationRate, async (request) => {
      const userId = await mutationUser(request)
      const { id } = validate(catalogIdSchema, request.params, 404)
      const { listingId } = validate(wishlistVoteSchema, request.body)
      return sharedWishlistSchema.parse(await wishlists.vote(id, userId, listingId))
    })
  }

  app.get('/buyer/library', async (request) => {
    return buyerLibrarySchema.parse(await catalog.buyerLibrary(await sessionUser(request)))
  })

  app.put('/buyer/library', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (request) => {
    const userId = await mutationUser(request)
    const command = validate(buyerCommandSchema, request.body)
    if ('id' in command) command.id = validate(catalogIdSchema, { id: command.id }).id.toLowerCase()
    if (command.type === 'follow' && command.kind === 'seller') {
      command.value = validate(catalogIdSchema, { id: command.value }).id.toLowerCase()
    }
    return buyerLibrarySchema.parse(await catalog.updateBuyerLibrary(userId, command))
  })

  app.get('/buyer/catalog', async (request) => {
    const userId = await sessionUser(request)
    const query = validate(catalogQuerySchema, request.query)
    const page = await catalog.buyerFeed(userId, query, false)
    if (query.page === 1 && request.headers['x-csrf-token']) {
      await mutationUser(request)
      await catalog.recordCatalog(userId, query, page.items.length === 0)
        .catch(() => request.log.warn('Could not record catalog visit'))
    }
    return listingPageSchema.parse(page)
  })

  app.get('/buyer/following', async (request) => {
    const userId = await sessionUser(request)
    return listingPageSchema.parse(await catalog.buyerFeed(userId, validate(catalogQuerySchema, request.query), true))
  })

  app.get('/sellers/:id', async (request) => {
    const { id } = validate(catalogIdSchema, request.params, 404)
    const query = validate(paginationQuerySchema, request.query)
    const seller = await catalog.seller(id, query)
    if (!seller) throw new ApiError(404, 'not_found')
    return sellerProfileSchema.parse(seller)
  })

  app.get('/listings/:id/materials/:assetId', async (request, reply) => {
    const { id, assetId } = validate(materialIdSchema, request.params, 404)
    const material = await catalog.material(id, assetId)
    if (!material) throw new ApiError(404, 'not_found')
    if (material.bytes) return sendMedia(request, reply, material.mimeType, material.bytes)
    if (!publicMediaDir) throw new ApiError(404, 'not_found')
    const file = await open(resolve(publicMediaDir, material.id), 'r').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new ApiError(404, 'not_found')
      throw error
    })
    let size: number
    try {
      const stat = await file.stat()
      if (!stat.isFile()) throw new ApiError(404, 'not_found')
      size = stat.size
    } catch (error) {
      await file.close()
      throw error
    }
    return sendMedia(request, reply, material.mimeType, { file, size })
  })

  app.get('/favorites', async (request) => {
    const userId = await sessionUser(request)
    return favoritesSchema.parse(await catalog.favorites(userId))
  })

  app.put('/favorites/:id', async (request, reply) => {
    const userId = await mutationUser(request)
    const { id } = validate(catalogIdSchema, request.params, 404)
    if (!await catalog.addFavorite(userId, id)) throw new ApiError(404, 'not_found')
    return reply.code(204).send()
  })

  app.delete('/favorites/:id', async (request, reply) => {
    const userId = await mutationUser(request)
    const { id } = validate(catalogIdSchema, request.params, 404)
    await catalog.removeFavorite(userId, id)
    return reply.code(204).send()
  })
}

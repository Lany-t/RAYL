import { randomInt, randomUUID } from 'node:crypto'
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, schema } from '@rayl/database'
import { wantedLimits } from '@rayl/shared'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { createApp } from '../src/app.js'
import { postgresSessionStore } from '../src/auth/postgres-store.js'
import { catalogStore } from '../src/catalog/store.js'
import { notificationStore } from '../src/catalog/notifications.js'
import { wishlistStore } from '../src/catalog/wishlists.js'
import { wantedStore } from '../src/wanted/store.js'
import { botToken, initialTime, signedData } from './telegram-data.js'

const url = process.env.RAYL_TEST_DATABASE_URL
const origin = 'https://rayl.test'
const now = () => new Date(initialTime)
const { checkMedia, checks, favorites, listingRevisions, listings, mediaAssets, publications, users } = schema
const telegramId = () => randomInt(1_000_000_000_000, 100_000_000_000_000)

describe.skipIf(!url)('catalog on PostgreSQL 18', () => {
  let database: ReturnType<typeof openDatabase>
  let app: ReturnType<typeof createApp>
  let notifications: ReturnType<typeof notificationStore>
  let directory: string
  const storedFiles: string[] = []
  let sellerId: string
  let expertId: string
  let hiddenSellerId: string
  let wantedAdminId: string | undefined
  let active: Awaited<ReturnType<typeof publish>>
  let second: Awaited<ReturnType<typeof publish>>
  let removed: Awaited<ReturnType<typeof publish>>
  let draftId: string
  let media: Awaited<ReturnType<typeof seedEvidence>>
  let loginPeer = 0
  const brand = 'Synthetic ' + randomUUID()

  async function login(id = telegramId()) {
    const initData = signedData(initialTime / 1000, id)
    // Each signed-in fixture represents an independent client.
    const remoteAddress = '2001:db8::' + (++loginPeer).toString(16)
    const response = await app.inject({
      method: 'POST', url: '/api/auth/telegram', remoteAddress, headers: { origin }, payload: { initData },
    })
    expect(response.statusCode).toBe(201)
    return { initData, userId: response.json().user.id as string, headers: {
      cookie: String(response.headers['set-cookie']).split(';')[0], origin, 'x-csrf-token': response.json().csrfToken as string,
    } }
  }

  async function publish(ownerId: string, expertId: string, category: string, size: string) {
    const { db } = database
    const [listing] = await db.insert(listings).values({ ownerId }).returning({ id: listings.id })
    const [revision] = await db.insert(listingRevisions).values({
      listingId: listing.id, revisionNumber: 1, status: 'approved', model: 'Синтетическая куртка', brand, category, size,
      priceKopecks: 99050, city: 'Москва', tags: ['fixture'],
      sellerUrl: category === 'clothing' ? 'https://seller.example.test/item' : 'https://other.example.test/item',
    }).returning({ id: listingRevisions.id })
    const [check] = await db.insert(checks).values({
      expertId, revisionId: revision.id, method: 'photo', checklistVersion: 'private-version',
      inspectedFeatures: ['Швы', 'Этикетка'], publicSummary: 'Синтетическое заключение', limitations: 'Только фото',
    }).returning({ id: checks.id })
    const evidence = category === 'clothing' && ownerId === sellerId ? await seedEvidence(ownerId, check.id) : undefined
    let videoId: string | undefined
    if (category === 'shoes') {
      const video = await db.insert(mediaAssets).values(['private', 'public'].map((type) => ({
        ownerId, storageKey: type + '/' + randomUUID(), mimeType: 'video/mp4', status: 'ready' as const,
        byteSize: 10, sha256: 'c'.repeat(64),
      }))).returning({ id: mediaAssets.id })
      videoId = video[1].id
      await db.insert(checkMedia).values({ checkId: check.id, sourceAssetId: video[0].id, publicAssetId: videoId })
    }
    await db.update(checks).set({ closedAt: now(), result: 'approved' }).where(eq(checks.id, check.id))
    await db.insert(publications).values({ listingId: listing.id, revisionId: revision.id, checkId: check.id, publishedAt: now() })
    return { listingId: listing.id, revisionId: revision.id, checkId: check.id, evidence, videoId }
  }

  async function seedEvidence(ownerId: string, checkId: string) {
    const { db } = database
    async function asset(kind: string, status: 'ready' | 'pending' = 'ready', mimeType = 'image/png') {
      const [row] = await db.insert(mediaAssets).values({
        ownerId, storageKey: 'private/' + kind + '/' + randomUUID(), mimeType, status, byteSize: 10, sha256: 'b'.repeat(64),
      }).returning({ id: mediaAssets.id, storageKey: mediaAssets.storageKey })
      return row
    }
    const source = await asset('original')
    const publicImage = await asset('derivative')
    const disguisedOriginal = await asset('second-original')
    const pending = await asset('pending', 'pending')
    const unsupported = await asset('unsupported', 'ready', 'image/svg+xml')
    await db.insert(checkMedia).values([
      { checkId, sourceAssetId: source.id, publicAssetId: publicImage.id },
      { checkId, sourceAssetId: disguisedOriginal.id },
      { checkId, sourceAssetId: (await asset('source-for-original')).id, publicAssetId: disguisedOriginal.id },
      { checkId, sourceAssetId: (await asset('source-for-pending')).id, publicAssetId: pending.id },
      { checkId, sourceAssetId: (await asset('source-for-unsupported')).id, publicAssetId: unsupported.id },
    ])
    return { publicImage, privateAssets: [source, disguisedOriginal, pending, unsupported] }
  }

  function listingUrl(id: string) { return '/api/listings/' + id }
  function mediaUrl(listingId: string, assetId: string) { return listingUrl(listingId) + '/materials/' + assetId }

  beforeAll(async () => {
    database = openDatabase(url!)
    const { db } = database
    const version = await db.execute<{ server_version_num: string }>(sql`SHOW server_version_num`)
    expect(Number(version.rows[0].server_version_num)).toBeGreaterThanOrEqual(180000)
    expect(Number(version.rows[0].server_version_num)).toBeLessThan(190000)
    const accounts = await db.insert(users).values([
      { telegramId: BigInt(telegramId()), displayName: 'Synthetic seller', publicNickname: 'fixture_seller' },
      { telegramId: BigInt(telegramId()), displayName: 'Synthetic hidden seller' },
      { telegramId: BigInt(telegramId()), displayName: 'Synthetic reviewer' },
    ]).returning({ id: users.id })
    sellerId = accounts[0].id
    hiddenSellerId = accounts[1].id
    expertId = accounts[2].id

    active = await publish(sellerId, accounts[2].id, 'clothing', 'M')
    second = await publish(sellerId, accounts[2].id, 'shoes', '42')
    removed = await publish(hiddenSellerId, accounts[2].id, 'clothing', 'M')
    media = active.evidence!
    await db.update(publications).set({ withdrawnAt: now() }).where(eq(publications.listingId, removed.listingId))

    const [draft] = await db.insert(listings).values({ ownerId: sellerId }).returning({ id: listings.id })
    draftId = draft.id
    const [draftRevision] = await db.insert(listingRevisions).values([
      { listingId: active.listingId, revisionNumber: 2, model: 'Private working revision', brand },
      { listingId: draft.id, revisionNumber: 1, model: 'Private draft listing', brand },
    ]).returning({ id: listingRevisions.id })
    await db.update(listings).set({ workingRevisionId: draftRevision.id }).where(eq(listings.id, active.listingId))

    directory = await mkdtemp(join(tmpdir(), 'rayl-catalog-'))
    const file = join(directory, media.publicImage.id)
    await writeFile(file, 'synthetic approved derivative')
    storedFiles.push(file)
    const videoFile = join(directory, second.videoId!)
    await writeFile(videoFile, '0123456789')
    storedFiles.push(videoFile)
    const catalog = catalogStore(db, new Set(['seller.example.test']))
    notifications = notificationStore(db, catalog, true)
    app = createApp({
      store: postgresSessionStore(db), botToken, origin, now,
      catalogOptions: { catalog, notifications, wishlists: wishlistStore(db, catalog), publicMediaDir: directory },
      wanted: wantedStore(db, catalog),
    })
  })

  afterAll(async () => {
    await app?.close()
    if (wantedAdminId) {
      await database.db.delete(schema.userRoles)
        .where(and(eq(schema.userRoles.userId, wantedAdminId), eq(schema.userRoles.role, 'admin')))
    }
    await database?.close()
    await Promise.all(storedFiles.map((file) => unlink(file)))
    if (directory) await rmdir(directory)
  })

  test('reads active approved revisions, filters the catalog and paginates timestamp ties', async () => {
    const query = new URLSearchParams({ brand, limit: '1' })
    const page = () => app.inject({ url: '/api/listings?' + query })
    const first = await page()
    expect(first.statusCode).toBe(200)
    const ordered = [active.listingId, second.listingId].sort().reverse()
    expect(first.json()).toMatchObject({ items: [{ id: ordered[0] }], hasNext: true })
    const expired = await app.inject({ url: '/api/listings?' + query,
      headers: { origin, cookie: '__Host-rayl_session=' + 'A'.repeat(43), 'x-csrf-token': '0'.repeat(64) } })
    expect(expired.statusCode).toBe(200)
    expect(expired.json()).toEqual(first.json())
    query.set('page', '2')
    expect((await page()).json()).toMatchObject({ items: [{ id: ordered[1] }], hasNext: false })

    query.delete('page')
    query.set('brand', brand.toLowerCase())
    query.set('category', 'clothing')
    query.set('size', 'm')
    query.set('q', 'КУРТКА  москва')
    expect((await page()).json()).toMatchObject({
      items: [{ id: active.listingId, model: 'Синтетическая куртка', priceKopecks: 99050 }],
      hasNext: false,
    })
    for (const [key, value] of [['q', '%'], ['size', 'L'], ['category', 'shoes']]) {
      const emptyQuery = new URLSearchParams(query)
      emptyQuery.set(key, value)
      expect((await app.inject({ url: '/api/listings?' + emptyQuery })).json())
        .toEqual({ items: [], hasNext: false })
    }
    expect((await app.inject({ url: '/api/listings?limit=0' })).statusCode).toBe(400)
    expect((await app.inject({ url: listingUrl(draftId) })).statusCode).toBe(404)
    expect((await app.inject({ url: listingUrl(removed.listingId) })).statusCode).toBe(404)
    expect((await app.inject({ url: '/api/sellers/' + hiddenSellerId })).statusCode).toBe(404)
    const profile = await app.inject({ url: '/api/sellers/' + sellerId + '?limit=1' })
    expect(profile.json()).toMatchObject({ id: sellerId, displayName: 'Synthetic seller', publicNickname: 'fixture_seller',
      listings: { items: [{ id: ordered[0] }], hasNext: true } })
    expect(profile.body).not.toMatch(/telegramId|rating|ownerId/)
  })

  test('exposes only the approved decision and authorized derivative bytes', async () => {
    const response = await app.inject({ url: listingUrl(active.listingId) })
    const publicUrl = mediaUrl(active.listingId, media.publicImage.id)
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      image: publicUrl, sellerUrl: 'https://seller.example.test/item',
      history: [{
        date: now().toISOString(), method: 'photo', features: ['Швы', 'Этикетка'], result: 'approved',
        summary: 'Синтетическое заключение', limitations: 'Только фото',
        materials: [{ url: publicUrl, mimeType: 'image/png' }],
      }],
    })
    expect(response.json().history).toHaveLength(1)
    expect(response.json().history[0].materials).toHaveLength(1)
    expect(response.body).not.toMatch(/private-version|storageKey|expertId|sourceAssetId|revisionId|telegramId|rating/)
    for (const item of [...media.privateAssets, media.publicImage]) {
      expect(response.body).not.toContain(item.storageKey)
    }
    for (const item of media.privateAssets) {
      expect(response.body).not.toContain(item.id)
      expect((await app.inject({ url: mediaUrl(active.listingId, item.id) })).statusCode).toBe(404)
    }
    const derivative = await app.inject({ url: publicUrl })
    expect(derivative.statusCode).toBe(200)
    expect(derivative.body).toBe('synthetic approved derivative')
    expect(derivative.headers).toMatchObject({ 'content-type': 'image/png', 'cache-control': 'no-store' })
    expect((await app.inject({ url: mediaUrl(second.listingId, media.publicImage.id) })).statusCode).toBe(404)
    expect((await app.inject({ url: listingUrl(second.listingId) })).json().sellerUrl).toBeNull()
  })

  test('serves seekable byte ranges only for the published video', async () => {
    const publicUrl = mediaUrl(second.listingId, second.videoId!)
    const read = (range: string) => app.inject({ url: publicUrl, headers: { range } })
    const partial = await read('bytes=0-1')
    expect(partial.statusCode).toBe(206)
    expect(partial.headers).toMatchObject({
      'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-range': 'bytes 0-1/10', 'content-length': '2',
    })
    expect(partial.body).toBe('01')
    expect((await read('bytes=8-')).body).toBe('89')
    expect((await read('bytes=-3')).body).toBe('789')
    const missing = await read('bytes=10-')
    expect(missing.statusCode).toBe(416)
    expect(missing.headers['content-range']).toBe('bytes */10')
    expect((await app.inject({ url: mediaUrl(active.listingId, second.videoId!), headers: { range: 'bytes=0-1' } })).statusCode).toBe(404)
  })

  test('isolates favorites by session and withdraws public data and media immediately', async () => {
    const first = await login()
    const secondBuyer = await login()
    const resume = (cookie: string) => app.inject({
      method: 'POST', url: '/api/auth/telegram', headers: { origin, cookie }, payload: { initData: first.initData },
    })
    const ownSession = await resume(first.headers.cookie)
    expect(ownSession.statusCode).toBe(200)
    expect(ownSession.headers['set-cookie']).toBeUndefined()
    expect(ownSession.json().user.id).toBe(first.userId)
    expect((await resume(secondBuyer.headers.cookie)).statusCode).toBe(409)
    const path = '/api/favorites/' + active.listingId
    const saved = (headers: typeof first.headers) => app.inject({ url: '/api/favorites', headers })
    const library = '/api/buyer/library'
    const configure = (payload: object, headers = first.headers) => app.inject({ method: 'PUT', url: library, headers, payload })
    const following = '/api/buyer/following?' + new URLSearchParams({ brand })
    expect((await app.inject({ url: '/api/favorites' })).statusCode).toBe(401)
    expect((await app.inject({ method: 'PUT', url: path, headers: { ...first.headers, origin: 'https://other.test' } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'PUT', url: path, headers: { ...first.headers, 'x-csrf-token': secondBuyer.headers['x-csrf-token'] } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'PUT', url: path, headers: { origin, cookie: first.headers.cookie } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'PUT', url: '/api/favorites/' + draftId, headers: first.headers })).statusCode).toBe(404)
    for (const method of ['PUT', 'PUT'] as const) {
      expect((await app.inject({ method, url: path, headers: first.headers })).statusCode).toBe(204)
    }
    expect((await saved(first.headers)).json()).toMatchObject({ items: [{ id: active.listingId }] })
    expect((await saved(secondBuyer.headers)).json()).toEqual({ items: [] })
    for (const method of ['DELETE', 'DELETE'] as const) {
      expect((await app.inject({ method, url: path, headers: secondBuyer.headers })).statusCode).toBe(204)
    }
    const { db } = database
    const storedFavorite = db.select().from(favorites).where(and(eq(favorites.listingId, active.listingId), eq(favorites.userId, first.userId)))
    expect(await storedFavorite).toHaveLength(1)

    expect((await app.inject({ url: library })).statusCode).toBe(401)
    expect((await configure({ type: 'view', id: active.listingId }, { ...first.headers, 'x-csrf-token': '' })).statusCode).toBe(403)
    expect((await configure({ type: 'compare', id: draftId, enabled: true })).statusCode).toBe(404)
    const commands = [
      { type: 'price', id: active.listingId, enabled: true },
      { type: 'follow', kind: 'seller', value: sellerId, enabled: true },
      { type: 'hidden', id: second.listingId, enabled: true },
    ]
    const results = await Promise.all(commands.map((command) => configure(command)))
    expect(results.map((result) => result.statusCode)).toEqual([200, 200, 200])
    expect((await app.inject({ url: library, headers: first.headers })).json()).toMatchObject({
      state: {
        prices: [{ id: active.listingId, price: 99050, currency: 'RUB' }],
        follows: [{ kind: 'seller', value: sellerId, label: 'Synthetic seller' }],
        hidden: [second.listingId],
      },
    })
    expect((await app.inject({ url: library, headers: secondBuyer.headers })).json().items).toEqual([])
    expect((await app.inject({ url: following, headers: first.headers })).json()).toMatchObject({ items: [{ id: active.listingId }] })
    const similar = (await app.inject({ url: listingUrl(active.listingId) + '/similar' })).json()
    expect(similar.items[0]).toMatchObject({ id: second.listingId })
    expect(similar.items.map(({ id }: { id: string }) => id)).not.toContain(active.listingId)

    await db.update(publications).set({ withdrawnAt: now() }).where(eq(publications.listingId, active.listingId))
    expect((await app.inject({ url: listingUrl(active.listingId) })).statusCode).toBe(404)
    expect((await app.inject({ url: mediaUrl(active.listingId, media.publicImage.id) })).statusCode).toBe(404)
    expect((await saved(first.headers)).json()).toEqual({ items: [] })
    expect((await app.inject({ url: following, headers: first.headers })).json()).toEqual({ items: [], hasNext: false })
    expect((await app.inject({ method: 'PUT', url: path, headers: first.headers })).statusCode).toBe(404)
    expect((await app.inject({ method: 'DELETE', url: path, headers: first.headers })).statusCode).toBe(204)
    expect(await storedFavorite).toHaveLength(0)
  })

  test('isolates personal lists and rotates their shared links after revocation', async () => {
    const owner = await login()
    const visitor = await login()
    const id = randomUUID()
    const url = '/api/wishlists/' + id
    const created = await app.inject({ method: 'POST', url: '/api/wishlists', headers: owner.headers, payload: { id, title: 'DEMO обувь' } })
    expect(created.statusCode).toBe(201)
    expect(created.json()).toMatchObject({ title: 'DEMO обувь', shareToken: null, items: [] })
    const put = (payload: object, headers = owner.headers) => app.inject({ method: 'PUT', url, payload, headers })
    expect((await put({ type: 'item', listingId: second.listingId, enabled: true }, visitor.headers)).statusCode).toBe(404)
    expect((await put({ type: 'item', listingId: draftId, enabled: true })).statusCode).toBe(404)
    expect((await put({ type: 'item', listingId: second.listingId, enabled: true })).json()).toMatchObject({ count: 1 })
    const alternate = await publish(hiddenSellerId, expertId, 'clothing', 'S')
    expect((await put({ type: 'item', listingId: alternate.listingId, enabled: true })).json()).toMatchObject({ count: 2 })
    const token = (await put({ type: 'share', enabled: true })).json().shareToken
    const readShared = (key: string) => app.inject({ url: '/api/shared/wishlists/' + key })
    expect((await readShared(token)).json()).toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ id: second.listingId }), expect.objectContaining({ id: alternate.listingId }),
    ]) })
    const vote = (listingId: string | null, headers: Record<string, string> = visitor.headers) => app.inject({
      method: 'PUT', url: '/api/shared/wishlists/' + token + '/vote', headers, payload: { listingId },
    })
    expect((await vote(draftId)).statusCode).toBe(404)
    expect((await vote(second.listingId, { origin })).statusCode).toBe(401)
    expect((await vote(second.listingId)).json()).toMatchObject({
      votes: [{ id: second.listingId, count: 1 }], votedFor: second.listingId,
    })
    expect((await vote(alternate.listingId)).json()).toMatchObject({
      votes: [{ id: alternate.listingId, count: 1 }], votedFor: alternate.listingId,
    })
    expect((await readShared(token)).json().votedFor).toBeNull()
    expect((await vote(null)).json()).toMatchObject({ votes: [], votedFor: null })
    expect((await put({ type: 'share', enabled: false })).json().shareToken).toBeNull()
    expect((await readShared(token)).statusCode).toBe(404)
    expect((await vote(second.listingId)).statusCode).toBe(404)
    expect((await put({ type: 'share', enabled: true })).json().shareToken).not.toBe(token)
  })

  test('records a delivered match once and keeps the setting private', async () => {
    const buyer = await login()
    await app.inject({ method: 'PUT', url: '/api/buyer/library', headers: buyer.headers,
      payload: { type: 'follow', kind: 'size', value: '42', enabled: true } })
    await notifications.setEnabled(buyer.userId, true, new Date(initialTime - 60_000))
    expect((await app.inject({ url: '/api/buyer/notifications' })).statusCode).toBe(401)
    expect((await app.inject({ url: '/api/buyer/notifications', headers: buyer.headers })).json()).toEqual({
      available: true, enabled: true, blocked: false,
    })
    const sent: string[] = []
    const send = async (_chat: bigint, text: string) => {
      sent.push(text)
      return 'sent' as const
    }
    expect(await notifications.deliverNext(send, origin, now())).toEqual({ pause: 0 })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain(origin + '/items/' + second.listingId)
    expect(sent[0]).not.toContain(active.listingId)
    expect(await notifications.deliverNext(send, origin, new Date(initialTime + 16 * 60_000))).toEqual({ pause: 0 })
    expect(sent).toHaveLength(1)
    await notifications.setEnabled(buyer.userId, false)
  })

  test('returns the same wanted request when a buyer submits it twice', async () => {
    const buyer = await login()
    const id = randomUUID()
    const submit = () => app.inject({ method: 'POST', url: '/api/wanted', headers: buyer.headers, payload: {
      id, title: 'DEMO wanted item', category: 'shoes', brand, size: '42', description: null, budgetKopecks: 120000,
    } })
    const first = await submit()
    const second = await submit()
    expect(first.statusCode).toBe(201)
    expect(second.statusCode).toBe(201)
    expect(second.json()).toEqual(first.json())
    const mine = await app.inject({ url: '/api/wanted/mine', headers: buyer.headers })
    expect(mine.json().items).toHaveLength(1)
  })

  test('admits only one of two wanted requests when a buyer has one slot left', async () => {
    const buyer = await login()
    const { db } = database
    const { auditEvents, wantedRequests } = schema
    const fields = { title: 'DEMO wanted item', category: 'shoes', brand, size: '42', description: null, budgetKopecks: 120000 }
    await db.insert(wantedRequests).values(Array.from({ length: wantedLimits.active - 1 }, () => ({
      ...fields, id: randomUUID(), buyerId: buyer.userId,
    })))

    const submit = (id: string) => app.inject({
      method: 'POST', url: '/api/wanted', headers: buyer.headers, payload: { id, ...fields },
    })
    const responses = await Promise.all([submit(randomUUID()), submit(randomUUID())])
    expect(responses.map(({ statusCode }) => statusCode).sort()).toEqual([201, 409])
    const created = responses.find(({ statusCode }) => statusCode === 201)!.json<{ id: string }>()
    expect(responses.find(({ statusCode }) => statusCode === 409)!.json()).toEqual({ code: 'preference_limit' })

    const retry = await submit(created.id)
    expect(retry.statusCode).toBe(201)
    expect(retry.json()).toEqual(created)
    const mine = await app.inject({ url: '/api/wanted/mine', headers: buyer.headers })
    expect(mine.statusCode).toBe(200)
    expect(mine.json().items).toHaveLength(wantedLimits.active)
    const submitted = await db.select({ id: auditEvents.objectId }).from(auditEvents)
      .where(and(eq(auditEvents.actorId, buyer.userId), eq(auditEvents.objectType, 'wanted_request'), eq(auditEvents.action, 'submit')))
    expect(submitted).toEqual([{ id: created.id }])
  })

  test('moderates wanted requests and accepts only matching published offers from their owners', async () => {
    const buyer = await login()
    const admin = await login()
    wantedAdminId = admin.userId
    const { db } = database
    await db.insert(schema.userRoles).values([{ userId: admin.userId, role: 'admin' }, { userId: sellerId, role: 'seller' }])
    const [seller] = await db.select({ telegramId: users.telegramId }).from(users).where(eq(users.id, sellerId))
    const signedSeller = await login(Number(seller.telegramId))
    const id = randomUUID()
    const created = await app.inject({ method: 'POST', url: '/api/wanted', headers: buyer.headers, payload: {
      id, title: 'DEMO обувь', category: 'shoes', brand, size: '42', description: null, budgetKopecks: 120000,
    } })
    expect(created.statusCode).toBe(201)
    expect(created.json().status).toBe('pending')
    const url = '/api/wanted/' + id
    const decision = (headers: typeof buyer.headers) => app.inject({
      method: 'PUT', url: '/api/admin/wanted/' + id, headers, payload: { decision: 'open' },
    })
    expect((await app.inject({ url })).statusCode).toBe(404)
    expect((await decision(buyer.headers)).statusCode).toBe(403)
    expect((await decision(admin.headers)).json().status).toBe('open')
    expect((await app.inject({ url })).statusCode).toBe(200)
    const offer = (listingId: string) => app.inject({
      method: 'POST', url: url + '/offers', headers: signedSeller.headers, payload: { listingId },
    })
    expect((await offer(draftId)).statusCode).toBe(404)
    expect((await offer(second.listingId)).statusCode).toBe(204)
    expect((await offer(second.listingId)).statusCode).toBe(204)
    const owned = '/api/wanted/mine/' + id
    expect((await app.inject({ url: owned, headers: admin.headers })).statusCode).toBe(404)
    expect((await app.inject({ url: owned, headers: buyer.headers })).json()).toMatchObject({ offers: [{ id: second.listingId }] })
    expect((await app.inject({ method: 'PUT', url: owned + '/close', headers: buyer.headers })).json().status).toBe('closed')
    expect((await app.inject({ url })).statusCode).toBe(404)
  })

  test('reports prices from comparable active offers with a sufficient sample', async () => {
    const url = listingUrl(second.listingId) + '/price-check'
    expect((await app.inject({ url })).json()).toEqual({ comparison: null })
    await Promise.all(Array.from({ length: 3 }, () => publish(hiddenSellerId, expertId, 'shoes', '42')))
    expect((await app.inject({ url })).json()).toEqual({
      comparison: { count: 3, currency: 'RUB', minKopecks: 99050, medianKopecks: 99050, maxKopecks: 99050 },
    })
  })

  test('rolls back signed activity when the daily counter cannot be updated', async () => {
    const { db } = database
    const { listingDailyMetrics } = schema
    const buyer = await login()
    const { listingId } = await publish(hiddenSellerId, expertId, 'accessories', 'One size')
    const [publication] = await db.select({ id: publications.id }).from(publications)
      .where(eq(publications.listingId, listingId))
    const key = randomUUID()
    const activity = () => app.inject({
      method: 'POST', url: listingUrl(listingId) + '/activity', headers: buyer.headers,
      payload: { publicationId: publication.id, event: 'view', key },
    })
    const events = async () => (await db.execute(sql`SELECT 1 FROM analytics_events
      WHERE user_id = ${buyer.userId} AND publication_id = ${publication.id} AND event_key = ${key}`)).rows
    const metrics = () => db.select({ views: sql<string>`${listingDailyMetrics.views}::text` }).from(listingDailyMetrics)
      .where(eq(listingDailyMetrics.listingId, listingId))

    // Use this fixture's counter to induce a database write failure without changing the schema.
    const maxViews = '9223372036854775807'
    await db.insert(listingDailyMetrics).values({
      listingId, day: sql`(now() at time zone 'UTC')::date`, views: sql`${maxViews}::bigint`,
    })
    try {
      expect((await activity()).statusCode).toBe(500)
      expect(await events()).toHaveLength(0)
      expect(await metrics()).toEqual([{ views: maxViews }])

      await db.update(listingDailyMetrics).set({ views: 0 }).where(eq(listingDailyMetrics.listingId, listingId))
      expect((await activity()).statusCode).toBe(204)
      expect((await activity()).statusCode).toBe(204)
      expect(await events()).toHaveLength(1)
      expect(await metrics()).toEqual([{ views: '1' }])
    } finally {
      await db.delete(listingDailyMetrics).where(eq(listingDailyMetrics.listingId, listingId))
    }
  })
})

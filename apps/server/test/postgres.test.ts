import { createHash, randomInt, randomUUID } from 'node:crypto'
import { openDatabase, schema } from '@rayl/database'
import type { Database } from '@rayl/database'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { FastifyInstance, InjectOptions } from 'fastify'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { adminStore } from '../src/admin/store.js'
import { createApp } from '../src/app.js'
import { applicationsStore } from '../src/applications/store.js'
import { bootstrapAdmin } from '../src/auth/bootstrap-admin.js'
import { postgresSessionStore } from '../src/auth/postgres-store.js'
import { catalogStore } from '../src/catalog/store.js'
import { botToken, initialTime, signedData } from './telegram-data.js'

const url = process.env.RAYL_TEST_DATABASE_URL
const origin = 'https://rayl.test'
const now = () => new Date(initialTime)
const { auditEvents, checkMedia, checks, listingRevisions, listings, listingStatusEvents, mediaAssets,
  publications, sessions, userRoles, users } = schema

const newTelegramId = () => randomInt(1_000_000_000_000, 100_000_000_000_000)

async function insertUser(db: Database) {
  const [user] = await db.insert(users)
    .values({ telegramId: BigInt(newTelegramId()), displayName: 'Synthetic account' }).returning({ id: users.id })
  return user.id
}

async function login(app: FastifyInstance) {
  const telegramId = newTelegramId()
  const result = await app.inject({ method: 'POST', url: '/api/auth/telegram', headers: { origin },
    payload: { initData: signedData(initialTime / 1000, telegramId) } })
  expect(result.statusCode).toBe(201)
  const { user, csrfToken } = result.json()
  return { id: user.id as string, telegramId: String(telegramId), headers: { origin,
    cookie: String(result.headers['set-cookie']).split(';', 1)[0], 'x-csrf-token': csrfToken as string } }
}

describe.skipIf(!url)('PostgreSQL 18 integration', () => {
  let database: ReturnType<typeof openDatabase>

  beforeAll(async () => {
    database = openDatabase(url!)
    const version = await database.db.execute<{ server_version_num: string }>(sql`SHOW server_version_num`)
    expect(Number(version.rows[0].server_version_num)).toBeGreaterThanOrEqual(180000)
    expect(Number(version.rows[0].server_version_num)).toBeLessThan(190000)
  })

  afterAll(async () => {
    await database?.close()
  })

  test('shares replay protection, live roles and revocation across API instances', async () => {
    const { db } = database
    const otherDatabase = openDatabase(url!)
    const first = createApp({ store: postgresSessionStore(db), botToken, origin, now })
    const second = createApp({ store: postgresSessionStore(otherDatabase.db), botToken, origin, now })
    const id = newTelegramId()
    const launch = signedData(initialTime / 1000, id)
    const login = { method: 'POST', url: '/api/auth/telegram', headers: { origin }, payload: { initData: launch } } as const

    try {
      const results = await Promise.all([first.inject(login), second.inject(login)])
      expect(results.map(({ statusCode }) => statusCode).sort()).toEqual([201, 409])
      const success = results.find((response) => response.statusCode === 201)!
      const { user, csrfToken } = success.json()
      expect(user).toMatchObject({ telegramId: String(id), displayName: 'Test + & User' })
      const cookie = String(success.headers['set-cookie']).split(';', 1)[0]
      const token = cookie.slice(cookie.indexOf('=') + 1)
      const tokenHash = createHash('sha256').update(token).digest('hex')
      const [stored] = await db.select().from(sessions).where(eq(sessions.userId, user.id))
      expect(stored.tokenHash).toBe(tokenHash)
      expect(stored.revokedAt).toBeNull()

      const access = { url: '/api/admin/access', headers: { cookie } }
      expect((await second.inject(access)).statusCode).toBe(403)
      await db.insert(userRoles).values({ userId: user.id, role: 'admin' })
      expect((await second.inject(access)).json()).toEqual({ role: 'admin' })
      await db.delete(userRoles).where(and(eq(userRoles.userId, user.id), eq(userRoles.role, 'admin')))
      expect((await second.inject(access)).statusCode).toBe(403)

      const logout = await second.inject({
        method: 'POST', url: '/api/auth/logout', headers: { cookie, origin, 'x-csrf-token': csrfToken },
      })
      expect(logout.statusCode).toBe(204)
      expect((await first.inject({ url: '/api/auth/session', headers: { cookie } })).statusCode).toBe(401)
      const [revoked] = await db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash))
      expect(revoked.revokedAt).toEqual(now())
      expect((await first.inject(login)).statusCode).toBe(409)

      await db.update(users).set({ state: 'suspended' }).where(eq(users.id, user.id))
      const suspended = await second.inject({ ...login, payload: { initData: signedData(initialTime / 1000, id) } })
      expect(suspended.statusCode).toBe(403)
    } finally {
      await Promise.all([first.close(), second.close()])
      await otherDatabase.close()
    }
  })

  test('bootstraps a single administrator and records the operation', async () => {
    const { db } = database
    const telegramIds = [BigInt(newTelegramId()), BigInt(newTelegramId())]
    const accounts = await db.insert(users).values(telegramIds.map((telegramId) => ({
      telegramId, displayName: 'Synthetic admin candidate',
    }))).returning({ id: users.id })

    const accountIds = accounts.map(({ id }) => id)
    try {
      expect(await bootstrapAdmin(db, BigInt(newTelegramId()))).toBe('user_not_found')
      const result = await Promise.all(telegramIds.map((id) => bootstrapAdmin(db, id)))
      expect(result.sort()).toEqual(['admin_exists', 'created'])
      const [admin] = await db.select().from(userRoles).where(eq(userRoles.role, 'admin'))
      expect(accountIds).toContain(admin.userId)
      const [audit] = await db.select().from(auditEvents).where(eq(auditEvents.objectId, admin.userId))
      expect(audit).toMatchObject({ action: 'bootstrap_admin', actorId: null, requestId: expect.any(String) })
    } finally {
      await db.delete(userRoles).where(and(eq(userRoles.role, 'admin'), inArray(userRoles.userId, accountIds)))
    }
  })

  test('allows only one active publication of its own approved revision', async () => {
    const { db } = database
    const [ownerId, expertId] = await Promise.all([insertUser(db), insertUser(db)])
    const [first, second] = await db.insert(listings).values([{ ownerId }, { ownerId }])
      .returning({ id: listings.id })
    const [revision, otherRevision] = await db.insert(listingRevisions).values([
      { listingId: first.id, revisionNumber: 1 },
      { listingId: second.id, revisionNumber: 1, status: 'approved' },
    ]).returning({ id: listingRevisions.id })

    await expect(db.update(listings).set({ workingRevisionId: otherRevision.id }).where(eq(listings.id, first.id)))
      .rejects.toHaveProperty('cause.constraint', 'listings_own_working_revision_fk')
    await db.update(listings).set({ workingRevisionId: revision.id }).where(eq(listings.id, first.id))

    const [approved, rejected] = await db.insert(checks).values([
      { revisionId: revision.id, expertId, method: 'photo', checklistVersion: '1', result: 'approved', closedAt: now() },
      { revisionId: revision.id, expertId, method: 'photo', checklistVersion: '1', result: 'rejected', closedAt: now() },
    ]).returning({ id: checks.id })
    const publication = { listingId: first.id, revisionId: revision.id, checkId: approved.id, publishedAt: now() }

    await expect(db.insert(publications).values(publication))
      .rejects.toHaveProperty('cause.constraint', 'publications_own_revision_fk')
    await db.update(listingRevisions).set({ status: 'approved' }).where(eq(listingRevisions.id, revision.id))
    await expect(db.insert(publications).values({ ...publication, listingId: second.id }))
      .rejects.toHaveProperty('cause.constraint', 'publications_own_revision_fk')
    await expect(db.insert(publications).values({ ...publication, listingId: second.id, revisionId: otherRevision.id }))
      .rejects.toHaveProperty('cause.constraint', 'publications_approved_check_fk')
    await expect(db.insert(publications).values({ ...publication, checkId: rejected.id }))
      .rejects.toHaveProperty('cause.constraint', 'publications_approved_check_fk')
    const [published] = await db.insert(publications).values(publication).returning({ id: publications.id })
    await expect(db.insert(publications).values(publication))
      .rejects.toHaveProperty('cause.constraint', 'publications_one_active')
    await db.update(publications).set({ withdrawnAt: now() }).where(eq(publications.id, published.id))
    await db.insert(publications).values(publication)
  })

  test('keeps closed checks, their evidence and status history immutable', async () => {
    const { db } = database
    const [ownerId, expertId] = await Promise.all([insertUser(db), insertUser(db)])
    const [listing] = await db.insert(listings).values({ ownerId }).returning({ id: listings.id })
    const [revision] = await db.insert(listingRevisions).values({ listingId: listing.id, revisionNumber: 1 })
      .returning({ id: listingRevisions.id })
    const [check] = await db.insert(checks).values({
      revisionId: revision.id, expertId, method: 'photo', checklistVersion: '1',
    }).returning({ id: checks.id })
    const [asset] = await db.insert(mediaAssets).values({
      ownerId, storageKey: 'test/' + revision.id, mimeType: 'image/jpeg', byteSize: 1, sha256: 'a'.repeat(64),
    }).returning({ id: mediaAssets.id })

    await db.insert(checkMedia).values({ checkId: check.id, sourceAssetId: asset.id })
    await db.update(checks).set({ closedAt: now(), result: 'approved' }).where(eq(checks.id, check.id))
    await expect(db.update(checks).set({ publicSummary: 'Changed' }).where(eq(checks.id, check.id)))
      .rejects.toHaveProperty('cause.code', '23514')
    await expect(db.delete(checkMedia).where(eq(checkMedia.checkId, check.id)))
      .rejects.toHaveProperty('cause.code', '23514')
    await expect(db.transaction(async (tx) => {
      await tx.execute(sql`TRUNCATE check_media`)
      tx.rollback()
    })).rejects.toHaveProperty('cause.code', '23514')

    const [event] = await db.insert(listingStatusEvents).values({
      revisionId: revision.id, actorId: expertId, fromStatus: 'in_review', toStatus: 'approved', checkId: check.id,
    }).returning({ id: listingStatusEvents.id })
    await expect(db.delete(listingStatusEvents).where(eq(listingStatusEvents.id, event.id)))
      .rejects.toHaveProperty('cause.code', '23514')
  })

  test('admin searches verified Telegram usernames and accounts can change or remove their username', async () => {
    const { db } = database
    const app = createApp({ botToken, origin, now, store: postgresSessionStore(db), adminOptions: { admin: adminStore(db) } })
    const administrator = await login(app)
    const accountId = newTelegramId()
    const tag = `Rayl_${randomUUID().slice(0, 8)}`
    const relaunch = (username?: string) => app.inject({
      method: 'POST', url: '/api/auth/telegram', headers: { origin },
      payload: { initData: signedData(initialTime / 1000, accountId, username) },
    })
    const search = (username: string, headers: InjectOptions['headers'] = administrator.headers) => app.inject({
      url: '/api/admin/users?q=' + encodeURIComponent('@' + username), headers,
    })

    try {
      await db.insert(userRoles).values({ userId: administrator.id, role: 'admin' })
      const first = await relaunch(tag)
      expect(first.statusCode).toBe(201)
      expect(first.json().user).not.toHaveProperty('telegramUsername')
      expect((await search(tag, {})).statusCode).toBe(401)
      expect((await search(tag.toUpperCase())).json().items).toMatchObject([
        { telegramId: String(accountId), telegramUsername: tag.toLowerCase() },
      ])
      expect((await search(tag.slice(0, -1))).json().items).toMatchObject([{ telegramId: String(accountId) }])
      expect((await relaunch(tag + '_new')).statusCode).toBe(201)
      expect((await search(tag)).json().items).toMatchObject([{ telegramUsername: (tag + '_new').toLowerCase() }])
      expect((await search(tag + '_NEW')).json().items).toMatchObject([{ telegramId: String(accountId) }])
      expect((await relaunch()).statusCode).toBe(201)
      expect((await search(tag + '_new')).json().items).toEqual([])
    } finally {
      await db.delete(userRoles).where(and(eq(userRoles.userId, administrator.id), eq(userRoles.role, 'admin')))
      await app.close()
    }
  })

  test('applies current administrative roles to user, listing and report reads', async () => {
    const { db } = database
    const actor = await insertUser(db)
    const admin = adminStore(db)
    const search = () => admin.searchUsers(actor, actor)
    const listingPage = () => admin.listings({ id: randomUUID(), page: 1 }, actor)
    const queue = () => admin.reportQueue({ state: 'open', page: 1 }, actor)
    const dropRole = (role: 'admin' | 'moderator') => db.delete(userRoles)
      .where(and(eq(userRoles.userId, actor), eq(userRoles.role, role)))
    const forbidden = { status: 403, code: 'forbidden' }

    try {
      await db.insert(userRoles).values({ userId: actor, role: 'admin' })
      await expect(search()).resolves.toMatchObject({ items: [{ id: actor }] })
      await expect(listingPage()).resolves.toMatchObject({ items: [] })
      await expect(queue()).resolves.toMatchObject({ items: expect.any(Array) })

      await db.insert(userRoles).values({ userId: actor, role: 'moderator' })
      await dropRole('admin')
      await expect(search()).rejects.toMatchObject(forbidden)
      await expect(admin.searchUsers(actor, '@')).rejects.toMatchObject(forbidden)
      await expect(listingPage()).resolves.toMatchObject({ items: [] })
      await expect(queue()).resolves.toMatchObject({ items: expect.any(Array) })

      await dropRole('moderator')
      await expect(listingPage()).rejects.toMatchObject(forbidden)
      await expect(queue()).rejects.toMatchObject(forbidden)
    } finally {
      await dropRole('admin')
      await dropRole('moderator')
    }
  })

  test('admin searches in Cyrillic, edits live roles once and cannot remove the last administrator', async () => {
    const { db } = database
    const store = postgresSessionStore(db)
    let pausedSeller: { id: string; checked: () => void; resume: Promise<void> } | undefined
    const app = createApp({ botToken, origin, now, store: {
      ...store,
      async find(...args) {
        const identity = await store.find(...args)
        const paused = pausedSeller
        if (paused && identity?.user.id === paused.id && identity.roles.includes('seller')) {
          pausedSeller = undefined
          paused.checked()
          await paused.resume
        }
        return identity
      },
    },
      adminOptions: { admin: adminStore(db) },
      applicationsOptions: { applications: applicationsStore(db, new Set()) } })
    const admin = await login(app)
    const member = await login(app)
    const displayName = `Синтетический покупатель ${member.telegramId}`
    const query = '/api/admin/users?q=' + encodeURIComponent(`сИНТЕТИЧЕСКИЙ ПОКУПАТЕЛЬ ${member.telegramId}`)
    const roles = `/api/admin/users/${member.id}/roles`
    const change = (role: string, enabled: boolean, headers = admin.headers) =>
      app.inject({ method: 'PUT', url: roles, headers, payload: { role, enabled } })
    try {
      await db.update(users).set({ displayName }).where(eq(users.id, member.id))
      await db.insert(userRoles).values({ userId: admin.id, role: 'admin' })
      expect((await app.inject({ url: query })).statusCode).toBe(401)
      expect((await app.inject({ url: query, headers: member.headers })).statusCode).toBe(403)
      const search = await app.inject({ url: query, headers: admin.headers })
      expect(search.statusCode, search.body).toBe(200)
      expect(search.json().items).toContainEqual({ id: member.id, displayName,
        telegramId: member.telegramId, telegramUsername: null, state: 'active', roles: ['buyer'] })
      expect((await app.inject({ url: '/api/admin/users?q=' + member.telegramId, headers: admin.headers })).json().items)
        .toMatchObject([{ id: member.id }])
      expect((await change('seller', true, member.headers)).statusCode).toBe(403)
      expect((await change('seller', true, { ...admin.headers, origin: 'https://other.test' })).statusCode).toBe(403)
      expect((await change('seller', true, { ...admin.headers, 'x-csrf-token': member.headers['x-csrf-token'] })).statusCode).toBe(403)
      expect((await change('unknown', true)).statusCode).toBe(400)

      // Force the audit insert to violate NOT NULL and verify that the grant rolls back.
      await expect(adminStore(db).changeRole(member.id, { id: admin.id, requestId: null! }, { role: 'seller', enabled: true }))
        .rejects.toHaveProperty('cause.column', 'request_id')
      expect((await app.inject({ url: '/api/applications', headers: member.headers })).statusCode).toBe(403)

      const grants = await Promise.all([change('seller', true), change('seller', true)])
      for (const response of grants) {
        expect(response.statusCode, response.body).toBe(200)
        expect(response.json().roles).toEqual(['buyer', 'seller'])
      }
      expect((await app.inject({ url: '/api/applications', headers: member.headers })).statusCode).toBe(200)
      const checked = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      pausedSeller = { id: member.id, checked: checked.resolve, resume: resume.promise }
      const draftId = randomUUID()
      const pendingDraft = Promise.resolve(app.inject({ url: '/api/applications', method: 'POST',
        headers: member.headers, payload: { id: draftId } }))
      try {
        await checked.promise
        expect((await change('seller', false)).json().roles).toEqual(['buyer'])
      } finally {
        resume.resolve()
      }
      expect((await pendingDraft).statusCode).toBe(403)
      expect(await db.select().from(listings).where(eq(listings.id, draftId))).toHaveLength(0)
      expect((await change('seller', false)).statusCode).toBe(200)
      expect((await app.inject({ url: '/api/applications', headers: member.headers })).statusCode).toBe(403)
      expect((await app.inject({ url: '/api/auth/session', headers: member.headers })).json().roles).toEqual(['buyer'])
      const rows = await db.select().from(auditEvents).where(eq(auditEvents.objectId, member.id))
      expect(rows).toHaveLength(2)
      expect(rows).toEqual(expect.arrayContaining(['grant_role:seller', 'revoke_role:seller'].map((action) =>
        expect.objectContaining({ action, actorId: admin.id, objectType: 'user', requestId: expect.any(String) }))))
      const last = await app.inject({ method: 'PUT', url: `/api/admin/users/${admin.id}/roles`,
        headers: admin.headers, payload: { role: 'admin', enabled: false } })
      expect(last.statusCode).toBe(409)
      expect(last.json()).toEqual({ code: 'last_admin' })
    } finally {
      await db.delete(userRoles).where(and(eq(userRoles.userId, admin.id), eq(userRoles.role, 'admin')))
      await app.close()
    }
  })

  test('suspends accounts, revokes existing sessions and protects the last administrator', async () => {
    const { db } = database
    const app = createApp({ store: postgresSessionStore(db), botToken, origin, now,
      adminOptions: { admin: adminStore(db) } })
    const administrator = await login(app)
    const target = await login(app)
    const state = (id: string, headers: Record<string, string>, suspended: boolean) => app.inject({
      method: 'PUT', url: `/api/admin/users/${id}/state`, headers,
      payload: { suspended, reason: 'DEMO нарушение правил' },
    })
    try {
      await db.insert(userRoles).values({ userId: administrator.id, role: 'admin' })
      expect((await state(administrator.id, administrator.headers, true)).json()).toEqual({ code: 'last_admin' })
      expect((await state(target.id, target.headers, true)).statusCode).toBe(403)
      expect((await state(target.id, { origin, cookie: administrator.headers.cookie }, true)).statusCode).toBe(403)
      expect((await state(target.id, administrator.headers, true)).json().state).toBe('suspended')
      expect((await state(target.id, administrator.headers, true)).json().state).toBe('suspended')
      expect((await app.inject({ url: '/api/auth/session', headers: target.headers })).statusCode).toBe(401)
      const relaunch = (offset: number) => app.inject({ method: 'POST', url: '/api/auth/telegram', headers: { origin },
        payload: { initData: signedData(initialTime / 1000 - offset, Number(target.telegramId)) } })
      expect((await relaunch(1)).statusCode).toBe(403)
      expect((await state(target.id, administrator.headers, false)).json().state).toBe('active')
      expect((await app.inject({ url: '/api/auth/session', headers: target.headers })).statusCode).toBe(401)
      expect((await relaunch(2)).statusCode).toBe(201)
      const events = await db.select().from(auditEvents).where(eq(auditEvents.objectId, target.id))
      expect(events.map(({ action }) => action).sort()).toEqual(['reinstate_user', 'suspend_user'])
    } finally {
      await db.delete(userRoles).where(and(eq(userRoles.userId, administrator.id), eq(userRoles.role, 'admin')))
      await app.close()
    }
  })

  test('records a single report decision and withdraws only the reported revision', async () => {
    const { db } = database
    const { applicationMedia, reports, revisionMedia } = schema
    const allowlist = new Set(['www.avito.ru'])
    const app = createApp({ store: postgresSessionStore(db), botToken, origin, now,
      adminOptions: { admin: adminStore(db) },
      catalogOptions: { catalog: catalogStore(db, allowlist) }, applicationsOptions: { applications: applicationsStore(db, allowlist) } })
    const seller = await login(app)
    const buyer = await login(app)
    const admin = await login(app)
    function send(method: InjectOptions['method'], url: string, headers?: Record<string, string>, payload?: object) {
      return app.inject({ method, url, headers, payload })
    }
    const approvedRevision = async (listingId: string, revisionNumber: number, expertId: string) => {
      const [revision] = await db.insert(listingRevisions).values({ listingId, revisionNumber,
        status: 'approved', model: 'Синтетическая куртка ' + revisionNumber,
        sellerUrl: 'https://www.avito.ru/test/1' }).returning()
      const [check] = await db.insert(checks).values({ revisionId: revision.id, expertId,
        method: 'photo', checklistVersion: '1' }).returning()
      const [source, derivative] = await db.insert(mediaAssets).values(Array.from({ length: 2 }, () => ({
        ownerId: seller.id, storageKey: randomUUID(), mimeType: 'image/jpeg', byteSize: 1,
        sha256: 'a'.repeat(64), status: 'ready' as const,
      }))).returning()
      await db.insert(applicationMedia).values({ assetId: derivative.id, visibility: 'public', bytes: Buffer.from([1]) })
      await db.insert(revisionMedia).values({ revisionId: revision.id, assetId: source.id, purpose: 'photo', position: 0 })
      await db.insert(checkMedia).values({ checkId: check.id, sourceAssetId: source.id, publicAssetId: derivative.id })
      await db.update(checks).set({ closedAt: now(), result: 'approved' }).where(eq(checks.id, check.id))
      await db.update(listings).set({ workingRevisionId: revision.id }).where(eq(listings.id, listingId))
      return { revision, check, derivative }
    }
    try {
      await db.insert(userRoles).values([{ userId: admin.id, role: 'admin' }, { userId: seller.id, role: 'seller' }])
      const expertId = await insertUser(db)
      const [listing] = await db.insert(listings).values({ ownerId: seller.id }).returning()
      const first = await approvedRevision(listing.id, 1, expertId)
      const [published] = await db.insert(publications).values({ listingId: listing.id,
        revisionId: first.revision.id, checkId: first.check.id }).returning()
      const itemPath = `/api/listings/${listing.id}`
      const reportPath = `${itemPath}/reports`
      const report = { id: randomUUID(), publicationId: published.id, reason: 'Синтетическая причина жалобы' }
      expect((await send('GET', itemPath)).json().publicationId).toBe(published.id)
      expect((await send('POST', reportPath, { origin }, report)).statusCode).toBe(401)
      expect((await send('POST', reportPath, { cookie: buyer.headers.cookie, origin }, report)).statusCode).toBe(403)
      expect((await send('POST', reportPath, buyer.headers, { ...report, reason: '  ' })).statusCode).toBe(400)
      for (const response of await Promise.all([send('POST', reportPath, buyer.headers, report),
        send('POST', reportPath, buyer.headers, report)])) {
        expect(response.statusCode, response.body).toBe(201)
        expect(response.json()).toEqual({ id: report.id })
      }
      expect((await send('GET', '/api/admin/reports', buyer.headers)).statusCode).toBe(403)
      expect((await send('GET', '/api/admin/reports', admin.headers)).json().items).toContainEqual(expect.objectContaining({
        ...report, model: first.revision.model, reporter: expect.objectContaining({ id: buyer.id }), decision: null,
      }))

      const second = await approvedRevision(listing.id, 2, expertId)
      const publishPath = `/api/applications/${listing.id}/publish`
      const replaced = await send('POST', publishPath, seller.headers, { version: 0 })
      expect(replaced.statusCode, replaced.body).toBe(200)
      const active = (await send('GET', itemPath)).json()
      expect(active.publicationId).not.toBe(published.id)
      expect((await send('POST', reportPath, buyer.headers, { ...report, id: randomUUID() })).json())
        .toEqual({ code: 'version_conflict' })
      const decisionPath = (id: string) => `/api/admin/reports/${id}/decision`
      const decision = { outcome: 'withdraw', reason: 'Синтетическое решение модератора' }
      expect((await send('PUT', decisionPath(report.id), buyer.headers, decision)).statusCode).toBe(403)
      expect((await send('PUT', decisionPath(report.id), { cookie: admin.headers.cookie, origin }, decision)).statusCode).toBe(403)
      expect((await send('PUT', decisionPath(report.id), { ...admin.headers, origin: 'https://other.test' }, decision)).statusCode).toBe(403)
      expect((await send('PUT', decisionPath(report.id), admin.headers, { ...decision, reason: '' })).statusCode).toBe(400)
      expect((await send('PUT', decisionPath(report.id), admin.headers, decision)).json().decision).toMatchObject(decision)
      expect((await send('GET', itemPath)).json().publicationId).toBe(active.publicationId)
      expect((await send('GET', `${itemPath}/materials/${first.derivative.id}`)).statusCode).toBe(404)
      const livePhoto = `${itemPath}/materials/${second.derivative.id}`
      expect((await send('GET', livePhoto)).statusCode).toBe(200)

      const profilePath = '/api/seller/profile'
      const profile = { displayName: 'DEMO Магазин', publicNickname: '@demo_store' }
      expect((await send('PUT', profilePath, buyer.headers, profile)).statusCode).toBe(403)
      expect((await send('PUT', profilePath, seller.headers, profile)).json()).toEqual(profile)
      expect((await send('GET', itemPath)).json().seller).toMatchObject(profile)
      expect((await send('GET', `/api/sellers/${seller.id}`)).json()).toMatchObject(profile)

      const activity = (publicationId: string, event: string, requestOrigin = origin) =>
        send('POST', itemPath + '/activity', { origin: requestOrigin }, { publicationId, event })
      expect((await activity(published.id, 'view')).statusCode).toBe(404)
      expect((await activity(active.publicationId, 'view', 'https://other.test')).statusCode).toBe(403)
      for (const response of await Promise.all([
        activity(active.publicationId, 'view'), activity(active.publicationId, 'view'), activity(active.publicationId, 'outbound'),
      ])) expect(response.statusCode).toBe(204)
      const adminPath = '/api/admin/listings'
      expect((await send('GET', adminPath, buyer.headers)).statusCode).toBe(403)
      const adminListing = (await send('GET', adminPath + '?id=' + listing.id, admin.headers)).json().items[0]
      expect(adminListing).toMatchObject({ id: listing.id, published: true, views: 2, outbound: 1 })
      const moderationPath = `${adminPath}/${listing.id}/moderation`
      const moderation = { version: adminListing.version, blocked: true, reason: 'DEMO нарушение' }
      expect((await send('PUT', moderationPath, admin.headers, { ...moderation, version: 0 })).statusCode).toBe(409)
      const blocked = await send('PUT', moderationPath, admin.headers, moderation)
      expect(blocked.statusCode, blocked.body).toBe(200)
      expect((await send('GET', livePhoto)).statusCode).toBe(404)
      expect((await activity(active.publicationId, 'outbound')).statusCode).toBe(404)
      expect((await send('POST', publishPath, seller.headers, { version: blocked.json().version })).json())
        .toEqual({ code: 'moderated_revision' })
      const released = (await send('PUT', moderationPath, admin.headers, {
        version: blocked.json().version, blocked: false, reason: 'DEMO снятие ограничения',
      })).json()
      expect((await send('GET', itemPath)).statusCode).toBe(404)
      const republished = await send('POST', publishPath, seller.headers, { version: released.version })
      expect(republished.statusCode).toBe(200)
      const republishedVersion = republished.json().version
      active.publicationId = (await send('GET', itemPath)).json().publicationId

      const keptReport = { ...report, id: randomUUID(), publicationId: active.publicationId }
      expect((await send('POST', reportPath, buyer.headers, keptReport)).statusCode).toBe(201)
      const keep = { outcome: 'keep', reason: 'Синтетическая жалоба отклонена' }
      expect((await send('PUT', decisionPath(keptReport.id), admin.headers, keep)).json().decision).toMatchObject(keep)
      expect((await send('GET', livePhoto)).statusCode).toBe(200)

      const currentReport = { ...report, id: randomUUID(), publicationId: active.publicationId }
      expect((await send('POST', reportPath, buyer.headers, currentReport)).statusCode).toBe(201)
      await expect(adminStore(db).decideReport(currentReport.id, { id: admin.id, requestId: null! },
        { outcome: 'withdraw', reason: decision.reason })).rejects.toHaveProperty('cause.column', 'request_id')
      expect((await send('GET', livePhoto)).statusCode).toBe(200)
      expect((await send('GET', '/api/admin/reports', admin.headers)).json().items)
        .toContainEqual(expect.objectContaining({ id: currentReport.id, decision: null }))
      const attempts = await Promise.all([send('PUT', decisionPath(currentReport.id), admin.headers, decision),
        send('PUT', decisionPath(currentReport.id), admin.headers, decision)])
      for (const response of attempts) {
        expect(response.statusCode, response.body).toBe(200)
        expect(response.json().decision).toMatchObject(decision)
      }
      expect(attempts[1].json()).toEqual(attempts[0].json())
      expect((await send('PUT', decisionPath(currentReport.id), admin.headers, { ...decision, outcome: 'keep' })).json())
        .toEqual({ code: 'report_decided' })
      const replay = await send('POST', `/api/listings/${listing.id.toUpperCase()}/reports`, buyer.headers,
        { ...currentReport, id: currentReport.id.toUpperCase(), publicationId: currentReport.publicationId.toUpperCase() })
      expect(replay.statusCode).toBe(201)
      expect(replay.json()).toEqual({ id: currentReport.id })
      expect((await send('POST', reportPath, buyer.headers, { ...currentReport, id: randomUUID() })).statusCode).toBe(404)
      expect((await send('GET', itemPath)).statusCode).toBe(404)
      expect((await send('GET', livePhoto)).statusCode).toBe(404)
      expect((await send('POST', publishPath, seller.headers, { version: republishedVersion })).json())
        .toEqual({ code: 'version_conflict' })
      expect((await send('POST', publishPath, seller.headers, { version: republishedVersion + 1 })).json())
        .toEqual({ code: 'moderated_revision' })
      const saved = await db.select().from(reports).where(eq(reports.listingId, listing.id))
      expect(saved).toHaveLength(3)
      const audit = await db.select().from(auditEvents).where(eq(auditEvents.objectId, currentReport.id))
      expect(audit).toMatchObject([{ action: 'report_withdraw', actorId: admin.id, requestId: expect.any(String) }])
      const events = await db.select().from(listingStatusEvents).where(and(eq(listingStatusEvents.revisionId, second.revision.id),
        eq(listingStatusEvents.publicationAction, 'withdrawn')))
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ actorId: admin.id, reason: decision.reason }),
        expect.objectContaining({ actorId: admin.id, reason: moderation.reason }),
      ]))
      expect(events).toHaveLength(2)
      expect((await send('GET', '/api/admin/reports?state=resolved', admin.headers)).json().items)
        .toContainEqual(expect.objectContaining({ id: currentReport.id, decision: expect.objectContaining(decision) }))
      expect((await send('PUT', `/api/admin/users/${buyer.id}/roles`, admin.headers,
        { role: 'buyer', enabled: false })).statusCode).toBe(200)
      expect((await send('POST', reportPath, buyer.headers, currentReport)).statusCode).toBe(403)
      await approvedRevision(listing.id, 3, expertId)
      expect((await send('POST', publishPath, seller.headers, { version: republishedVersion + 1 })).statusCode).toBe(200)
      expect((await send('GET', itemPath)).json().model).toBe('Синтетическая куртка 3')
    } finally {
      await db.delete(userRoles).where(and(eq(userRoles.userId, admin.id), eq(userRoles.role, 'admin')))
      await app.close()
    }
  })
})

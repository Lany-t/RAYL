import { execFileSync, spawnSync } from 'node:child_process'
import { randomInt, randomUUID } from 'node:crypto'
import { openDatabase, schema } from '@rayl/database'
import {
  applicationSchema, applicationsSchema, listingDetailSchema, photoChecklist, photoLimits, sessionSchema,
} from '@rayl/shared'
import type { Application, DraftFields, ReviewDecision, UserRole } from '@rayl/shared'
import { and, DrizzleQueryError, eq, inArray, sql } from 'drizzle-orm'
import type { InjectOptions } from 'fastify'
import sharp from 'sharp'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { applicationsStore } from '../src/applications/store.js'
import { postgresSessionStore } from '../src/auth/postgres-store.js'
import { catalogStore } from '../src/catalog/store.js'
import { botToken, initialTime, signedData } from './telegram-data.js'

const url = process.env.RAYL_TEST_DATABASE_URL
const ffmpeg = process.env.RAYL_FFMPEG_PATH
const origin = 'https://rayl.test'
const now = () => new Date(initialTime)
const allowlist = new Set(['seller.test'])
const fields: DraftFields = {
  model: 'DEMO Куртка', brand: 'DEMO', category: 'clothing', priceKopecks: 99050, size: 'M',
  condition: 'DEMO Без дефектов', city: 'Москва', tags: ['DEMO'], sellerUrl: 'https://seller.test/jacket',
  description: 'DEMO Утеплённая куртка.', shipsOutsideAvito: true,
}
const sellerPath = (id: string) => '/api/applications/' + id
const reviewPath = (revisionId: string) => '/api/reviews/' + revisionId
const publicPath = (id: string) => '/api/listings/' + id
const photoPath = (path: string, assetId: string) => path + '/photos/' + assetId

test('retries an application snapshot once after a serialization failure', async () => {
  const database = openDatabase('postgresql://127.0.0.1/rayl_unused')
  const transaction = vi.spyOn(database.db, 'transaction')
  const failure = new DrizzleQueryError('read application snapshot', [],
    Object.assign(new Error('Synthetic serialization failure'), { code: '40001' }))
  const media = Buffer.from('DEMO photo')
  transaction.mockRejectedValueOnce(failure).mockResolvedValueOnce(media).mockRejectedValue(failure)

  try {
    const applications = applicationsStore(database.db, allowlist)
    const read = () => applications.sellerMedia(randomUUID(), randomUUID(), randomUUID(), 'photo')
    await expect(read()).resolves.toBe(media)
    expect(transaction).toHaveBeenCalledTimes(2)
    await expect(read()).rejects.toBe(failure)
    expect(transaction).toHaveBeenCalledTimes(4)

    const otherFailure = new Error('Synthetic database failure')
    transaction.mockRejectedValueOnce(otherFailure)
    await expect(read()).rejects.toBe(otherFailure)
    expect(transaction).toHaveBeenCalledTimes(5)
  } finally {
    await database.close()
  }
})

describe.skipIf(!url)('applications on PostgreSQL 18', () => {
  let database: ReturnType<typeof openDatabase>
  let app: ReturnType<typeof createApp>
  let seller: Awaited<ReturnType<typeof login>>
  let otherSeller: Awaited<ReturnType<typeof login>>
  let expert: Awaited<ReturnType<typeof login>>
  let otherExpert: Awaited<ReturnType<typeof login>>
  let buyer: Awaited<ReturnType<typeof login>>
  let original: Buffer
  let additional: Buffer
  let photoParsingCalls: number

  function send(method: InjectOptions['method'], path: string, headers?: Record<string, string>, payload?: InjectOptions['payload']) {
    return app.inject({ method, url: path, headers, payload })
  }

  async function login(...roles: UserRole[]) {
    const telegramId = randomInt(1_000_000_000_000, 100_000_000_000_000)
    const response = await send('POST', '/api/auth/telegram', { origin }, { initData: signedData(initialTime / 1000, telegramId) })
    expect(response.statusCode, response.body).toBe(201)
    const session = sessionSchema.parse(response.json())
    for (const role of roles) {
      await database.db.insert(schema.userRoles).values({ userId: session.user.id, role })
    }
    return {
      id: session.user.id,
      headers: { origin, cookie: String(response.headers['set-cookie']).split(';', 1)[0], 'x-csrf-token': session.csrfToken },
    }
  }

  async function result(response: ReturnType<typeof send>, status = 200) {
    const reply = await response
    expect(reply.statusCode, reply.body).toBe(status)
    return applicationSchema.parse(reply.json())
  }

  function createDraft(id = randomUUID()) {
    return result(send('POST', '/api/applications', seller.headers, { id }), 201)
  }

  function setFields(application: Application, nextFields = fields) {
    return result(send('PUT', sellerPath(application.id), seller.headers, { version: application.version, fields: nextFields }))
  }

  function upload(application: Application, bytes = original, headers: Record<string, string> = seller.headers) {
    return send('POST', sellerPath(application.id) + '/photos?version=' + application.version,
      { ...headers, 'content-type': 'application/octet-stream' }, bytes)
  }

  function transition(application: Application, action: 'submit' | 'revise' | 'publish' | 'withdraw') {
    return send('POST', sellerPath(application.id) + '/' + action, seller.headers, { version: application.version })
  }

  function claim(application: Application, headers = expert.headers) {
    return send('POST', reviewPath(application.revisionId) + '/claim', headers, { version: application.version })
  }

  function decision(application: Application, nextDecision: Partial<ReviewDecision> = {}, headers = expert.headers) {
    const payload: ReviewDecision = {
      version: application.version, checklistVersion: photoChecklist.version, features: ['overview', 'labels'],
      result: 'approved', note: 'DEMO Результат оценки синтетического фото', limitations: 'DEMO Только снимки',
      publicPhotoIds: [application.photos[0].id], ...nextDecision,
    }
    return send('POST', reviewPath(application.revisionId) + '/decision', headers, payload)
  }

  async function submittedDraft() {
    const draft = await setFields(await createDraft())
    expect(draft.fields).toMatchObject({ description: fields.description, shipsOutsideAvito: true })
    const withPhoto = await result(upload(draft))
    return result(transition(withPhoto, 'submit'))
  }

  async function approval(application: Application) {
    return result(decision(await result(claim(application))))
  }

  beforeAll(async () => {
    database = openDatabase(url!)
    const version = await database.db.execute<{ server_version_num: string }>(sql`SHOW server_version_num`)
    expect(Number(version.rows[0].server_version_num)).toBeGreaterThanOrEqual(180000)
    expect(Number(version.rows[0].server_version_num)).toBeLessThan(190000)
    original = await sharp({ create: { width: 1800, height: 900, channels: 3, background: '#24466a' } })
      .withExif({ IFD0: { Artist: 'DEMO person' } }).jpeg().toBuffer()
    additional = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#741032' } }).png().toBuffer()
  })

  beforeEach(async () => {
    const { db } = database
    photoParsingCalls = 0
    app = createApp({
      store: postgresSessionStore(db), botToken, origin, now,
      applicationsOptions: { applications: applicationsStore(db, allowlist, ffmpeg) },
      catalogOptions: { catalog: catalogStore(db, allowlist) },
    })
    app.addHook('preParsing', async (request, _reply, payload) => {
      if (request.method === 'POST' && request.routeOptions.url === '/api/applications/:id/photos') photoParsingCalls++
      return payload
    })
    seller = await login('seller', 'expert')
    otherSeller = await login('seller')
    expert = await login('expert')
    otherExpert = await login('expert')
    buyer = await login()
  })

  afterEach(async () => {
    await app?.close()
  })

  afterAll(async () => {
    await database?.close()
  })

  test.skipIf(!ffmpeg)('keeps a seller video private until an expert selects it and the revision is published', async () => {
    const clip = execFileSync(ffmpeg!, [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15',
      '-f', 'lavfi', '-i', 'sine=frequency=440', '-metadata', 'title=DEMO private metadata',
      '-t', '1', '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+frag_keyframe+empty_moov', '-f', 'mov', 'pipe:1',
    ])
    const draft = await setFields(await createDraft())
    const withPhoto = await result(upload(draft))
    const uploadClip = (version: number, payload: Buffer, headers = seller.headers) => send(
      'POST', sellerPath(draft.id) + '/video?version=' + version,
      { ...headers, 'content-type': 'application/octet-stream' }, payload,
    )
    expect((await uploadClip(withPhoto.version, clip, otherSeller.headers)).statusCode).toBe(404)
    expect((await uploadClip(withPhoto.version, original)).statusCode).toBe(415)
    expect((await uploadClip(withPhoto.version, clip.subarray(0, 24))).statusCode).toBe(400)
    const longClip = execFileSync(ffmpeg!, [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=size=64x64:rate=2',
      '-t', '61', '-c:v', 'libx264', '-movflags', '+frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1',
    ])
    expect((await uploadClip(withPhoto.version, longClip)).statusCode).toBe(400)
    const withVideo = await result(uploadClip(withPhoto.version, clip))
    const { id: videoId } = withVideo.video!
    const sellerVideo = sellerPath(draft.id) + '/video/' + videoId
    const expertVideo = reviewPath(withVideo.revisionId) + '/video/' + videoId
    const privatePublicUrl = publicPath(draft.id) + '/materials/' + videoId
    expect((await uploadClip(withVideo.version, clip)).statusCode).toBe(400)
    expect((await send('GET', sellerVideo, { ...seller.headers, range: 'bytes=0-15' })).statusCode).toBe(206)
    const privateClip = await send('GET', sellerVideo, seller.headers)
    const inspect = spawnSync(ffmpeg!, ['-hide_banner', '-i', 'pipe:0', '-f', 'null', '-'], {
      input: privateClip.rawPayload, encoding: 'utf8',
    })
    expect(inspect.status).toBe(0)
    expect(inspect.stderr).not.toMatch(/Audio:|DEMO private metadata/)
    expect((await send('GET', sellerVideo, otherSeller.headers)).statusCode).toBe(404)
    expect((await send('GET', sellerVideo)).statusCode).toBe(401)
    const submitted = await result(transition(withVideo, 'submit'))
    expect((await send('GET', expertVideo, expert.headers)).statusCode).toBe(404)
    const assigned = await result(claim(submitted))
    expect((await send('GET', expertVideo, otherExpert.headers)).statusCode).toBe(404)
    const reviewMedia = await send('GET', expertVideo, { ...expert.headers, range: 'bytes=0-1' })
    expect(reviewMedia.statusCode).toBe(206)
    expect(reviewMedia.headers['content-type']).toBe('video/mp4')
    expect((await send('GET', privatePublicUrl)).statusCode).toBe(404)
    expect((await decision(assigned, { publicVideoId: videoId })).statusCode).toBe(400)
    expect((await decision(assigned, { reviewedVideo: true, publicVideoId: randomUUID() })).statusCode).toBe(400)
    const approved = await result(decision(assigned, { reviewedVideo: true, publicVideoId: videoId }))
    expect(approved.decision?.method).toBe('photo_video')
    expect((await send('GET', publicPath(draft.id))).statusCode).toBe(404)
    const published = await result(transition(approved, 'publish'))
    const listing = listingDetailSchema.parse((await send('GET', publicPath(draft.id))).json())
    expect(listing.history[0].method).toBe('photo_video')
    const playable = listing.history[0].materials.find(({ mimeType }) => mimeType === 'video/mp4')!
    expect(playable.url).not.toBe(privatePublicUrl)
    const publicVideo = await send('GET', playable.url, { range: 'bytes=0-15' })
    expect(publicVideo.statusCode).toBe(206)
    expect(publicVideo.rawPayload.toString('ascii', 4, 8)).toBe('ftyp')
    expect((await send('GET', privatePublicUrl)).statusCode).toBe(404)
    const revision = await result(transition(published, 'revise'))
    expect(revision.video?.id).toBe(videoId)
    const revisedSubmission = await result(transition(revision, 'submit'))
    const revisedAssignment = await result(claim(revisedSubmission))
    const privateApproval = await result(decision(revisedAssignment, { reviewedVideo: true }))
    expect(privateApproval.decision?.method).toBe('photo_video')
    expect((await send('GET', playable.url)).statusCode).toBe(200)
    const republished = await result(transition(privateApproval, 'publish'))
    const revisedListing = listingDetailSchema.parse((await send('GET', publicPath(draft.id))).json())
    expect(revisedListing.history[0].materials.map(({ mimeType }) => mimeType)).toEqual(['image/jpeg'])
    expect((await send('GET', playable.url)).statusCode).toBe(404)
    const nextDraft = await result(transition(republished, 'revise'))
    const removed = await result(send('DELETE', sellerVideo, seller.headers, { version: nextDraft.version }))
    expect(removed.video).toBeNull()
    expect((await send('GET', expertVideo, expert.headers)).statusCode).toBe(200)
    await result(transition(removed, 'withdraw'))
    expect((await send('GET', publicPath(draft.id))).statusCode).toBe(404)
  })

  test('isolates seller drafts and protects mutations with roles and CSRF', async () => {
    const id = randomUUID()
    expect((await send('GET', '/api/applications')).statusCode).toBe(401)
    expect((await send('GET', '/api/applications', buyer.headers)).statusCode).toBe(403)
    expect((await send('GET', '/api/reviews', otherSeller.headers)).statusCode).toBe(403)
    expect((await send('POST', '/api/applications', expert.headers, { id })).statusCode).toBe(403)
    expect((await send('POST', '/api/applications', { ...seller.headers, origin: 'https://elsewhere.test' }, { id })).statusCode).toBe(403)
    expect((await send('POST', '/api/applications', { cookie: seller.headers.cookie, origin }, { id })).statusCode).toBe(403)

    const draft = await createDraft(id)
    expect(draft).toMatchObject({ id, status: 'draft', revisionNumber: 1, photos: [], publishedRevisionNumber: null })
    expect(await createDraft(id)).toEqual(draft)
    const ownList = applicationsSchema.parse((await send('GET', '/api/applications', seller.headers)).json())
    expect(ownList.items).toContainEqual(expect.objectContaining({ id, status: 'draft' }))
    expect(applicationsSchema.parse((await send('GET', '/api/applications', otherSeller.headers)).json()).items).toEqual([])
    expect((await send('GET', sellerPath(id), otherSeller.headers)).statusCode).toBe(404)
    expect((await send('PUT', sellerPath(id), otherSeller.headers, { version: draft.version, fields })).statusCode).toBe(404)
    expect((await send('POST', sellerPath(id) + '/submit', otherSeller.headers, { version: draft.version })).statusCode).toBe(404)
    expect((await send('POST', '/api/applications', otherSeller.headers, { id })).statusCode).toBe(404)
    expect((await send('GET', publicPath(id))).statusCode).toBe(404)
    expect((await result(send('GET', sellerPath(id), seller.headers))).version).toBe(draft.version)
  })

  test('requires the current seller or expert role for protected application reads', async () => {
    const assigned = await result(claim(await submittedDraft()))
    const assetId = assigned.photos[0].id
    const applications = applicationsStore(database.db, allowlist, ffmpeg)
    const cases = [{
      userId: seller.id, role: 'seller', reads: [
        () => applications.sellerProfile(seller.id),
        () => applications.sellerList(seller.id),
        () => applications.sellerDetail(assigned.id, seller.id),
        () => applications.sellerMedia(assigned.id, assetId, seller.id, 'photo'),
      ],
    }, {
      userId: expert.id, role: 'expert', reads: [
        () => applications.expertList(expert.id),
        () => applications.expertDetail(assigned.revisionId, expert.id),
        () => applications.expertMedia(assigned.revisionId, assetId, expert.id, 'photo'),
      ],
    }] as const

    for (const { userId, role, reads } of cases) {
      await Promise.all(reads.map((read) => expect(read()).resolves.toBeDefined()))
      await database.db.delete(schema.userRoles).where(and(eq(schema.userRoles.userId, userId), eq(schema.userRoles.role, role)))
      await Promise.all(reads.map((read) => expect(read()).rejects.toMatchObject({ status: 403, code: 'forbidden' })))
      await database.db.insert(schema.userRoles).values({ userId, role })
      await Promise.all(reads.map((read) => expect(read()).resolves.toBeDefined()))
    }
  })

  test('duplicates seller data into a fresh draft and archives a sold listing atomically', async () => {
    const source = await submittedDraft()
    const path = sellerPath(source.id)
    const id = randomUUID()
    expect((await send('POST', path + '/duplicate', otherSeller.headers, { id })).statusCode).toBe(404)
    const copy = await result(send('POST', path + '/duplicate', seller.headers, { id }), 201)
    expect(copy).toMatchObject({
      id, status: 'draft', revisionNumber: 1, archived: false, photos: [], decision: null,
      fields: { ...fields, sellerUrl: null },
    })
    expect(await result(send('POST', path + '/duplicate', seller.headers, { id }), 201)).toEqual(copy)
    expect((await send('GET', publicPath(id))).statusCode).toBe(404)

    const approved = await result(decision(await result(claim(source)), {}))
    const published = await result(transition(approved, 'publish'))
    expect(published.priceHistory).toMatchObject([{ priceKopecks: fields.priceKopecks, currency: 'RUB' }])
    const setAvailability = (application: Application, availability: 'reserved' | 'sold') =>
      send('POST', path + '/availability', seller.headers, { version: application.version, availability })
    const reserved = await result(setAvailability(published, 'reserved'))
    expect((await send('GET', publicPath(source.id))).json().availability).toBe('reserved')
    expect((await setAvailability(published, 'sold')).statusCode).toBe(409)
    const sold = await result(setAvailability(reserved, 'sold'))
    expect(sold).toMatchObject({ archived: true, availability: 'sold', publishedRevisionNumber: null })
    expect((await send('GET', publicPath(source.id))).statusCode).toBe(404)
    expect(await result(transition(sold, 'publish'))).toMatchObject({ archived: false, availability: 'available' })
  })

  test('requests additions, then publishes only a separately approved revision and its selected derivative', async () => {
    const submitted = await submittedDraft()
    const path = sellerPath(submitted.id)
    const firstReview = reviewPath(submitted.revisionId)
    const originalId = submitted.photos[0].id
    const materialPath = publicPath(submitted.id) + '/materials/'
    const publicListing = () => send('GET', publicPath(submitted.id))

    expect(submitted).toMatchObject({ status: 'submitted', revisionNumber: 1, publishedRevisionNumber: null })
    const prematurePublication = await transition(submitted, 'publish')
    expect(prematurePublication.statusCode).toBe(409)
    expect(prematurePublication.json()).toEqual({ code: 'invalid_transition' })
    expect((await publicListing()).statusCode).toBe(404)
    const queue = applicationsSchema.parse((await send('GET', '/api/reviews', expert.headers)).json())
    expect(queue.items).toContainEqual(expect.objectContaining({ revisionId: submitted.revisionId, status: 'submitted' }))
    expect(applicationsSchema.parse((await send('GET', '/api/reviews', seller.headers)).json()).items)
      .not.toContainEqual(expect.objectContaining({ revisionId: submitted.revisionId }))
    expect((await send('GET', firstReview, expert.headers)).statusCode).toBe(404)
    expect((await send('GET', photoPath(firstReview, originalId), expert.headers)).statusCode).toBe(404)
    expect((await claim(submitted, seller.headers)).statusCode).toBe(404)
    expect((await send('GET', photoPath(path, originalId), otherSeller.headers)).statusCode).toBe(404)
    expect((await send('GET', photoPath(path, originalId))).statusCode).toBe(401)

    const assigned = await result(claim(submitted))
    expect(assigned.status).toBe('in_review')
    expect((await send('GET', firstReview, otherExpert.headers)).statusCode).toBe(404)
    expect((await send('GET', photoPath(firstReview, originalId), otherExpert.headers)).statusCode).toBe(404)
    expect((await decision(assigned, {}, otherExpert.headers)).statusCode).toBe(404)
    const sellerPhoto = await send('GET', photoPath(path, originalId), seller.headers)
    const expertPhoto = await send('GET', photoPath(firstReview, originalId), expert.headers)
    for (const response of [sellerPhoto, expertPhoto]) {
      expect(response.statusCode).toBe(200)
      expect(response.headers).toMatchObject({ 'content-type': 'image/jpeg', 'cache-control': 'no-store' })
    }
    expect(expertPhoto.rawPayload).toEqual(sellerPhoto.rawPayload)
    expect((await sharp(original).metadata()).exif).toBeDefined()
    const privatePhotoMetadata = await sharp(sellerPhoto.rawPayload).metadata()
    expect(privatePhotoMetadata).toMatchObject({ width: 1800, height: 900 })
    expect(privatePhotoMetadata.exif).toBeUndefined()
    const changes = await result(decision(assigned, {
      result: 'changes_requested', note: 'DEMO Добавьте фото маркировки', publicPhotoIds: [],
    }))
    expect(changes).toMatchObject({ status: 'changes_requested', revisionNumber: 1 })
    expect((await result(send('GET', path, seller.headers))).decision).toMatchObject({
      result: 'changes_requested', note: 'DEMO Добавьте фото маркировки', method: 'photo',
    })
    expect((await transition(changes, 'publish')).statusCode).toBe(409)

    const revised = await result(transition(changes, 'revise'))
    expect(revised).toMatchObject({
      status: 'draft', revisionNumber: 2, photos: [{ id: originalId }], decision: null,
      fields: { description: fields.description, shipsOutsideAvito: true },
      previousDecision: { revisionNumber: 1, decision: { result: 'changes_requested', note: 'DEMO Добавьте фото маркировки' } },
    })
    expect(revised.revisionId).not.toBe(submitted.revisionId)
    expect((await result(send('GET', firstReview, expert.headers))).decision?.result).toBe('changes_requested')
    const withAddition = await result(upload(revised, additional))
    expect(withAddition.photos).toHaveLength(2)
    const additionalId = withAddition.photos[1].id
    const resubmitted = await result(transition(withAddition, 'submit'))
    const nextAssignment = await result(claim(resubmitted, otherExpert.headers))
    expect((await decision(nextAssignment, { publicPhotoIds: [randomUUID()] }, otherExpert.headers)).statusCode).toBe(400)
    const approved = await result(decision(nextAssignment, {}, otherExpert.headers))
    expect(approved).toMatchObject({ status: 'approved', revisionNumber: 2, publishedRevisionNumber: null })
    expect((await publicListing()).statusCode).toBe(404)
    expect((await send('GET', materialPath + originalId)).statusCode).toBe(404)

    const publishAttempts = await Promise.all([transition(approved, 'publish'), transition(approved, 'publish')])
    expect(publishAttempts.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409])
    const published = applicationSchema.parse(publishAttempts.find(({ statusCode }) => statusCode === 200)!.json())
    expect(published.publishedRevisionNumber).toBe(2)
    const publicResponse = await publicListing()
    expect(publicResponse.statusCode).toBe(200)
    const listing = listingDetailSchema.parse(publicResponse.json())
    expect(listing).toMatchObject({ model: fields.model, priceKopecks: fields.priceKopecks, sellerUrl: fields.sellerUrl,
      description: fields.description, shipsOutsideAvito: true,
      history: [{ date: approved.decision?.date, method: 'photo', result: 'approved',
        features: ['Общий вид и пропорции', 'Маркировка и ярлыки'],
        summary: 'DEMO Результат оценки синтетического фото', limitations: expect.stringContaining('DEMO Только снимки'),
      }],
    })
    expect(listing.history[0].materials).toHaveLength(1)
    const publicPhoto = listing.history[0].materials[0].url
    expect(listing.image).toBe(publicPhoto)
    expect(publicPhoto).not.toBe(materialPath + originalId)
    expect(publicResponse.body).not.toContain(additionalId)
    expect(publicResponse.body).not.toMatch(/storageKey|expertId|sourceAssetId|revisionId|Добавьте фото/)
    const derivative = await send('GET', publicPhoto)
    expect(derivative.statusCode).toBe(200)
    expect(derivative.headers['cache-control']).toBe('no-store')
    expect(derivative.rawPayload).not.toEqual(sellerPhoto.rawPayload)
    const derivativeMetadata = await sharp(derivative.rawPayload).metadata()
    expect(derivativeMetadata).toMatchObject({ width: 1600, height: 800 })
    expect(derivativeMetadata.exif).toBeUndefined()
    expect((await send('GET', materialPath + originalId)).statusCode).toBe(404)
    expect((await send('GET', materialPath + additionalId)).statusCode).toBe(404)

    const events = await database.db.select().from(schema.listingStatusEvents)
      .where(inArray(schema.listingStatusEvents.revisionId, [submitted.revisionId, resubmitted.revisionId]))
    for (const [revision, assignedExpert, closingStatus] of [
      [submitted, expert, 'changes_requested'], [resubmitted, otherExpert, 'approved'],
    ] as const) {
      expect(events.filter(({ revisionId }) => revisionId === revision.revisionId)).toEqual(expect.arrayContaining([
        expect.objectContaining({ fromStatus: null, toStatus: 'draft', actorId: seller.id }),
        expect.objectContaining({ fromStatus: 'draft', toStatus: 'submitted', actorId: seller.id }),
        expect.objectContaining({ fromStatus: 'submitted', toStatus: 'in_review', actorId: assignedExpert.id }),
        expect.objectContaining({ fromStatus: 'in_review', toStatus: closingStatus, actorId: assignedExpert.id, checkId: expect.any(String) }),
      ]))
    }

    const newDraft = await result(transition(published, 'revise'))
    const newFields = { ...fields, model: 'DEMO Куртка обновлённая', priceKopecks: 89500,
      description: 'DEMO Новое описание.', shipsOutsideAvito: false }
    const updatedDraft = await setFields(newDraft, newFields)
    expect(updatedDraft).toMatchObject({ revisionNumber: 3, status: 'draft', publishedRevisionNumber: 2 })
    expect((await transition(updatedDraft, 'publish')).statusCode).toBe(409)
    expect((await publicListing()).json()).toMatchObject({ model: fields.model, image: publicPhoto,
      description: fields.description, shipsOutsideAvito: true })
    expect((await send('GET', publicPhoto)).statusCode).toBe(200)
    const updatedSubmission = await result(transition(updatedDraft, 'submit'))
    const updatedAssignment = await result(claim(updatedSubmission))
    const updatedApproval = await result(decision(updatedAssignment, { publicPhotoIds: [additionalId] }))
    expect((await publicListing()).json()).toMatchObject({ model: fields.model, image: publicPhoto })

    const republished = await result(transition(updatedApproval, 'publish'))
    expect(republished.publishedRevisionNumber).toBe(3)
    expect((await send('GET', publicPhoto)).statusCode).toBe(404)
    const newPublicResponse = await publicListing()
    expect(newPublicResponse.statusCode).toBe(200)
    const updatedListing = listingDetailSchema.parse(newPublicResponse.json())
    expect(updatedListing).toMatchObject({ model: newFields.model, priceKopecks: newFields.priceKopecks,
      description: newFields.description, shipsOutsideAvito: false })
    const newPublicPhoto = updatedListing.history[0].materials[0].url
    expect(newPublicPhoto).not.toBe(publicPhoto)
    expect((await send('GET', newPublicPhoto)).statusCode).toBe(200)

    const withdrawn = await result(transition(republished, 'withdraw'))
    expect(withdrawn.publishedRevisionNumber).toBeNull()
    expect((await publicListing()).statusCode).toBe(404)
    expect((await send('GET', newPublicPhoto)).statusCode).toBe(404)
    const publications = await database.db.select().from(schema.publications).where(eq(schema.publications.listingId, submitted.id))
    expect(publications.map(({ revisionId }) => revisionId).sort()).toEqual([resubmitted.revisionId, updatedSubmission.revisionId].sort())
    expect(publications.every(({ withdrawnAt }) => withdrawnAt instanceof Date)).toBe(true)
    const publicationEvents = await database.db.select().from(schema.listingStatusEvents)
      .where(inArray(schema.listingStatusEvents.revisionId, [resubmitted.revisionId, updatedSubmission.revisionId]))
    expect(publicationEvents.filter(({ publicationAction }) => publicationAction !== null)).toEqual(expect.arrayContaining([
      expect.objectContaining({ revisionId: resubmitted.revisionId, publicationAction: 'published', actorId: seller.id }),
      expect.objectContaining({ revisionId: resubmitted.revisionId, publicationAction: 'withdrawn', actorId: seller.id }),
      expect.objectContaining({ revisionId: updatedSubmission.revisionId, publicationAction: 'published', actorId: seller.id }),
      expect.objectContaining({ revisionId: updatedSubmission.revisionId, publicationAction: 'withdrawn', actorId: seller.id }),
    ]))
    const publicationAudit = await database.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.objectId, submitted.id))
    expect(publicationAudit).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'publish', objectType: 'listing', actorId: seller.id, requestId: expect.any(String) }),
      expect.objectContaining({ action: 'withdraw', objectType: 'listing', actorId: seller.id, requestId: expect.any(String) }),
    ]))
  })

  test('blocks stale writes and grants an expert claim to a single concurrent caller', async () => {
    const draft = await createDraft()
    const firstEdit = await setFields(draft)
    const staleEdit = await send('PUT', sellerPath(draft.id), seller.headers, {
      version: draft.version, fields: { ...fields, model: 'DEMO Устаревшее изменение' },
    })
    expect(staleEdit.statusCode).toBe(409)
    expect(staleEdit.json()).toEqual({ code: 'version_conflict' })
    expect((await result(send('GET', sellerPath(draft.id), seller.headers))).fields.model).toBe(firstEdit.fields.model)

    const submitted = await submittedDraft()
    const competingExperts = [expert, otherExpert]
    const claims = await Promise.all(competingExperts.map(({ headers }) => claim(submitted, headers)))
    expect(claims.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409])
    const winner = claims.findIndex(({ statusCode }) => statusCode === 200)
    const assigned = applicationSchema.parse(claims[winner].json())
    expect(assigned.status).toBe('in_review')
    const assignedExpert = competingExperts[winner]
    const blockedExpert = competingExperts[1 - winner]
    const path = reviewPath(submitted.revisionId)
    expect((await send('GET', path, blockedExpert.headers)).statusCode).toBe(404)
    expect((await decision(assigned, { features: [] }, assignedExpert.headers)).statusCode).toBe(400)
    const rejected = await result(decision(assigned, { result: 'rejected', publicPhotoIds: [] }, assignedExpert.headers))
    expect(rejected.status).toBe('rejected')
    expect((await transition(rejected, 'publish')).statusCode).toBe(409)
    expect((await send('GET', publicPath(submitted.id))).statusCode).toBe(404)

    const checks = await database.db.select().from(schema.checks).where(eq(schema.checks.revisionId, submitted.revisionId))
    expect(checks).toMatchObject([{ expertId: assignedExpert.id, result: 'rejected', method: 'photo' }])
    const audit = await database.db.select().from(schema.auditEvents)
      .where(inArray(schema.auditEvents.objectId, [submitted.revisionId, checks[0].id, submitted.id]))
    const expertAudit = audit.filter(({ actorId }) => actorId === assignedExpert.id)
    expect(expertAudit).toHaveLength(2)
    expect(expertAudit).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'claim', objectType: 'listing_revision', requestId: expect.any(String), occurredAt: expect.any(Date) }),
      expect.objectContaining({ action: 'rejected', objectType: 'listing_revision', requestId: expect.any(String), occurredAt: expect.any(Date) }),
    ]))
    expect(new Set(expertAudit.map(({ requestId }) => requestId)).size).toBe(2)
    expect(audit.some(({ actorId }) => actorId === blockedExpert.id)).toBe(false)
  })

  test('closes a review once when an expert repeats an approval with public evidence', async () => {
    const submitted = await submittedDraft()
    const assigned = await result(claim(submitted))
    const foreignApplication = await submittedDraft()
    const sourceAssetId = assigned.photos[0].id
    const foreignPhotoId = foreignApplication.photos[0].id
    const invalidSelection = await decision(assigned, { publicPhotoIds: [sourceAssetId, foreignPhotoId] })
    expect(invalidSelection.statusCode).toBe(400)
    expect(invalidSelection.json()).toEqual({ code: 'bad_request' })
    expect(await result(send('GET', reviewPath(assigned.revisionId), expert.headers))).toEqual(assigned)

    const attempts = await Promise.all([decision(assigned), decision(assigned)])
    const accepted = attempts.find(({ statusCode }) => statusCode === 200)
    const conflict = attempts.find(({ statusCode }) => statusCode === 409)
    expect(attempts.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409])
    expect(conflict?.json()).toEqual({ code: 'version_conflict' })
    const approved = applicationSchema.parse(accepted?.json())
    expect(approved).toMatchObject({ status: 'approved', version: assigned.version + 1 })

    const replay = await decision(assigned)
    expect(replay.statusCode).toBe(409)
    expect(replay.json()).toEqual({ code: 'version_conflict' })
    const amended = await decision(approved, { result: 'rejected', publicPhotoIds: [] })
    expect(amended.statusCode).toBe(409)
    expect(amended.json()).toEqual({ code: 'invalid_transition' })
    expect(await result(send('GET', reviewPath(assigned.revisionId), expert.headers))).toEqual(approved)

    const checks = await database.db.select().from(schema.checks).where(eq(schema.checks.revisionId, assigned.revisionId))
    expect(checks).toHaveLength(1)
    expect(checks[0]).toMatchObject({ expertId: expert.id, result: 'approved' })
    const materials = await database.db.select().from(schema.checkMedia).where(eq(schema.checkMedia.checkId, checks[0].id))
    expect(materials).toEqual([expect.objectContaining({ sourceAssetId, publicAssetId: expect.any(String) })])
    const assets = await database.db.select({ id: schema.applicationMedia.assetId }).from(schema.applicationMedia)
      .innerJoin(schema.mediaAssets, eq(schema.mediaAssets.id, schema.applicationMedia.assetId))
      .where(eq(schema.mediaAssets.ownerId, seller.id))
    expect(assets.map(({ id }) => id).sort()).toEqual([sourceAssetId, foreignPhotoId, materials[0].publicAssetId].sort())
    const events = await database.db.select().from(schema.listingStatusEvents).where(eq(schema.listingStatusEvents.revisionId, assigned.revisionId))
    expect(events.filter(({ fromStatus }) => fromStatus === 'in_review')).toEqual([
      expect.objectContaining({ toStatus: 'approved', checkId: checks[0].id, actorId: expert.id }),
    ])
    const audit = await database.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.objectId, assigned.revisionId))
    expect(audit.map(({ action }) => action).sort()).toEqual(['approved', 'claim'])
  })

  test('serializes replacement publication and withdrawal using the same listing version', async () => {
    const firstApproval = await approval(await submittedDraft())
    const firstPublication = await result(transition(firstApproval, 'publish'))
    const path = publicPath(firstPublication.id)
    const firstListing = listingDetailSchema.parse((await send('GET', path)).json())
    const oldPhoto = firstListing.history[0].materials[0].url
    expect((await send('GET', oldPhoto)).statusCode).toBe(200)

    const revision = await result(transition(firstPublication, 'revise'))
    const nextFields = { ...fields, model: 'DEMO Куртка для переиздания' }
    const updated = await setFields(revision, nextFields)
    const nextApproval = await approval(await result(transition(updated, 'submit')))
    const [nextMaterial] = await database.db.select({ id: schema.checkMedia.publicAssetId }).from(schema.checkMedia)
      .innerJoin(schema.checks, eq(schema.checks.id, schema.checkMedia.checkId))
      .where(eq(schema.checks.revisionId, nextApproval.revisionId))
    const nextPhoto = path + '/materials/' + nextMaterial.id
    expect(nextPhoto).not.toBe(oldPhoto)
    expect((await send('GET', nextPhoto)).statusCode).toBe(404)
    expect((await send('GET', path)).json()).toMatchObject({ model: fields.model, image: oldPhoto })

    const [publish, withdraw] = await Promise.all([transition(nextApproval, 'publish'), transition(nextApproval, 'withdraw')])
    expect([publish.statusCode, withdraw.statusCode].sort()).toEqual([200, 409])
    const published = publish.statusCode === 200
    expect((published ? withdraw : publish).json()).toEqual({ code: 'version_conflict' })
    const current = await result(send('GET', sellerPath(firstPublication.id), seller.headers))
    expect(current).toMatchObject({
      version: nextApproval.version + 1,
      publishedRevisionNumber: published ? nextApproval.revisionNumber : null,
    })

    expect((await send('GET', oldPhoto)).statusCode).toBe(404)
    expect((await send('GET', nextPhoto)).statusCode).toBe(published ? 200 : 404)
    const listing = await send('GET', path)
    if (published) {
      expect(listing.statusCode).toBe(200)
      const detail = listingDetailSchema.parse(listing.json())
      expect(detail.model).toBe(nextFields.model)
      expect(detail.history[0].materials[0].url).toBe(nextPhoto)
    } else {
      expect(listing.statusCode).toBe(404)
    }

    const publications = await database.db.select().from(schema.publications)
      .where(eq(schema.publications.listingId, firstPublication.id))
    expect(publications).toHaveLength(published ? 2 : 1)
    expect(publications.filter(({ withdrawnAt }) => withdrawnAt === null).map(({ revisionId }) => revisionId))
      .toEqual(published ? [nextApproval.revisionId] : [])
    expect(publications.find(({ revisionId }) => revisionId === firstApproval.revisionId)?.withdrawnAt).toBeInstanceOf(Date)
    const audit = await database.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.objectId, firstPublication.id))
    expect(audit.map(({ action }) => action).sort()).toEqual(published ? ['publish', 'publish', 'withdraw'] : ['publish', 'withdraw'])
  })

  test('authorizes photo uploads before body parsing', async () => {
    const draft = await createDraft()
    expect((await upload(draft, additional, { origin })).statusCode).toBe(401)
    expect((await upload(draft, additional, buyer.headers)).statusCode).toBe(403)
    expect((await upload(draft, additional, { origin, cookie: seller.headers.cookie })).statusCode).toBe(403)
    expect(photoParsingCalls).toBe(0)

    expect((await result(upload(draft, additional))).photos).toHaveLength(1)
    expect(photoParsingCalls).toBe(1)
  })

  test('validates uploaded photos and does not change the draft after rejected uploads', async () => {
    const draft = await setFields(await createDraft())
    const path = sellerPath(draft.id)
    expect((await send('POST', path + '/photos?version=' + draft.version,
      { ...seller.headers, 'content-type': 'image/jpeg' }, original)).statusCode).toBe(415)
    expect((await upload(draft, Buffer.alloc(photoLimits.bytes + 1))).statusCode).toBe(413)
    expect((await upload(draft, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).statusCode).toBe(415)
    const invalidPhoto = await upload(draft, original.subarray(0, 16))
    expect(invalidPhoto.statusCode).toBe(400)
    expect(invalidPhoto.json()).toEqual({ code: 'invalid_photo' })
    const oversizedEdge = await sharp({
      create: { width: photoLimits.edge + 1, height: 4, channels: 3, background: '#fff' },
    }).png().toBuffer()
    expect((await upload(draft, oversizedEdge)).statusCode).toBe(400)
    const oversizedArea = await sharp({
      create: { width: 5000, height: 5000, channels: 3, background: '#fff' },
    }).png().toBuffer()
    const oversizedPhoto = await upload(draft, oversizedArea)
    expect(oversizedPhoto.statusCode).toBe(400)
    expect(oversizedPhoto.json()).toEqual({ code: 'invalid_photo' })
    const counterfeitPhoto = await upload(draft, Buffer.concat([additional.subarray(0, 8), Buffer.from('DEMO')]))
    expect(counterfeitPhoto.statusCode).toBe(400)
    expect(counterfeitPhoto.json()).toEqual({ code: 'invalid_photo' })
    const foreignCsrf = { ...seller.headers, 'x-csrf-token': otherSeller.headers['x-csrf-token'] }
    expect((await upload(draft, original, foreignCsrf)).statusCode).toBe(403)
    expect((await upload(draft, original, otherSeller.headers)).statusCode).toBe(404)
    const reloaded = await result(send('GET', path, seller.headers))
    expect(reloaded).toMatchObject({ version: draft.version, photos: [] })

    const withPhoto = await result(upload(draft))
    const attachmentPath = photoPath(path, withPhoto.photos[0].id)
    const foreignDraft = await result(send('POST', '/api/applications', otherSeller.headers, { id: randomUUID() }), 201)
    const foreignAttachmentPath = photoPath(sellerPath(foreignDraft.id), withPhoto.photos[0].id)
    expect((await send('GET', foreignAttachmentPath, otherSeller.headers)).statusCode).toBe(404)
    expect((await send('DELETE', attachmentPath, otherSeller.headers, { version: withPhoto.version })).statusCode).toBe(404)
    const removed = await result(send('DELETE', attachmentPath, seller.headers, { version: withPhoto.version }))
    expect(removed.photos).toEqual([])
    expect((await send('GET', attachmentPath, seller.headers)).statusCode).toBe(404)

    let fullDraft = removed
    for (let photo = 0; photo < photoLimits.count - 1; photo++) {
      fullDraft = await result(upload(fullDraft, additional))
    }
    const finalUploads = await Promise.all([upload(fullDraft, additional), upload(fullDraft, additional)])
    expect(finalUploads.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409])
    expect(finalUploads.find(({ statusCode }) => statusCode === 409)?.json()).toEqual({ code: 'version_conflict' })
    fullDraft = applicationSchema.parse(finalUploads.find(({ statusCode }) => statusCode === 200)?.json())
    expect(fullDraft.photos).toHaveLength(photoLimits.count)
    const tooMany = await upload(fullDraft, additional)
    expect(tooMany.statusCode).toBe(400)
    expect(tooMany.json()).toEqual({ code: 'photo_limit' })
    expect(await result(send('GET', path, seller.headers))).toMatchObject({
      version: fullDraft.version, photos: fullDraft.photos,
    })
  })

  test('requires a complete draft and a seller URL from the configured allowlist', async () => {
    const draft = await createDraft()
    const disallowedHost = await send('PUT', sellerPath(draft.id), seller.headers, {
      version: draft.version, fields: { ...fields, sellerUrl: 'https://seller.test.other.test/jacket' },
    })
    expect(disallowedHost.statusCode).toBe(400)
    expect(disallowedHost.json()).toEqual({ code: 'seller_url_not_allowed' })
    const overlongUrl = await send('PUT', sellerPath(draft.id), seller.headers, {
      version: draft.version, fields: { ...fields, sellerUrl: 'https://seller.test/' + 'я'.repeat(400) },
    })
    expect(overlongUrl.statusCode).toBe(400)
    expect(overlongUrl.json()).toEqual({ code: 'bad_request' })
    const nullCharacter = await send('PUT', sellerPath(draft.id), seller.headers, {
      version: draft.version, fields: { ...fields, model: 'DEMO\0 Куртка' },
    })
    expect(nullCharacter.statusCode).toBe(400)
    expect(nullCharacter.json()).toEqual({ code: 'bad_request' })
    const emptySubmission = await transition(draft, 'submit')
    expect(emptySubmission.statusCode).toBe(400)
    expect(emptySubmission.json()).toEqual({ code: 'incomplete_draft' })
    const draftWithoutPhotos = await setFields(draft)
    const submissionWithoutPhotos = await transition(draftWithoutPhotos, 'submit')
    expect(submissionWithoutPhotos.statusCode).toBe(400)
    expect(submissionWithoutPhotos.json()).toEqual({ code: 'incomplete_draft' })
  })
})

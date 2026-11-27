import { createHash } from 'node:crypto'
import { afterEach, expect, test } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { createApp } from '../src/app.js'
import type { SessionStore, StartSession } from '../src/auth/store.js'
import { botToken, initialTime, signedData, telegramId } from './telegram-data.js'

const origin = 'https://rayl.test'
const apps: FastifyInstance[] = []

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
})

function setup() {
  const used = new Set<string>()
  const sessions = new Map<string, StartSession>()
  const user = { id: '9c844a92-2c74-47d0-a72a-53548e63d8d5', telegramId: String(telegramId), displayName: 'Test + & User' }
  let roles: ('buyer' | 'admin')[] = ['buyer']
  let time = initialTime
  const store: SessionStore = {
    async start(data) {
      if (used.has(data.telegramHash)) return null
      used.add(data.telegramHash)
      sessions.set(data.tokenHash, data)
      return { user: { ...user, telegramId: String(data.telegramId), displayName: data.displayName }, roles }
    },
    async find(tokenHash, now) {
      const entry = sessions.get(tokenHash)
      return entry && entry.expiresAt > now ? { user, roles } : null
    },
    async revoke(tokenHash) {
      sessions.delete(tokenHash)
    },
  }
  const app = createApp({ store, botToken, origin, now: () => new Date(time) })
  apps.push(app)
  return {
    app,
    setAdmin: () => { roles = ['buyer', 'admin'] },
    advance: (seconds: number) => { time += seconds * 1000 },
    storedHashes: () => [...sessions.keys()],
  }
}

function exchange(app: FastifyInstance, initData = signedData(), requestOrigin = origin) {
  return app.inject({
    method: 'POST', url: '/api/auth/telegram', headers: { origin: requestOrigin }, payload: { initData },
  })
}

async function login(app: FastifyInstance) {
  const response = await exchange(app)
  expect(response.statusCode).toBe(201)
  const cookie = response.headers['set-cookie']
  if (typeof cookie !== 'string') throw new Error('Session cookie missing')
  return { response, cookie: cookie.split(';', 1)[0], csrf: response.json<{ csrfToken: string }>().csrfToken }
}

test('exchanges valid initData for an opaque cookie and stores its hash', async () => {
  const { app, storedHashes } = setup()
  const { response, cookie, csrf } = await login(app)
  const attributes = String(response.headers['set-cookie']).split('; ')
  expect(attributes[0]).toMatch(/^__Host-rayl_session=[\w-]{43}$/)
  expect(attributes).toEqual(expect.arrayContaining(['Max-Age=1800', 'Path=/', 'HttpOnly', 'Secure', 'Partitioned', 'SameSite=None']))
  expect(attributes.some((value) => value.startsWith('Domain='))).toBe(false)
  expect(response.headers['cache-control']).toBe('no-store')
  const rawToken = cookie.slice(cookie.indexOf('=') + 1)
  expect(storedHashes()).toEqual([createHash('sha256').update(rawToken).digest('hex')])
  expect(response.body).not.toContain(rawToken)
  const current = await app.inject({ url: '/api/auth/session', headers: { cookie } })
  expect(current.statusCode).toBe(200)
  expect(current.json()).toEqual({
    user: { id: expect.any(String), telegramId: String(telegramId), displayName: 'Test + & User' },
    roles: ['buyer'],
    csrfToken: csrf,
  })
})

test('rejects a changed MAC', async () => {
  const { app, storedHashes } = setup()
  const initData = signedData().replace(/hash=./, (value) => value === 'hash=0' ? 'hash=1' : 'hash=0')
  expect((await exchange(app, initData)).statusCode).toBe(401)
  expect(storedHashes()).toEqual([])
})

test.each([-301, 31])('rejects valid data with auth_date offset %is', async (offset) => {
  const { app } = setup()
  expect((await exchange(app, signedData(initialTime / 1000 + offset))).statusCode).toBe(401)
})

test('consumes each signed launch once, including concurrent and reordered requests', async () => {
  const { app } = setup()
  const initData = signedData()
  const reordered = new URLSearchParams([...new URLSearchParams(initData)].reverse()).toString()
  const responses = await Promise.all([exchange(app, initData), exchange(app, reordered)])
  expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409])
})

test('rejects ambiguous signed fields and malformed input', async () => {
  const { app } = setup()
  expect((await exchange(app, signedData() + '&auth_date=' + initialTime / 1000)).statusCode).toBe(401)
  expect((await exchange(app, signedData() + '&extra=%GG')).statusCode).toBe(401)
  const response = await app.inject({
    method: 'POST', url: '/api/auth/telegram', headers: { origin }, payload: { initData: '' },
  })
  expect(response.statusCode).toBe(400)
})

test('requires a same-origin login', async () => {
  const { app } = setup()
  const initData = signedData()
  expect((await exchange(app, initData, 'https://other.test')).statusCode).toBe(403)
  const noOrigin = await app.inject({ method: 'POST', url: '/api/auth/telegram', payload: { initData } })
  expect(noOrigin.statusCode).toBe(403)
  expect((await exchange(app, initData)).statusCode).toBe(201)
})

test('rate-limits Telegram exchanges per peer', async () => {
  const { app } = setup()
  for (let count = 0; count < 10; count++) {
    expect((await exchange(app, 'invalid')).statusCode).toBe(401)
  }
  const limited = await app.inject({
    method: 'POST',
    url: '/api/auth/telegram',
    headers: { origin, 'x-forwarded-for': '203.0.113.7' },
    payload: { initData: signedData() },
  })
  expect(limited.statusCode).toBe(429)
})

test('requires Origin and session-bound CSRF to revoke a session', async () => {
  const { app } = setup()
  const { cookie, csrf } = await login(app)
  const otherSession = await login(app)
  const logout = (headers: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie, ...headers } })

  expect((await logout({ origin })).statusCode).toBe(403)
  expect((await logout({ origin, 'x-csrf-token': otherSession.csrf })).statusCode).toBe(403)
  expect((await logout({ origin: 'https://other.test', 'x-csrf-token': csrf })).statusCode).toBe(403)
  const response = await logout({ origin, 'x-csrf-token': csrf })
  expect(response.statusCode).toBe(204)
  expect(response.headers['set-cookie']).toMatch(/^__Host-rayl_session=;.*Max-Age=0;/i)
  expect((await app.inject({ url: '/api/auth/session', headers: { cookie } })).statusCode).toBe(401)
})

test('denies a session after its expiry', async () => {
  const { app, advance } = setup()
  const { cookie } = await login(app)
  advance(1800)
  expect((await app.inject({ url: '/api/auth/session', headers: { cookie } })).statusCode).toBe(401)
})

test('reads current roles when guarding an admin route', async () => {
  const { app, setAdmin } = setup()
  const url = '/api/admin/access'
  expect((await app.inject({ url })).statusCode).toBe(401)
  const { cookie } = await login(app)
  expect((await app.inject({ url, headers: { cookie } })).statusCode).toBe(403)
  setAdmin()
  expect((await app.inject({ url, headers: { cookie } })).statusCode).toBe(200)
})

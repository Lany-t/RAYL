import { schema } from '@rayl/database'
import type { Database } from '@rayl/database'
import { and, asc, eq, isNotNull, lt, lte, sql } from 'drizzle-orm'
import type { CatalogStore } from './store.js'

const { buyerNotifications, buyerNotificationDeliveries, users } = schema
const minute = 60_000
const day = 24 * 60 * minute
const formatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const eventHeading = {
  listing: 'Новое по подписке',
  price: 'Цена снизилась',
  approved: 'Заявка одобрена к публикации',
  rejected: 'Заявка отклонена',
  changes_requested: 'Эксперт запросил дополнения',
}
type NotificationEvent = Awaited<ReturnType<CatalogStore['notificationEvents']>>[number]
type Delivery = 'sent' | 'blocked' | { retryInMs: number; rateLimited?: boolean }
type SendDigest = (chatId: bigint, message: string) => Promise<Delivery>

export function telegramDigestSender(token: string, send = fetch): SendDigest {
  return async (chatId, text) => {
    try {
      const response = await send('https://api.telegram.org/bot' + token + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId.toString(), text, link_preview_options: { is_disabled: true } }),
        signal: AbortSignal.timeout(6_500),
        redirect: 'error',
      })
      if (response.status === 403) return 'blocked'
      const payload = await response.json().catch(() => null) as { ok?: boolean; parameters?: { retry_after?: number } } | null
      if (response.ok && payload?.ok === true) return 'sent'
      if (response.status === 429) {
        const seconds = payload?.parameters?.retry_after
        return { retryInMs: Math.max(1, Math.min(86_400, typeof seconds === 'number' && Number.isFinite(seconds) ? seconds : 60)) * 1000,
          rateLimited: true }
      }
    } catch {
      return { retryInMs: 5 * minute }
    }
    return { retryInMs: 5 * minute }
  }
}

export function buyerDigest(events: NotificationEvent[], origin: string, telegramApp?: string) {
  const blocks = events.map(({ model, brand, priceKopecks, currency, listingId, kind }) => {
    const title = [brand, model].filter(Boolean).join(' ').replace(/\s+/gu, ' ').trim().slice(0, 240) || 'Объявление'
    const price = priceKopecks === null ? '' : ' · ' + formatter.format(priceKopecks / 100) + (currency === 'RUB' ? ' ₽' : ' ' + currency)
    const catalog = kind === 'price' || kind === 'listing'
    const path = catalog ? '/items/' : '/applications/'
    const link = telegramApp ? new URL(telegramApp) : new URL(path + encodeURIComponent(listingId), origin)
    if (telegramApp) link.searchParams.set('startapp', (catalog ? 'item_' : 'application_') + listingId)
    return eventHeading[kind] + '\n' + title + price + '\n' + link
  })
  return ['RAYL', ...blocks].join('\n\n')
}

export function notificationStore(db: Database, catalog: CatalogStore, available: boolean) {
  async function setting(userId: string) {
    const [row] = await db.select({ enabledSince: buyerNotifications.enabledSince, blocked: buyerNotifications.blocked })
      .from(buyerNotifications).where(eq(buyerNotifications.userId, userId))
    return { available, enabled: row?.enabledSince != null, blocked: row?.blocked ?? false }
  }

  return {
    setting,
    async setEnabled(userId: string, enabled: boolean, now = new Date()) {
      if (enabled && !available) return setting(userId)
      await db.insert(buyerNotifications).values({ userId, enabledSince: enabled ? now : null, nextCheckAt: now })
        .onConflictDoUpdate({
          target: buyerNotifications.userId,
          set: {
            enabledSince: enabled ? sql`coalesce(${buyerNotifications.enabledSince}, ${now.toISOString()}::timestamptz)` : null,
            nextCheckAt: enabled ? sql`case when ${buyerNotifications.enabledSince} is null
              then ${now.toISOString()}::timestamptz else ${buyerNotifications.nextCheckAt} end` : now,
            blocked: false,
          },
        })
      return setting(userId)
    },

    async deliverNext(send: SendDigest, origin: string, now = new Date(), telegramApp?: string) {
      return db.transaction(async (tx) => {
        const [recipient] = await tx.select({
          id: buyerNotifications.userId, since: buyerNotifications.enabledSince, chat: users.telegramId,
        }).from(buyerNotifications).innerJoin(users, eq(buyerNotifications.userId, users.id))
          .where(and(isNotNull(buyerNotifications.enabledSince), lte(buyerNotifications.nextCheckAt, now), eq(users.state, 'active')))
          .orderBy(asc(buyerNotifications.nextCheckAt), asc(buyerNotifications.userId)).limit(1)
          .for('update', { of: buyerNotifications, skipLocked: true })
        if (!recipient?.since) return null

        const since = new Date(Math.max(recipient.since.getTime(), now.getTime() - 7 * day))
        const events = await catalog.notificationEvents(tx, recipient.id, since)
        const result = events.length ? await send(recipient.chat, buyerDigest(events, origin, telegramApp)) : 'sent'
        const target = eq(buyerNotifications.userId, recipient.id)
        if (result === 'blocked') {
          await tx.update(buyerNotifications).set({ enabledSince: null, blocked: true }).where(target)
          return { pause: 0 }
        }
        const delay = result === 'sent' ? (events.length ? 15 : 5) * minute : result.retryInMs
        await tx.update(buyerNotifications).set({ nextCheckAt: new Date(now.getTime() + delay) }).where(target)
        if (result === 'sent' && events.length) {
          await tx.insert(buyerNotificationDeliveries).values(events.map(({ eventKey }) => ({ userId: recipient.id, eventKey, sentAt: now })))
            .onConflictDoNothing()
        }
        return { pause: result !== 'sent' && result.rateLimited ? result.retryInMs : 0 }
      })
    },

    prune(now = new Date()) {
      return db.delete(buyerNotificationDeliveries).where(lt(buyerNotificationDeliveries.sentAt, new Date(now.getTime() - 14 * day)))
    },
  }
}

export type NotificationStore = ReturnType<typeof notificationStore>

export function startBuyerNotifications(store: NotificationStore, send: SendDigest, origin: string, telegramApp?: string) {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> | undefined
  let lastPrune = 0

  function schedule(delay: number) {
    if (!stopped) timer = setTimeout(() => { running = tick() }, delay)
  }

  async function tick() {
    try {
      if (Date.now() - lastPrune >= day) {
        await store.prune()
        lastPrune = Date.now()
      }
      for (let index = 0; index < 12 && !stopped; index++) {
        const result = await store.deliverNext(send, origin, new Date(), telegramApp)
        if (!result) break
        if (result.pause) {
          schedule(result.pause)
          return
        }
      }
    } catch {
      console.error('RAYL buyer notification cycle failed')
    }
    schedule(30_000)
  }

  schedule(2_000)
  return async () => {
    stopped = true
    clearTimeout(timer)
    await running
  }
}

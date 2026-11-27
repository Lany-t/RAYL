import { describe, expect, test, vi } from 'vitest'
import { buyerDigest, telegramDigestSender } from '../src/catalog/notifications.js'

describe('Telegram buyer digests', () => {
  test('uses plain text and an explicit private chat, with previews suppressed', async () => {
    const response = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }))
    const message = buyerDigest([{
      eventKey: 'price:revision', kind: 'price', listingId: 'local-item', model: '<Куртка>\nзадача', brand: 'Desk',
      priceKopecks: 9000, currency: 'RUB',
    }], 'https://rayl.test')
    expect(message).toContain('Цена снизилась\nDesk <Куртка> задача')
    expect(message).toContain('https://rayl.test/items/local-item')
    const send = telegramDigestSender('1:fixture', response)
    expect(await send(42n, message)).toBe('sent')
    const [, options] = response.mock.calls[0]
    expect(options?.redirect).toBe('error')
    expect(JSON.parse(String(options?.body))).toEqual({ chat_id: '42', text: message, link_preview_options: { is_disabled: true } })
  })

  test('distinguishes revoked permission from a retry or a rate limit', async () => {
    const response = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ ok: false, parameters: { retry_after: 25 } }, { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockRejectedValueOnce(new Error('timeout'))
    const send = telegramDigestSender('1:fixture', response)
    expect(await send(42n, 'body')).toBe('blocked')
    expect(await send(42n, 'body')).toEqual({ retryInMs: 25_000, rateLimited: true })
    expect(await send(42n, 'body')).toEqual({ retryInMs: 60_000, rateLimited: true })
    expect(await send(42n, 'body')).toEqual({ retryInMs: 300_000 })
  })

  test('links private moderation decisions into the configured Mini App', () => {
    const id = 'c128d06b-a6e8-4f0b-9655-19f61e3251ee'
    const event = { eventKey: 'decision:fixture', kind: 'approved', listingId: id, model: 'DEMO', brand: null,
      priceKopecks: null, currency: 'RUB' } as const
    expect(buyerDigest([event], 'https://rayl.test', 'https://t.me/rayl_fixture/beta')).toContain(
      'https://t.me/rayl_fixture/beta?startapp=application_' + id,
    )
    expect(buyerDigest([event], 'https://rayl.test')).toContain('https://rayl.test/applications/' + id)
  })
})

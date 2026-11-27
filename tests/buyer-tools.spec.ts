import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

test.use({ baseURL: 'http://127.0.0.1:4174' })
const csrfToken = 'a'.repeat(64)
const accountId = '6845a8cd-9ebc-4f98-b47a-cd6ea6304b01'
const listingId = 'c128d06b-a6e8-4f0b-9655-19f61e3251ee'
const shareToken = randomUUID()
const card = {
  id: listingId, model: 'Куртка DEMO', brand: 'Fixture', category: 'clothing', priceKopecks: 125000,
  size: 'M', condition: 'Новое', currency: 'RUB', city: null, image: null, tags: [], publishedAt: '2026-11-23T12:00:00.000Z',
}

async function signedIn(page: Page, roles = ['buyer']) {
  await page.route('**/api/auth/session', (route) => route.fulfill({ json: {
    user: { id: accountId, displayName: 'DEMO', telegramId: '12' }, roles, csrfToken,
  } }))
  await page.route('**/api/favorites', (route) => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/buyer/library', (route) => route.fulfill({ json: {
    state: { history: [], compare: [], hidden: [], prices: [], follows: [], searches: [] }, items: [],
  } }))
}

test('creates a private wishlist from a product and revokes the public link', async ({ page }) => {
  await page.route('https://telegram.org/**', (route) => route.abort())
  await signedIn(page)
  await page.route('**/api/listings/' + listingId, (route) => route.fulfill({ json: {
    ...card, publicationId: '355fe5fd-1aa3-4dad-8cb4-dc40ab709226',
    seller: { id: accountId, displayName: 'DEMO', publicNickname: null }, sellerUrl: null, history: [],
  } }))
  await page.route('**/api/listings/' + listingId + '/price-check', (route) => route.fulfill({ json: { comparison: {
    count: 4, currency: 'RUB', minKopecks: 100000, medianKopecks: 130000, maxKopecks: 150000,
  } } }))
  let list = { id: '', title: 'Куртки', shareToken: null as string | null, count: 0, items: [] as { id: string; card: typeof card }[] }
  await page.route('**/api/wishlists', (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().headers()['x-csrf-token']).toBe(csrfToken)
      list = { ...list, ...route.request().postDataJSON() }
      return route.fulfill({ status: 201, json: list })
    }
    return route.fulfill({ json: { items: list.id ? [{ id: list.id, title: list.title, shareToken: list.shareToken, count: list.count }] : [] } })
  })
  await page.route('**/api/wishlists/*', (route) => {
    if (route.request().method() === 'PUT') {
      const command = route.request().postDataJSON()
      if (command.type === 'item') {
        expect(command.listingId).toBe(listingId)
        list = { ...list, count: 1, items: [{ id: listingId, card }] }
      } else {
        expect(command.type).toBe('share')
        list = { ...list, shareToken: command.enabled ? shareToken : null }
      }
    }
    return route.fulfill({ json: list })
  })
  await page.route('**/api/shared/wishlists/' + shareToken, (route) => list.shareToken
    ? route.fulfill({ json: { title: list.title, items: [card] } }) : route.fulfill({ status: 404 }))

  await page.goto('/items/' + listingId)
  await page.getByText('Сравнить цену', { exact: true }).click()
  await expect(page.getByText('Медианная цена')).toBeVisible()
  await page.getByText('Добавить в список', { exact: true }).click()
  await page.getByRole('link', { name: 'Создать список' }).click()
  await page.getByLabel('Название списка').fill('Куртки')
  await page.getByRole('button', { name: 'Создать список' }).click()
  await expect(page.getByRole('heading', { name: 'Куртки' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Куртка DEMO/ })).toBeVisible()
  await page.getByText('Настройки списка').click()
  await page.getByRole('button', { name: 'Включить доступ по ссылке' }).click()
  await expect(page.getByRole('link', { name: 'Отправить в Telegram' })).toBeVisible()
  await page.goto('/shared/wishlists/' + shareToken)
  await expect(page.getByRole('heading', { name: 'Куртки' })).toBeVisible()
  await page.goto('/wishlists/' + list.id)
  await page.getByText('Настройки списка').click()
  await page.getByRole('button', { name: 'Закрыть доступ по ссылке' }).click()
  await expect(page.getByRole('button', { name: 'Включить доступ по ссылке' })).toBeVisible()
  await page.goto('/shared/wishlists/' + shareToken)
  await expect(page.getByRole('heading', { name: 'Список недоступен' })).toBeVisible()
})

test('requests Telegram permission before enabling digests and can disable them', async ({ page }) => {
  await page.route('https://telegram.org/**', (route) => route.fulfill({ contentType: 'application/javascript', body: `
    let attempts = 0;
    window.Telegram = { WebApp: {
      platform: 'ios', initData: '', isVersionAtLeast: () => true, ready() {}, expand() {},
      requestWriteAccess(callback) { callback(++attempts > 1); },
    } };
  ` }))
  await signedIn(page)
  let enabled = false
  let changes = 0
  await page.route('**/api/buyer/notifications', (route) => {
    if (route.request().method() === 'PUT') {
      expect(route.request().headers()['x-csrf-token']).toBe(csrfToken)
      enabled = route.request().postDataJSON().enabled
      changes++
    }
    return route.fulfill({ json: { enabled, available: true, blocked: false } })
  })
  await page.goto('/saved/notifications')
  await page.getByRole('button', { name: 'Включить уведомления' }).click()
  await expect(page.getByRole('status')).toContainText('Разрешите боту')
  expect(changes).toBe(0)
  await page.getByRole('button', { name: 'Включить уведомления' }).click()
  await expect(page.getByText('Включены', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Выключить уведомления' }).click()
  await expect(page.getByText('Выключены', { exact: true })).toBeVisible()
  expect(changes).toBe(2)
})

test('moves or removes a vote in a shared wishlist', async ({ page }) => {
  await page.route('https://telegram.org/**', (route) => route.abort())
  await signedIn(page)
  const alternate = { ...card, id: '1d968948-8ae7-41d8-92d4-1e81849ee4fe', model: 'Другая куртка DEMO' }
  let votedFor: string | null = null
  await page.route('**/api/shared/wishlists/' + shareToken + '**', (route) => {
    if (route.request().method() === 'PUT') {
      expect(route.request().headers()['x-csrf-token']).toBe(csrfToken)
      votedFor = route.request().postDataJSON().listingId
    }
    return route.fulfill({ json: {
      title: 'Выбор DEMO', items: [card, alternate], votes: votedFor ? [{ id: votedFor, count: 1 }] : [], votedFor,
    } })
  })
  await page.goto('/shared/wishlists/' + shareToken)
  await page.getByRole('button', { name: 'Голосовать за Куртка DEMO', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Снять голос за Куртка DEMO', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Голосовать за Другая куртка DEMO', exact: true }).click()
  await expect(page.getByText('Голосов 1', { exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: 'Снять голос за Другая куртка DEMO', exact: true }).click()
  await expect(page.getByText('Голосов 0', { exact: true })).toHaveCount(2)
})

test('opens the item from a Telegram digest start parameter', async ({ page }) => {
  await page.route('https://telegram.org/**', (route) => route.fulfill({ contentType: 'application/javascript', body: `
    window.Telegram = { WebApp: {
      platform: 'ios', initData: 'start_param=item_${listingId}', isVersionAtLeast: () => true, ready() {}, expand() {},
    } };
  ` }))
  await page.route('**/api/auth/telegram', (route) => route.fulfill({ json: {
    user: { id: accountId, displayName: 'DEMO', telegramId: '12' }, roles: ['buyer'], csrfToken,
  } }))
  await page.route('**/api/listings/' + listingId, (route) => route.fulfill({ json: {
    ...card, publicationId: '355fe5fd-1aa3-4dad-8cb4-dc40ab709226',
    seller: { id: accountId, displayName: 'DEMO', publicNickname: null }, sellerUrl: null, history: [],
  } }))
  await page.goto('/')
  await expect(page).toHaveURL('/items/' + listingId)
  await expect(page.getByRole('heading', { name: card.model })).toBeVisible()
})

test('submits a wanted request for review, then publishes it from admin', async ({ page }) => {
  await page.route('https://telegram.org/**', (route) => route.abort())
  await signedIn(page, ['buyer', 'admin'])
  let entry = {
    id: '', title: 'Куртка DEMO', brand: null, size: null, budgetKopecks: 150000, description: null,
    category: 'clothing', status: 'pending', createdAt: card.publishedAt, openedAt: null as string | null,
  }
  await page.route('**/api/wanted', (route) => {
    entry = { ...entry, ...route.request().postDataJSON() }
    expect(entry.budgetKopecks).toBe(150000)
    return route.fulfill({ status: 201, json: entry })
  })
  await page.route('**/api/wanted/mine/*', (route) => route.fulfill({ json: { ...entry, offers: [] } }))
  await page.route('**/api/admin/wanted?**', (route) => route.fulfill({ json: {
    items: entry.status === new URL(route.request().url()).searchParams.get('status') ? [entry] : [], hasNext: false,
  } }))
  await page.route('**/api/admin/wanted/*', (route) => {
    expect(route.request().postDataJSON()).toEqual({ decision: 'open' })
    entry = { ...entry, status: 'open', openedAt: card.publishedAt }
    return route.fulfill({ json: entry })
  })
  await page.route('**/api/wanted?**', (route) => route.fulfill({ json: { items: entry.status === 'open' ? [entry] : [], hasNext: false } }))
  await page.goto('/wanted/new')
  await page.getByLabel('Какую вещь ищете?').fill('Куртка DEMO')
  await page.getByLabel('Категория').selectOption('clothing')
  await page.getByLabel('Бюджет в ₽').fill('1500')
  await page.getByRole('button', { name: 'Отправить на модерацию' }).click()
  await expect(page.getByText('На модерации', { exact: true })).toBeVisible()
  await page.goto('/admin/wanted')
  await page.getByRole('button', { name: 'Опубликовать запрос' }).click()
  await expect(page.getByText('Запросов в этом разделе пока нет.')).toBeVisible()
  await page.goto('/wanted')
  await expect(page.getByRole('link', { name: /Куртка DEMO/ })).toBeVisible()
})

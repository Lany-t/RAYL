import { expect, test } from '@playwright/test'

test.use({ baseURL: 'http://127.0.0.1:4174' })

const id = 'c128d06b-a6e8-4f0b-9655-19f61e3251ee'
const seller = { id: '6845a8cd-9ebc-4f98-b47a-cd6ea6304b01', displayName: 'Синтетический продавец', publicNickname: null }
const card = {
  id, model: 'Пилотная куртка', brand: 'Fixture', category: 'clothing', priceKopecks: 124500,
  currency: 'RUB', size: 'M', condition: 'Новое', city: 'Москва', tags: [], image: null,
  publishedAt: '2026-11-23T12:00:00.000Z',
}
const session = { user: { id: seller.id, displayName: 'Тест', telegramId: '12' }, roles: ['buyer'], csrfToken: 'a'.repeat(64) }

test.beforeEach(async ({ context }) => {
  await context.route('https://telegram.org/js/telegram-web-app.js*', (route) => route.abort())
})

test('shows a public listing, its seller and verification, and persists server favorites', async ({ page }) => {
  let saved = false
  await page.addInitScript(() => localStorage.setItem('rayl:demo:favorites', '["terrain-shell"]'))
  await page.route('**/api/auth/session', (route) => route.fulfill({ json: session }))
  await page.route('**/api/listings?**', (route) => {
    const params = new URL(route.request().url()).searchParams
    expect(Object.fromEntries(params)).toMatchObject({ category: 'clothing', size: 'M', q: 'куртка' })
    return route.fulfill({ json: { items: [card], hasNext: false } })
  })
  await page.route('**/api/listings/' + id, (route) => route.fulfill({ json: {
    ...card, publicationId: '355fe5fd-1aa3-4dad-8cb4-dc40ab709226', seller, sellerUrl: null,
    history: [{ date: card.publishedAt, method: 'photo', features: ['Швы'], result: 'approved',
      summary: 'Синтетическое заключение', limitations: 'Только фотографии', materials: [] }],
  } }))
  await page.route('**/api/sellers/' + seller.id + '?**', (route) => route.fulfill({
    json: { ...seller, listings: { items: [card], hasNext: false } },
  }))
  await page.route('**/api/favorites', (route) => route.fulfill({ json: { items: saved ? [card] : [] } }))
  await page.route('**/api/favorites/' + id, (route) => {
    expect(route.request().headers()['x-csrf-token']).toBe(session.csrfToken)
    expect(['PUT', 'DELETE']).toContain(route.request().method())
    saved = route.request().method() === 'PUT'
    return route.fulfill({ status: 204 })
  })

  await page.goto('/?category=clothing&size=M&q=куртка')
  await expect(page.getByText('DEMO', { exact: true })).toHaveCount(0)
  const filters = page.getByRole('button', { name: /^Фильтры/ })
  await expect(filters).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByLabel('Размер', { exact: true })).toBeHidden()
  await filters.click()
  await expect(page.getByLabel('Размер', { exact: true })).toHaveValue('M')
  await filters.click()
  await expect(page.getByLabel('Размер', { exact: true })).toBeHidden()
  await page.getByRole('link', { name: card.model }).click()
  await page.getByRole('link', { name: /Проверка вещи.*История проверки/ }).click()
  await expect(page.getByText('Только фотографии')).toBeVisible()
  await expect(page.getByText('Швы')).toBeVisible()
  await page.getByRole('link', { name: 'К товару' }).click()
  await page.getByRole('link', { name: seller.displayName }).click()
  await expect(page.getByRole('heading', { name: seller.displayName })).toBeVisible()
  await page.getByRole('link', { name: 'К товару' }).click()
  await page.getByRole('link', { name: 'К результатам' }).click()
  await expect(page.getByRole('searchbox')).toHaveValue('куртка')
  await expect(page).toHaveURL(/size=M/)
  await page.getByRole('button', { name: 'В избранное · ' + card.model }).click()
  await page.getByRole('link', { name: 'Избранное', exact: true }).click()
  await expect(page.getByRole('article')).toHaveCount(1)
  await page.reload()
  await expect(page.getByRole('article')).toHaveCount(1)
  await page.getByRole('button', { name: 'Убрать из избранного · ' + card.model }).click()
  await expect(page.getByRole('heading', { name: 'Пока ничего не сохранено' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('rayl:demo:favorites'))).toBe('["terrain-shell"]')
})

test('opens the Avito offer and separates product photos from approved video', async ({ page }) => {
  const cover = `/api/listings/${id}/materials/093abec5-e08d-408c-8eb5-e2ec4b0970fb`
  const second = `/api/listings/${id}/materials/9761b871-7b76-436d-9b2c-2e548c778d0d`
  const video = `/api/listings/${id}/materials/798ec451-10ea-42ae-8269-9e74fa77da3b`
  const avito = 'https://www.avito.ru/moskva/odezhda_obuv_aksessuary/kurtka_123'
  await page.route('**/api/auth/session', (route) => route.fulfill({ status: 401 }))
  await page.route('**/api/listings/' + id, (route) => route.fulfill({ json: {
    ...card, image: cover, publicationId: '355fe5fd-1aa3-4dad-8cb4-dc40ab709226',
    seller: { ...seller, publicNickname: '@fixture_seller' }, sellerUrl: avito,
    description: 'Синтетическое описание товара.', shipsOutsideAvito: true,
    history: [{ date: card.publishedAt, method: 'photo_video', features: ['Ярлыки'], result: 'approved',
      summary: null, limitations: null, materials: [
        { url: cover, mimeType: 'image/jpeg' }, { url: second, mimeType: 'image/jpeg' }, { url: video, mimeType: 'video/mp4' },
      ] }],
  } }))
  await page.route('**/materials/**', (route) => route.fulfill({
    contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP2QAAAAASUVORK5CYII=', 'base64'),
  }))
  await page.goto('/items/' + id)
  await expect(page.getByRole('link', { name: 'К объявлению на Авито' })).toHaveAttribute('href', avito)
  await expect(page.getByText('Синтетическое описание товара.')).toBeVisible()
  await expect(page.getByRole('link', { name: '@fixture_seller' })).toHaveAttribute('href', 'https://t.me/fixture_seller')
  await expect(page.getByText('Продавец готов отправить вне Авито.')).toBeVisible()
  await expect(page.locator('video[controls]')).toHaveCount(0)
  const verification = page.getByRole('link', { name: /Проверка вещи.*Видео и история проверки/ })
  await expect(verification.locator('video')).toHaveAttribute('src', video + '#t=0.1')
  const title = await page.getByRole('heading', { name: card.model }).boundingBox()
  const tile = await verification.boundingBox()
  expect(title!.y).toBeLessThan(tile!.y)
  await page.getByRole('button', { name: 'Следующее фото' }).click()
  await expect(page.getByRole('img', { name: /Фото 2/ })).toHaveAttribute('src', second)
  const mobile = page.viewportSize()!
  await page.setViewportSize({ width: 1100, height: 900 })
  await expect(page.getByRole('img', { name: /Фото 2/ })).toHaveAttribute('src', second)
  await verification.click()
  await expect(page.locator('video source')).toHaveAttribute('src', video)
  await expect(page.getByText(/Сверьте полученную вещь/)).toBeVisible()
  const videoBox = await page.getByLabel('Видео проверки', { exact: true }).boundingBox()
  const noteBox = await page.getByRole('heading', { name: 'Перед покупкой' }).boundingBox()
  expect(videoBox!.x).toBeLessThan(noteBox!.x)
  await expect(page.getByText('Синтетическое описание товара.')).toHaveCount(0)
  await page.getByRole('link', { name: 'К товару' }).click()
  await page.setViewportSize(mobile)
  await expect(page.getByRole('img', { name: /Фото 2/ })).toHaveAttribute('src', second)
})

test('distinguishes loading, retryable error, empty catalog and missing listing', async ({ page }) => {
  await page.route('**/api/auth/session', (route) => route.fulfill({ status: 401 }))
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let recovered = false
  await page.route('**/api/listings?**', async (route) => {
    await gate
    if (!recovered) return route.fulfill({ status: 503 })
    return route.fulfill({ json: { items: [], hasNext: false } })
  })
  await page.route('**/api/listings/' + id, (route) => route.fulfill({ status: 404 }))

  await page.goto('/')
  await expect(page.getByRole('status').filter({ hasText: 'Загрузка' })).toBeVisible()
  release()
  await expect(page.getByText('Не удалось загрузить данные')).toBeVisible()
  recovered = true
  await page.getByRole('button', { name: 'Повторить' }).click()
  await expect(page.getByRole('heading', { name: 'Пока нет опубликованных вещей' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Сбросить поиск' })).toHaveCount(0)
  await expect(page.getByText('DEMO', { exact: true })).toHaveCount(0)
  const filters = page.getByRole('button', { name: /^Фильтры/ })
  await filters.click()
  await page.getByLabel('Бренд', { exact: true }).fill('DEMO')
  await expect(page).toHaveURL(/brand=DEMO/)
  await expect(page.getByRole('heading', { name: 'Ничего не найдено' })).toBeVisible()
  await page.getByRole('button', { name: 'Сбросить поиск' }).click()
  await expect(page.getByRole('heading', { name: 'Пока нет опубликованных вещей' })).toBeVisible()
  await page.goto('/items/' + id)
  await expect(page.getByRole('heading', { name: 'Товар не найден' })).toBeVisible()
})

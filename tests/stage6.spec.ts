import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { UserRole } from '@rayl/shared'

test.use({ baseURL: 'http://127.0.0.1:4174' })

const adminId = '608d2144-fb02-4562-9391-1eab5e5499c8'
const userId = 'ea1c9e8b-71d0-4580-9214-a71c223443c2'
const listingId = '956376c6-7bc5-47cc-844b-661398807e60'
const publicationId = 'e92224b9-3b92-4e4c-9edc-71a6a3dfbf9e'
const reportId = '37eb93ef-05e1-424e-bfe2-3eb0da9ac38c'
const csrfToken = 'f'.repeat(64)
const timestamp = '2026-11-23T12:00:00.000Z'

const buyer = { id: userId, displayName: 'Тестовый покупатель', telegramId: '2401' }
const listing = {
  id: listingId, publicationId, model: 'Пилотный рюкзак', brand: 'Fixture', category: 'accessories',
  priceKopecks: 120000, currency: 'RUB', size: null, condition: null, city: null, tags: [],
  publishedAt: timestamp, image: null, sellerUrl: null,
  seller: { id: adminId, displayName: 'Продавец', publicNickname: null }, history: [],
}

test.beforeEach(async ({ context }) => {
  await context.route('https://telegram.org/js/telegram-web-app.js*', (route) => route.abort())
})

async function mockSession(page: Page, roles: UserRole[]) {
  const user = roles.includes('admin')
    ? { id: adminId, displayName: 'Тестовый администратор', telegramId: '2400' } : buyer
  await page.route('**/api/auth/session', (route) => route.fulfill({ json: { user, roles, csrfToken } }))
  await page.route('**/api/favorites', (route) => route.fulfill({ json: { items: [] } }))
}

test('searches for users and shows role changes confirmed by the API', async ({ page }) => {
  await mockSession(page, ['buyer', 'seller', 'expert', 'admin'])
  const user = { ...buyer, telegramUsername: 'demo_buyer', state: 'active', roles: ['buyer'] }
  await page.route('**/api/admin/users?**', (route) => {
    const query = new URL(route.request().url()).searchParams.get('q')
    return route.fulfill({ json: { items: query === '@Demo_Buyer' ? [user] : [] } })
  })
  await page.route(`**/api/admin/users/${userId}/roles`, (route) => {
    const request = route.request()
    expect(request.method()).toBe('PUT')
    expect(request.headers()['x-csrf-token']).toBe(csrfToken)
    const enabled = !user.roles.includes('expert')
    expect(request.postDataJSON()).toEqual({ role: 'expert', enabled })
    user.roles = enabled ? ['buyer', 'expert'] : ['buyer']
    return route.fulfill({ json: user })
  })

  await page.goto('/admin')
  await expect(page.getByRole('link', { name: 'Админка', exact: true })).toHaveAttribute('aria-current', 'page')
  await page.getByRole('searchbox', { name: /@username/ }).fill('@Demo_Buyer')
  await page.getByRole('button', { name: 'Найти', exact: true }).click()
  await expect(page.getByText(buyer.displayName)).toBeVisible()
  await expect(page.getByText('@demo_buyer', { exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox', { name: 'Покупатель' })).toBeChecked()
  const expert = page.getByRole('checkbox', { name: 'Эксперт' })
  await expect(expert).not.toBeChecked()
  await expert.click()
  await expect(expert).toBeChecked()
  await expert.click()
  await expect(expert).not.toBeChecked()
  await expect(page.getByRole('status').filter({ hasText: 'Роли обновлены' })).toBeVisible()
  await page.setViewportSize({ width: 720, height: 840 })
  const navigation = page.getByRole('banner').getByRole('navigation')
  await expect(navigation.getByRole('link')).toHaveCount(5)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(720)
})

test('keeps decision drafts through failure and queue refresh and shows the saved reason in history', async ({ page }) => {
  await mockSession(page, ['admin'])
  const report = { id: reportId, listingId, publicationId, model: listing.model,
    reporter: { id: buyer.id, displayName: buyer.displayName }, reason: 'Проверьте описание товара.', createdAt: timestamp }
  const otherReport = { ...report, id: '44aa2ea5-4e69-4792-9bc5-7f97d38fa4c3', publicationId: null,
    reason: 'Проверьте фото товара.', decision: null }
  const reason = 'Описание не соответствует фотографии.'
  const decision = { outcome: 'withdraw', reason, decidedAt: timestamp }
  let decided = false
  let attempts = 0
  await page.route('**/api/admin/reports?**', (route) => {
    const state = new URL(route.request().url()).searchParams.get('state')
    const items = state === 'open' ? (decided ? [otherReport] : [{ ...report, decision: null }, otherReport])
      : state === 'resolved' && decided ? [{ ...report, decision }] : []
    return route.fulfill({ json: { items, hasNext: false } })
  })
  await page.route(`**/api/admin/reports/${reportId}/decision`, (route) => {
    const request = route.request()
    expect(request.method()).toBe('PUT')
    expect(request.headers()['x-csrf-token']).toBe(csrfToken)
    expect(request.postDataJSON()).toEqual({ outcome: 'withdraw', reason })
    if (++attempts === 1) return route.fulfill({ status: 503 })
    decided = true
    return route.fulfill({ json: { ...report, decision } })
  })

  await page.goto('/admin')
  await page.getByRole('link', { name: 'Жалобы', exact: true }).click()
  const first = page.getByRole('listitem').filter({ hasText: report.reason })
  const other = page.getByRole('listitem').filter({ hasText: otherReport.reason })
  await other.getByText('Рассмотреть жалобу', { exact: true }).click()
  await expect(other.getByRole('option', { name: 'Закрыть жалобу' })).toHaveCount(1)
  await expect(other.getByRole('option', { name: /снять публикацию/i })).toHaveCount(0)
  await other.getByLabel('Причина решения').fill('Сравню фотографии.')
  await first.getByText('Рассмотреть жалобу', { exact: true }).click()
  await first.getByLabel('Решение').selectOption('withdraw')
  await first.getByLabel('Причина решения').fill('  ' + reason + '  ')
  const submit = first.getByRole('button', { name: 'Сохранить решение' })
  await submit.click()
  await expect(page.getByRole('alert')).toContainText('Попробуйте ещё раз')
  await expect(first.getByLabel('Причина решения')).toHaveValue('  ' + reason + '  ')
  await submit.click()
  await expect(first).toHaveCount(0)
  await expect(other.getByLabel('Причина решения')).toHaveValue('Сравню фотографии.')
  await page.getByRole('link', { name: 'История', exact: true }).click()
  await expect(page.getByText('Публикация снята', { exact: true })).toBeVisible()
  await expect(page.getByText(reason, { exact: true })).toBeVisible()
  await expect(page.getByLabel('Причина решения')).toHaveCount(0)
})

test('retries a buyer report for the same publication and submission ID', async ({ page }) => {
  await mockSession(page, ['buyer'])
  await page.route(`**/api/listings/${listingId}`, (route) => route.fulfill({ json: listing }))
  const reason = 'Описание товара отличается от фото.'
  let firstId: string | undefined
  await page.route(`**/api/listings/${listingId}/reports`, (route) => {
    const request = route.request()
    expect(request.method()).toBe('POST')
    expect(request.headers()['x-csrf-token']).toBe(csrfToken)
    expect(request.postDataJSON()).toEqual({ id: expect.any(String), publicationId, reason })
    const { id } = request.postDataJSON()
    if (!firstId) {
      expect(id).toMatch(/^[0-9a-f-]{36}$/)
      firstId = id
      return route.fulfill({ status: 503 })
    }
    expect(id).toBe(firstId)
    return route.fulfill({ status: 201, json: { id } })
  })

  await page.goto(`/items/${listingId}`)
  await page.getByText('Пожаловаться на объявление', { exact: true }).click()
  await page.getByLabel('Причина жалобы').fill('  ' + reason + '  ')
  const submit = page.getByRole('button', { name: 'Отправить жалобу' })
  await submit.click()
  await expect(page.getByRole('alert')).toContainText('Попробуйте ещё раз')
  await expect(page.getByLabel('Причина жалобы')).toHaveValue('  ' + reason + '  ')
  await submit.click()
  await expect(page.getByRole('status').filter({ hasText: 'Жалоба отправлена' })).toBeVisible()
  await expect(submit).toHaveCount(0)
})

test('hides the report form and admin navigation for a seller without either role', async ({ page }) => {
  await mockSession(page, ['seller'])
  await page.route(`**/api/listings/${listingId}`, (route) => route.fulfill({ json: listing }))
  await page.goto(`/items/${listingId}`)
  await expect(page.getByRole('heading', { name: listing.model })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Заявки', exact: true })).toBeVisible()
  await expect(page.getByText('Пожаловаться на объявление', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Админка', exact: true })).toHaveCount(0)
  await page.goto('/admin/reports')
  await expect(page.getByRole('heading', { name: 'Раздел недоступен' })).toBeVisible()
})

test('keeps admin access after a rejected self-revocation and removes it after success', async ({ page }) => {
  await mockSession(page, ['buyer', 'admin'])
  const currentUser = { id: adminId, displayName: 'Тестовый администратор', telegramId: '2400',
    state: 'active', roles: ['buyer', 'admin'] }
  await page.route('**/api/admin/users?**', (route) => route.fulfill({ json: { items: [currentUser] } }))
  let soleAdmin = true
  await page.route(`**/api/admin/users/${adminId}/roles`, (route) => {
    expect(route.request().postDataJSON()).toEqual({ role: 'admin', enabled: false })
    if (soleAdmin) return route.fulfill({ status: 409, json: { code: 'last_admin' } })
    return route.fulfill({ json: { ...currentUser, roles: ['buyer'] } })
  })

  await page.goto('/admin?q=2400')
  const admin = page.getByRole('checkbox', { name: 'Администратор' })
  await expect(admin).toBeChecked()
  await admin.click()
  await expect(page.getByRole('alert')).toContainText('хотя бы один активный администратор')
  await expect(admin).toBeChecked()
  soleAdmin = false
  await admin.click()
  await expect(page.getByRole('heading', { name: 'Раздел недоступен' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Админка', exact: true })).toHaveCount(0)
})

test('keeps demo product and admin routes free of API calls', async ({ page }) => {
  const requests: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url())
  })
  await page.goto('http://127.0.0.1:4173/items/terrain-shell')
  await page.getByRole('link', { name: /Проверка вещи/ }).click()
  await expect(page.getByRole('heading', { name: 'Экспертиза не проводилась' })).toBeVisible()
  await expect(page.getByText('Пожаловаться на объявление', { exact: true })).toHaveCount(0)
  await page.goto('http://127.0.0.1:4173/admin')
  await expect(page).toHaveURL('http://127.0.0.1:4173/')
  await expect(page.getByRole('link', { name: 'Админка', exact: true })).toHaveCount(0)
  expect(requests).toEqual([])
})

import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { Application, UserRole } from '@rayl/shared'

test.use({ baseURL: 'http://127.0.0.1:4174' })

const id = 'c128d06b-a6e8-4f0b-9655-19f61e3251ee'
const revisionId = 'f39be285-2a89-43d9-8fc9-f523e2862a76'
const assetId = '3aaf5b70-9638-4ad5-af6c-b6edea428a40'
const csrfToken = 'a'.repeat(64)

const base: Application = {
  id, revisionId, revisionNumber: 2, version: 8, status: 'draft', model: 'Пилотная куртка', brand: 'Fixture',
  publishedRevisionNumber: 1, updatedAt: '2026-11-23T12:00:00.000Z',
  fields: { model: 'Пилотная куртка', brand: 'Fixture', category: 'clothing', priceKopecks: 12300,
    size: 'M', condition: 'Новое', city: 'Москва', tags: [], sellerUrl: 'https://t.me/example' },
  photos: [{ id: assetId }], decision: null, sellerHosts: ['t.me'],
}

function summary({ fields: _fields, photos: _photos, decision: _decision, sellerHosts: _hosts, ...item }: Application) {
  return item
}

async function start(page: Page, role: UserRole) {
  await page.route('https://telegram.org/js/telegram-web-app.js*', (route) => route.abort())
  await page.route('**/api/auth/session', (route) => route.fulfill({ json: {
    user: { id, displayName: 'Тест', telegramId: '12' }, roles: [role], csrfToken,
  } }))
  await page.route('**/api/favorites', (route) => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/listings?**', (route) => route.fulfill({ json: { items: [], hasNext: false } }))
}

test('seller submits the edited revision and keeps the earlier publication visible', async ({ page }) => {
  await start(page, 'seller')
  let application = base
  await page.route('**/api/applications', (route) => route.fulfill({ json: { items: [summary(application)] } }))
  await page.route('**/api/applications/' + id, (route) => {
    if (route.request().method() === 'PUT') {
      expect(route.request().headers()['x-csrf-token']).toBe(csrfToken)
      expect(route.request().postDataJSON()).toMatchObject({ version: 8, fields: { priceKopecks: 12345 } })
      application = { ...base, version: 9, fields: { ...base.fields, priceKopecks: 12345 } }
    }
    return route.fulfill({ json: application })
  })
  await page.route('**/api/applications/' + id + '/submit', (route) => {
    expect(route.request().headers()['x-csrf-token']).toBe(csrfToken)
    expect(route.request().postDataJSON()).toEqual({ version: 9 })
    application = { ...application, version: 10, status: 'submitted' }
    return route.fulfill({ json: application })
  })
  await page.route('**/api/applications/' + id + '/photos/' + assetId, (route) => route.fulfill({ status: 404 }))

  await page.goto('/')
  await page.getByRole('link', { name: 'Заявки', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Проверка', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: /Пилотная куртка/ }).click()
  await page.getByLabel('Цена в ₽').fill('123,45')
  await page.getByRole('button', { name: 'Отправить на проверку' }).click()
  await expect(page.getByText('Подано', { exact: true })).toBeVisible()
  await expect(page.getByText('В каталоге · ревизия 1', { exact: true })).toBeVisible()
})

test('seller reserves a published item and moves it to the archive after selling it', async ({ page }) => {
  await start(page, 'seller')
  let application: Application = { ...base, status: 'approved', publishedRevisionNumber: 2, availability: 'available' }
  await page.route('**/api/applications', (route) => route.fulfill({ json: { items: [summary(application)] } }))
  await page.route('**/api/applications/' + id, (route) => route.fulfill({ json: application }))
  await page.route('**/api/applications/' + id + '/availability', (route) => {
    const sold = application.availability === 'reserved'
    const availability = sold ? 'sold' : 'reserved'
    expect(route.request().headers()['x-csrf-token']).toBe(csrfToken)
    expect(route.request().postDataJSON()).toEqual({ version: application.version, availability })
    application = { ...application, version: application.version + 1, availability,
      archived: sold, publishedRevisionNumber: sold ? null : application.publishedRevisionNumber }
    return route.fulfill({ json: application })
  })
  await page.goto('/applications/' + id)
  await page.getByRole('button', { name: 'Отметить бронь' }).click()
  await expect(page.getByRole('button', { name: 'Снять бронь' })).toBeVisible()
  await page.getByRole('button', { name: 'Отметить проданным' }).click()
  await page.getByRole('button', { name: 'Подтвердить продажу' }).click()
  await expect(page.getByText('Товар перенесён в архив.')).toBeVisible()
  await page.getByRole('link', { name: 'К заявкам' }).click()
  await page.getByRole('button', { name: 'Архив' }).click()
  await expect(page.getByRole('link', { name: /Пилотная куртка.*Продано/ })).toBeVisible()
})

test('seller can reopen a returned application when there are no other active applications', async ({ page }) => {
  await start(page, 'seller')
  const returned = { ...base, status: 'changes_requested' as const }
  await page.route('**/api/applications', (route) => route.fulfill({ json: { items: [summary(returned)] } }))
  await page.route('**/api/applications/' + id, (route) => route.fulfill({ json: returned }))

  await page.goto('/applications')
  const requests = page.getByRole('region', { name: 'Нужно дополнить заявки' })
  await expect(requests.getByRole('link', { name: /Пилотная куртка/ })).toBeVisible()
  await expect(page.getByText('Заявок пока нет')).toHaveCount(0)
  await requests.getByRole('link', { name: /Пилотная куртка/ }).click()
  await expect(page.getByRole('button', { name: 'Дополнить заявку' })).toBeVisible()
})

test('expert submits an approval with the working checklist and explicitly selected photo', async ({ page }) => {
  await start(page, 'expert')
  let application: Application = { ...base, status: 'submitted' }
  await page.route('**/api/reviews', (route) => route.fulfill({ json: { items: [summary(application)] } }))
  await page.route('**/api/reviews/' + revisionId + '/claim', (route) => {
    expect(route.request().headers()['x-csrf-token']).toBe(csrfToken)
    expect(route.request().postDataJSON()).toEqual({ version: 8 })
    application = { ...base, version: 9, status: 'in_review' }
    return route.fulfill({ json: application })
  })
  await page.route('**/api/reviews/' + revisionId, (route) => route.fulfill({ json: application }))
  await page.route('**/api/reviews/' + revisionId + '/photos/' + assetId, (route) => route.fulfill({ status: 404 }))
  await page.route('**/api/reviews/' + revisionId + '/decision', (route) => {
    expect(route.request().headers()['x-csrf-token']).toBe(csrfToken)
    expect(route.request().postDataJSON()).toEqual({
      result: 'approved', version: 9, checklistVersion: 'photo-working-1', features: ['labels'],
      note: 'На снимках видны ярлыки.', limitations: null, publicPhotoIds: [assetId],
    })
    application = { ...application, status: 'approved', version: 10, decision: {
      date: application.updatedAt, method: 'photo', checklistVersion: 'photo-working-1', features: ['Маркировка и ярлыки'],
      result: 'approved', note: 'На снимках видны ярлыки.', limitations: 'Дистанционная проверка основана на предоставленных фотографиях.',
    } }
    return route.fulfill({ json: application })
  })

  await page.goto('/')
  await page.getByRole('link', { name: 'Проверка', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Заявки', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Взять в работу' }).click()
  await expect(page.getByText(/Дистанционная проверка основана/)).toBeVisible()
  await page.getByLabel('Маркировка и ярлыки').check()
  await page.getByLabel('Решение').selectOption('approved')
  await page.getByLabel('Резюме для публикации').fill('На снимках видны ярлыки.')
  const photo = page.getByRole('checkbox', { name: 'Опубликовать фото 1' })
  await expect(photo).not.toBeChecked()
  await photo.check()
  await page.getByRole('button', { name: 'Зафиксировать решение' }).click()
  await expect(page.getByText('На снимках видны ярлыки.')).toBeVisible()
})

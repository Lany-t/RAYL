import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { checkPlayback } from './live-media'

test('opens the restored DEMO listing and verifies the original public media URLs and bytes', async ({ page }) => {
  const expected = JSON.parse(await readFile(process.env.RAYL_LIVE_RESTORE_MANIFEST!, 'utf8'))
  await page.route('https://telegram.org/js/telegram-web-app.js*', (route) => route.abort())
  await page.goto(expected.item)
  await expect(page.getByRole('heading', { name: expected.model, exact: true })).toBeVisible()
  await page.goto(expected.item + '/verification')
  await expect(page.getByRole('img', { name: /Материал проверки/ })).toHaveCount(expected.photos.length)
  for (const [index, asset] of expected.photos.entries()) {
    const photo = page.getByRole('img', { name: `Материал проверки ${index + 1}`, exact: true })
    await photo.scrollIntoViewIfNeeded()
    await expect(photo).toHaveAttribute('src', asset.path)
    await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  }
  expect(await checkPlayback(page, 'Видео проверки')).toBe(expected.video.path)
  for (const asset of [...expected.photos, expected.video]) {
    const response = await page.request.get(asset.path)
    expect(response.status()).toBe(200)
    expect(createHash('sha256').update(await response.body()).digest('hex')).toBe(asset.hash)
  }
  await page.getByRole('link', { name: 'К товару' }).click()
  await expect(page.getByRole('heading', { name: expected.model, exact: true })).toBeVisible()
})

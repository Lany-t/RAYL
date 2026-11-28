import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const sdkUrl = 'https://telegram.org/js/telegram-web-app.js*'
const apiUrl = 'http://127.0.0.1:4174'
const session = {
  user: { id: '6845a8cd-9ebc-4f98-b47a-cd6ea6304b01', displayName: 'Тест', telegramId: '12' },
  roles: ['buyer'], csrfToken: 'a'.repeat(64),
}

async function mockTelegram(page: Page, platform = 'ios', initData = '') {
  await page.route(sdkUrl, (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `
      const root = document.documentElement;
      const callbacks = new Set();
      const events = new Map();
      let stableHeight = 650;
      const notify = (name, data) => events.get(name)?.forEach(callback => callback(data));
      window.Telegram = { WebApp: {
        initData: ${JSON.stringify(initData)},
        platform: ${JSON.stringify(platform)},
        isVersionAtLeast: () => true,
        ready() { root.dataset.ready = String(document.querySelector('main') !== null); },
        expand() { root.dataset.expanded = 'true'; },
        get viewportStableHeight() { return stableHeight; },
        onEvent(name, callback) {
          if (!events.has(name)) events.set(name, new Set());
          events.get(name).add(callback);
        },
        offEvent(name, callback) { events.get(name)?.delete(callback); },
        openTelegramLink(url) { root.dataset.openedTelegramLink = url; },
        BackButton: {
          onClick(callback) { callbacks.add(callback); root.dataset.backHandlers = callbacks.size; },
          offClick(callback) { callbacks.delete(callback); root.dataset.backHandlers = callbacks.size; },
          show() { root.dataset.backVisible = 'true'; },
          hide() { root.dataset.backVisible = 'false'; },
        },
      } };
      document.addEventListener('telegram-back', () => [...callbacks].forEach(callback => callback()));
      document.addEventListener('telegram-activated', () => notify('activated'));
      document.addEventListener('telegram-viewport', ({ detail: { height, isStateStable } }) => {
        if (isStateStable) stableHeight = height;
        notify('viewportChanged', { isStateStable });
        root.style.setProperty('--tg-viewport-height', height + 'px');
        if (isStateStable) root.style.setProperty('--tg-viewport-stable-height', height + 'px');
      });
      root.style.setProperty('--tg-safe-area-inset-top', '24px');
      root.style.setProperty('--tg-content-safe-area-inset-top', '28px');
      root.style.setProperty('--tg-safe-area-inset-bottom', '20px');
      root.style.setProperty('--tg-content-safe-area-inset-left', '30px');
      root.style.setProperty('--tg-viewport-stable-height', '650px');
    `,
  }))
}

async function pressTelegramBack(page: Page) {
  await page.evaluate(() => document.dispatchEvent(new Event('telegram-back')))
}

test('Telegram applies the stable viewport and updates safe areas', async ({ page }) => {
  await mockTelegram(page)
  await page.goto('/saved')
  const root = page.locator('html')
  const navigation = page.getByRole('navigation', { name: 'Основная навигация' })
  await expect(root).toHaveAttribute('data-ready', 'true')
  await expect(root).toHaveAttribute('data-expanded', 'true')
  await expect(page.getByRole('banner')).toHaveCSS('padding-top', '52px')
  await expect(navigation).toHaveCSS('padding-bottom', '20px')
  await expect(navigation).toHaveCSS('padding-left', '30px')
  await expect(navigation).toHaveCSS('bottom', `${page.viewportSize()!.height - 650}px`)

  await page.evaluate(() => {
    document.documentElement.style.setProperty('--tg-viewport-height', '550px')
    document.documentElement.style.setProperty('--tg-content-safe-area-inset-bottom', '8px')
  })
  await expect(navigation).toHaveCSS('padding-bottom', '28px')
  await expect(navigation).toHaveCSS('bottom', `${page.viewportSize()!.height - 650}px`)

  await page.evaluate(() => document.documentElement.style.setProperty('--tg-viewport-stable-height', '600px'))
  await expect(navigation).toHaveCSS('bottom', `${page.viewportSize()!.height - 600}px`)
})

test('Telegram keeps navigation at the bottom when activation precedes updated viewport height', async ({ page }) => {
  await mockTelegram(page)
  await page.goto('/saved')
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true')
  const navigation = page.getByRole('navigation', { name: 'Основная навигация' })
  const viewport = page.viewportSize()!
  const updateViewport = (height: number, isStateStable: boolean) => page.evaluate((detail) => {
    document.dispatchEvent(new CustomEvent('telegram-viewport', { detail }))
  }, { height, isStateStable })

  await page.setViewportSize({ width: viewport.width, height: 320 })
  await updateViewport(310, true)
  await page.setViewportSize(viewport)
  await page.evaluate(() => document.dispatchEvent(new Event('telegram-activated')))
  await expect(navigation).toHaveCSS('bottom', '0px')
  await expect(navigation).toHaveCSS('padding-bottom', '20px')

  await updateViewport(310, true)
  await expect(navigation).toHaveCSS('bottom', '0px')
  await updateViewport(550, false)
  await expect(navigation).toHaveCSS('bottom', '0px')
  await updateViewport(650, true)
  await expect(navigation).toHaveCSS('bottom', `${viewport.height - 650}px`)
})

test('native BackButton returns to the filtered catalog and to favorites', async ({ page }) => {
  await mockTelegram(page, 'android')
  const root = page.locator('html')
  const listingHeading = page.getByRole('heading', { name: 'Mesh Runner', exact: true, level: 1 })
  const favoritesHeading = page.getByRole('heading', { name: 'Избранное', exact: true, level: 1 })
  await test.step('open the listing from the filtered catalog', async () => {
    await page.goto('/?category=shoes&q=runner')
    await expect(root).toHaveAttribute('data-back-visible', 'false')
    await page.getByRole('link', { name: 'Mesh Runner' }).click()
    await expect(root).toHaveAttribute('data-back-visible', 'true')
    await expect(root).toHaveAttribute('data-back-handlers', '1')
  })

  await test.step('save and share the listing', async () => {
    await page.getByRole('button', { name: 'В избранное', exact: true }).click()
    await page.getByRole('link', { name: 'Поделиться' }).click()
    const shared = new URL((await root.getAttribute('data-opened-telegram-link'))!)
    expect(shared.searchParams.get('url')).toBe(new URL('/items/mesh-runner', page.url()).href)
  })

  await test.step('return from verification to the listing and then to the filtered catalog', async () => {
    await page.getByRole('link', { name: /Проверка вещи/ }).click()
    await expect(page.getByRole('heading', { name: 'Проверка вещи', exact: true, level: 1 })).toBeVisible()
    await expect(root).toHaveAttribute('data-back-handlers', '1')
    await pressTelegramBack(page)
    await expect(page).toHaveURL(/\/items\/mesh-runner$/)
    await expect(listingHeading).toBeVisible()
    await pressTelegramBack(page)
    await expect(page).toHaveURL(/\?category=shoes&q=runner$/)
    await expect(page.getByRole('searchbox')).toHaveValue('runner')
    await expect(root).toHaveAttribute('data-back-visible', 'false')
    await expect(root).toHaveAttribute('data-back-handlers', '0')
  })

  await test.step('return from the listing to favorites and then to the catalog', async () => {
    await page.getByRole('link', { name: 'Избранное', exact: true }).click()
    await expect(favoritesHeading).toBeVisible()
    await page.getByRole('link', { name: 'Mesh Runner' }).click()
    await expect(listingHeading).toBeVisible()
    await expect(root).toHaveAttribute('data-back-handlers', '1')
    await pressTelegramBack(page)
    await expect(page).toHaveURL(/\/saved$/)
    await expect(favoritesHeading).toBeVisible()
    await expect(root).toHaveAttribute('data-back-handlers', '1')
    await pressTelegramBack(page)
    await expect(page).toHaveURL(/\/$/)
    await expect(root).toHaveAttribute('data-back-visible', 'false')
    await expect(root).toHaveAttribute('data-back-handlers', '0')
  })
})

test('native BackButton falls back to the catalog from a direct product link', async ({ page }) => {
  await mockTelegram(page)
  await page.goto('/items/missing')
  await expect(page.getByRole('heading', { name: 'Товар не найден' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-back-visible', 'true')
  await pressTelegramBack(page)
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('heading', { name: 'Вещи в обращении', exact: true })).toBeVisible()
})

test('the SDK in a regular browser keeps the DEMO preview independent of Telegram layout', async ({ page }) => {
  await mockTelegram(page, 'unknown')
  await page.goto('/')
  await expect(page.getByText('DEMO', { exact: true }).first()).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('style', /--tg-viewport-stable-height: 650px/)
  await expect(page.locator('html')).not.toHaveAttribute('data-ready', 'true')
  await expect(page.getByRole('banner')).toHaveCSS('padding-top', '0px')
  const navigation = page.getByRole('navigation', { name: 'Основная навигация' })
  await expect(navigation).toHaveCSS('bottom', '0px')
  expect((await navigation.boundingBox())!.width).toBe(page.viewportSize()!.width)
  await page.setViewportSize({ width: 900, height: 900 })
  await expect(navigation).toHaveCSS('position', 'static')
  await expect(page.getByRole('banner').getByRole('navigation')).toBeVisible()
})

test('the Telegram header switches layouts as the same window is resized', async ({ page }) => {
  const mobile = page.viewportSize()!
  await mockTelegram(page, 'tdesktop')
  await page.goto('/saved')
  const navigation = page.getByRole('navigation', { name: 'Основная навигация' })
  await expect(navigation).toHaveCSS('position', 'fixed')
  await page.setViewportSize({ width: 900, height: 810 })
  await expect(navigation).toHaveCSS('position', 'static')
  await expect(navigation).toHaveCount(1)
  await expect(navigation.getByRole('link', { name: 'Избранное' })).toHaveAttribute('aria-current', 'page')
  await page.setViewportSize(mobile)
  await expect(navigation).toHaveCSS('position', 'fixed')
  await expect(navigation).toHaveCSS('bottom', `${mobile.height - 650}px`)
  await expect(page).toHaveURL(/\/saved$/)
})

test('Telegram sends the original initData in the request body', async ({ page }) => {
  const initData = 'user=%7B%22first_name%22%3A%22a%2Bb%22%7D&hash=fixture'
  await mockTelegram(page, 'ios', initData)
  await page.route('**/api/listings?**', (route) => route.fulfill({ json: { items: [], hasNext: false } }))
  await page.route('**/api/favorites', (route) => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/auth/session', (route) => route.fulfill({ status: 401 }))
  await page.route('**/api/auth/telegram', (route) => route.fulfill({ status: 201, json: session }))
  const exchange = page.waitForRequest('**/api/auth/telegram', { timeout: 5000 })
  await page.goto(apiUrl)
  const request = await exchange
  expect(request.method()).toBe('POST')
  expect(request.postDataJSON()).toEqual({ initData })
  await expect(page.getByRole('heading', { name: 'Вещи в обращении', exact: true })).toBeVisible()
})

test('Telegram retries the exchange once after a temporary API failure', async ({ page }) => {
  await mockTelegram(page, 'ios', 'synthetic-launch')
  await page.route('**/api/listings?**', (route) => route.fulfill({ json: { items: [], hasNext: false } }))
  await page.route('**/api/favorites', (route) => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/auth/session', (route) => route.fulfill({ status: 401 }))
  let attempts = 0
  await page.route('**/api/auth/telegram', (route) => {
    attempts++
    return attempts === 1 ? route.fulfill({ status: 503 }) : route.fulfill({ status: 201, json: session })
  })
  const success = page.waitForResponse(
    (response) => response.url().endsWith('/api/auth/telegram') && response.status() === 201,
    { timeout: 5000 },
  )
  await page.goto(apiUrl)
  await success
  expect(attempts).toBe(2)
})

import { execFileSync } from 'node:child_process'
import { createHash, randomInt } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { signedData } from '../apps/server/test/telegram-data'
import { openDatabase, schema } from '../database/dist/index.js'
import { videoLimits } from '../packages/shared/src/applications'
import { checkPlayback } from './live-media'

const photoFixtures = resolve('apps/miniapp/src/assets')
const sellerUrl = 'https://www.avito.ru/demo-rayl'
const requestNote = 'DEMO Добавьте снимок маркировки.'
const approvalNote = 'DEMO Решение по синтетическим материалам.'
const extraLimits = 'DEMO Тестовое заключение для локальной проверки.'
const ffmpeg = process.env.RAYL_FFMPEG_PATH
const fixtureConnection = process.env.RAYL_LIVE_FIXTURE_DATABASE_URL
const fixtureDatabaseURL = fixtureConnection ?? process.env.RAYL_LIVE_DATABASE_URL!

async function createParticipant(role: 'seller' | 'expert' | 'admin', telegramId: number) {
  const database = openDatabase(fixtureDatabaseURL)
  try {
    await database.db.transaction(async (tx) => {
      const [user] = await tx.insert(schema.users).values({ telegramId: BigInt(telegramId), displayName: 'DEMO' }).returning()
      await tx.insert(schema.userRoles).values([{ userId: user.id, role: 'buyer' }, { userId: user.id, role }])
    })
  } finally {
    await database.close()
  }
}

async function isolateTelegram(page: Page) {
  await page.route('https://telegram.org/js/telegram-web-app.js*', (route) => route.abort())
}

async function signIn(page: Page, telegramId: number, path: string, roles: string[]) {
  await page.addInitScript((initData) => {
    // Supply initData at launch, then exercise the session cookie on reloads.
    if (sessionStorage.getItem('rayl-live:launched')) return
    sessionStorage.setItem('rayl-live:launched', 'yes')
    Object.assign(window, { Telegram: { WebApp: {
      initData, platform: 'android', ready() {}, expand() {}, isVersionAtLeast: () => true,
    } } })
  }, signedData(Math.floor(Date.now() / 1000), telegramId))
  const exchange = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/auth/telegram' && response.request().method() === 'POST')
  await page.goto(path)
  expect((await exchange).status()).toBe(201)

  const session = await page.request.get('/api/auth/session')
  expect(session.status()).toBe(200)
  expect(await session.json()).toMatchObject({ user: { telegramId: String(telegramId) }, roles })
  expect(await page.context().cookies()).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: '__Host-rayl_session', secure: true, httpOnly: true, sameSite: 'None' }),
  ]))
}

async function privatePhoto(page: Page, number: number) {
  const attachment = page.getByRole('link', { name: `Открыть фото ${number}`, exact: true })
  await expect(attachment).toHaveAttribute('href', /\/photos\/[a-f0-9-]{36}$/)
  return (await attachment.getAttribute('href'))!
}

test('publishes only the approved revision and its selected derivative over HTTPS', async ({ browser, page: anonymous }, testInfo) => {
  const sellerId = randomInt(1_000_000_000_000, 100_000_000_000_000)
  const expertId = randomInt(1_000_000_000_000, 100_000_000_000_000)
  const buyerId = randomInt(1_000_000_000_000, 100_000_000_000_000)
  const adminId = randomInt(1_000_000_000_000, 100_000_000_000_000)
  const model = `DEMO Куртка ${sellerId}`
  const query = '?q=' + encodeURIComponent(model.toLowerCase())
  const [seller, expert, buyer, administrator] = await Promise.all(Array.from({ length: 4 }, () => browser.newPage()))
  try {
    await Promise.all([anonymous, seller, expert, buyer, administrator].map(isolateTelegram))
    await Promise.all([createParticipant('seller', sellerId), createParticipant('expert', expertId), createParticipant('admin', adminId)])
    await test.step('establish separate seller, expert, buyer and anonymous sessions', async () => {
      await Promise.all([
        signIn(seller, sellerId, '/applications', ['buyer', 'seller']),
        signIn(expert, expertId, '/reviews', ['buyer', 'expert']),
        signIn(buyer, buyerId, '/', ['buyer']),
        signIn(administrator, adminId, '/admin', ['buyer', 'admin']),
        anonymous.goto('/' + query),
      ])
      expect((await anonymous.request.get('/api/auth/session')).status()).toBe(401)
      await expect(anonymous.getByRole('heading', { name: 'Ничего не найдено' })).toBeVisible()
      await expect(seller.getByRole('heading', { name: 'Мои заявки' })).toBeVisible()
      await expect(expert.getByRole('heading', { name: 'Проверка заявок' })).toBeVisible()
    })

    await test.step('set an explicit public seller name', async () => {
      await seller.getByRole('link', { name: 'Профиль продавца' }).click()
      await seller.getByLabel('Имя на витрине').fill('DEMO Витрина продавца')
      await seller.getByLabel('Публичный контакт в Telegram').fill('@demo_store')
      await seller.getByRole('button', { name: 'Сохранить профиль' }).click()
      await expect(seller.getByRole('status').filter({ hasText: 'Профиль сохранён' })).toBeVisible()
      await seller.getByRole('link', { name: 'К заявкам' }).click()
    })

    const listing = await test.step('save a draft and submit the first private photo', async () => {
      await seller.getByRole('button', { name: 'Новая заявка' }).click()
      await expect(seller.getByText('Черновик', { exact: true })).toBeVisible()
      const id = new URL(seller.url()).pathname.split('/').at(-1)!
      const url = '/api/listings/' + id
      await seller.getByLabel('Модель').fill(model)
      await seller.getByLabel('Бренд').fill('DEMO')
      await seller.getByLabel('Категория').selectOption('clothing')
      await seller.getByLabel('Размер').fill('M')
      await seller.getByLabel('Состояние').fill('DEMO Новое')
      await seller.getByLabel('Город').fill('Москва')
      await seller.getByLabel('Цена в ₽').fill('1234,50')
      await seller.getByLabel('Ссылка продавца').fill(sellerUrl)
      await seller.getByLabel('Описание товара').fill('DEMO Куртка с капюшоном.')
      await seller.getByLabel('Отправка вне Авито').selectOption('yes')
      await seller.getByRole('button', { name: 'Сохранить черновик' }).click()
      await expect(seller.getByText('Черновик сохранён.')).toBeVisible()
      await seller.reload()
      await expect(seller.getByLabel('Модель')).toHaveValue(model)
      await seller.getByLabel('Добавить фото').setInputFiles(resolve(photoFixtures, 'demo-shell.jpg'))
      const firstPhoto = await privatePhoto(seller, 1)
      expect((await anonymous.request.get(firstPhoto)).status()).toBe(401)
      expect((await buyer.request.get(firstPhoto)).status()).toBe(403)
      expect((await anonymous.request.get(url)).status()).toBe(404)
      await seller.getByRole('button', { name: 'Отправить на проверку' }).click()
      await expect(seller.getByText('Подано', { exact: true })).toBeVisible()
      return { url, firstPhoto }
    })
    let privateVideo: string | undefined
    let publicVideo: string | undefined

    async function claim() {
      await expert.goto('/reviews')
      await expert.getByRole('listitem').filter({ hasText: model }).getByRole('button', { name: 'Взять в работу' }).click()
      await expect(expert.getByText('На проверке', { exact: true })).toBeVisible()
    }

    const secondPhoto = await test.step('request more evidence and submit revision two', async () => {
      await claim()
      expect((await expert.request.get(await privatePhoto(expert, 1))).status()).toBe(200)
      await expert.getByLabel('Решение').selectOption('changes_requested')
      await expert.getByLabel('Что нужно дополнить').fill(requestNote)
      await expert.getByRole('button', { name: 'Зафиксировать решение' }).click()
      await expect(expert.getByText(requestNote)).toBeVisible()
      await seller.reload()
      await expect(seller.getByText(requestNote)).toBeVisible()
      await seller.getByRole('button', { name: 'Дополнить заявку' }).click()
      await expect(seller.getByText('Ревизия 2', { exact: true })).toBeVisible()
      await expect(seller.getByRole('heading', { name: 'Запрос эксперта по ревизии 1' })).toBeVisible()
      expect(await privatePhoto(seller, 1)).toBe(listing.firstPhoto)
      await seller.getByLabel('Добавить фото').setInputFiles(resolve(photoFixtures, 'demo-hero.jpg'))
      const added = await privatePhoto(seller, 2)
      await seller.getByLabel('Добавить фото').setInputFiles(resolve(photoFixtures, 'demo-sneaker.jpg'))
      await privatePhoto(seller, 3)
      if (ffmpeg && process.env.RAYL_LIVE_CADDY === '1') {
        const oversizedStatus = await seller.evaluate(async (limit) => {
          const draft = '/api' + location.pathname
          const { version } = await (await fetch(draft)).json()
          const { csrfToken } = await (await fetch('/api/auth/session')).json()
          const response = await fetch(`${draft}/video?version=${version}`, {
            method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': csrfToken },
            body: new Uint8Array(limit + 1),
          })
          return response.status
        }, videoLimits.bytes)
        expect(oversizedStatus).toBe(413)
      }
      if (ffmpeg) {
        const clip = execFileSync(ffmpeg, [
          '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15',
          '-t', '3', '-c:v', 'libx264', '-movflags', '+frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1',
        ])
        // An MP4 free-space box pads a valid clip to the exact upload limit.
        const buffer = Buffer.alloc(videoLimits.bytes)
        clip.copy(buffer)
        buffer.writeUInt32BE(buffer.length - clip.length, clip.length)
        buffer.write('free', clip.length + 4, 'ascii')
        await seller.getByLabel('Добавить видео').setInputFiles({ name: 'DEMO.mp4', mimeType: 'video/mp4', buffer })
        privateVideo = await checkPlayback(seller, 'Видео товара')
        expect((await anonymous.request.get(privateVideo)).status()).toBe(401)
      }
      await seller.getByRole('button', { name: 'Отправить на проверку' }).click()
      await expect(seller.getByText('Подано', { exact: true })).toBeVisible()
      return added
    })

    await test.step('approve the second revision without exposing it before publication', async () => {
      await claim()
      await expect(expert.getByText('Ревизия 2', { exact: true })).toBeVisible()
      expect((await expert.request.get(await privatePhoto(expert, 2))).status()).toBe(200)
      await expert.getByLabel('Маркировка и ярлыки').check()
      await expert.getByLabel('Дополнительные ограничения').fill(extraLimits)
      await expert.getByLabel('Решение').selectOption('approved')
      await expert.getByLabel('Резюме для публикации').fill(approvalNote)
      await expect(expert.getByRole('checkbox', { name: 'Опубликовать фото 1' })).not.toBeChecked()
      await expert.getByRole('checkbox', { name: 'Опубликовать фото 2' }).check()
      await expert.getByRole('checkbox', { name: 'Опубликовать фото 3' }).check()
      if (ffmpeg) {
        await checkPlayback(expert, 'Видео товара')
        await expert.getByRole('checkbox', { name: 'Видео использовано при проверке' }).check()
        await expert.getByRole('checkbox', { name: 'Опубликовать видео' }).check()
      }
      await expert.getByRole('button', { name: 'Зафиксировать решение' }).click()
      await expect(expert.getByText(approvalNote)).toBeVisible()
      expect((await anonymous.request.get(listing.url)).status()).toBe(404)
      expect(await (await anonymous.request.get('/api/listings' + query)).json()).toMatchObject({ items: [] })
    })

    const material = await test.step('publish the listing and read it as an anonymous visitor and buyer', async () => {
      await seller.reload()
      await seller.getByRole('button', { name: 'Опубликовать', exact: true }).click()
      await expect(seller.getByText('В каталоге · ревизия 2')).toBeVisible()
      await anonymous.reload()
      await anonymous.getByRole('link', { name: model }).click()
      await expect(anonymous.getByRole('heading', { name: model })).toBeVisible()
      await expect(anonymous.getByText('DEMO Куртка с капюшоном.')).toBeVisible()
      await expect(anonymous.getByText('Продавец готов отправить вне Авито.')).toBeVisible()
      const itemUrl = anonymous.url()
      await anonymous.goto(itemUrl)
      await expect(anonymous.getByRole('link', { name: 'К объявлению на Авито' })).toHaveAttribute('href', sellerUrl)
      if (ffmpeg) {
        const preview = anonymous.getByRole('link', { name: /Проверка вещи.*Видео и история проверки/ }).locator('video')
        await expect(preview).toHaveAttribute('data-ready', 'true')
        await expect(preview).toHaveJSProperty('paused', true)
      }
      await anonymous.getByRole('link', { name: /Проверка вещи/ }).click()
      const verificationUrl = itemUrl + '/verification'
      await expect(anonymous).toHaveURL(verificationUrl)
      await anonymous.goto(verificationUrl)
      await expect(anonymous.getByText('Дистанционно, по фото', { exact: false })).toBeVisible()
      if (privateVideo) {
        await expect(anonymous.getByText('Дистанционно, по фото и видео', { exact: false })).toBeVisible()
        publicVideo = await checkPlayback(anonymous, 'Видео проверки')
        expect(publicVideo).not.toContain(privateVideo.split('/').at(-1))
      }
      await expect(anonymous.getByText('Маркировка и ярлыки')).toBeVisible()
      await expect(anonymous.getByText(approvalNote)).toBeVisible()
      await expect(anonymous.getByText(extraLimits, { exact: false })).toBeVisible()
      await expect(anonymous.getByText(requestNote)).toHaveCount(0)
      const publicPhoto = anonymous.getByRole('img', { name: 'Материал проверки 1' })
      await publicPhoto.scrollIntoViewIfNeeded()
      const otherImage = anonymous.getByRole('img', { name: 'Материал проверки 2' })
      await otherImage.scrollIntoViewIfNeeded()
      const photos = anonymous.getByRole('img', { name: /Материал проверки/ })
      await expect(photos).toHaveCount(2)
      await expect.poll(() => photos.evaluateAll((images: HTMLImageElement[]) =>
        images.map((image) => [image.naturalWidth, image.naturalHeight]))).toEqual(expect.arrayContaining([[1440, 960], [1000, 1000]]))
      const nextPhoto = (await otherImage.getAttribute('src'))!
      const url = (await publicPhoto.getAttribute('src'))!
      expect(url).toMatch(new RegExp('^' + listing.url + '/materials/[a-f0-9-]{36}$'))
      const response = await anonymous.request.get(url)
      expect(response.status()).toBe(200)
      expect(response.headers()).toMatchObject({ 'content-type': 'image/jpeg', 'cache-control': 'no-store' })
      const bytes = await response.body()
      expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]))
      expect(bytes.equals(await (await seller.request.get(secondPhoto)).body())).toBe(false)
      for (const source of [listing.firstPhoto, secondPhoto]) {
        expect((await anonymous.request.get(listing.url + '/materials/' + source.split('/').at(-1))).status()).toBe(404)
      }
      await buyer.goto('/' + query)
      await buyer.getByRole('link', { name: model }).click()
      await expect(buyer.getByRole('link', { name: 'DEMO Витрина продавца' })).toBeVisible()
      await buyer.getByRole('link', { name: /Проверка вещи/ }).click()
      if (ffmpeg) await checkPlayback(buyer, 'Видео проверки')
      await buyer.getByRole('link', { name: 'К товару' }).click()
      await expect(buyer).toHaveURL(itemUrl)
      await buyer.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(itemUrl).origin })
      await buyer.getByRole('button', { name: 'Скопировать ссылку' }).click()
      await expect(buyer.getByRole('status').filter({ hasText: 'Ссылка скопирована' })).toBeVisible()
      expect(await buyer.evaluate(() => navigator.clipboard.readText())).toBe(itemUrl)
      const share = new URL((await buyer.getByRole('link', { name: 'Поделиться' }).getAttribute('href'))!)
      expect(share.origin + share.pathname).toBe('https://t.me/share/url')
      expect(share.searchParams.get('url')).toBe(itemUrl)
      for (const [label, target] of [['Поделиться', share.href], ['К объявлению на Авито', sellerUrl]]) {
        await buyer.context().route((url) => url.href === target, (route) => route.fulfill({ body: 'DEMO' }))
        const [tab] = await Promise.all([
          buyer.waitForEvent('popup'), buyer.getByRole('link', { name: label, exact: true }).click(),
        ])
        await expect(tab).toHaveURL(target)
        await tab.close()
      }
      await buyer.getByRole('button', { name: 'В избранное', exact: true }).click()
      await buyer.getByRole('link', { name: 'Избранное', exact: true }).click()
      await expect(buyer.getByRole('link', { name: model })).toBeVisible()
      if (process.env.RAYL_LIVE_BACKUP === '1') {
        if (!publicVideo) throw new Error('The restore drill requires RAYL_FFMPEG_PATH')
        const db = new URL(fixtureDatabaseURL)
        const args = ['--format=custom', '--no-password', '--file', testInfo.outputPath('publication.dump')]
        if (fixtureConnection) {
          const target = new URL(db)
          target.password = ''
          target.pathname = '/' + encodeURIComponent(decodeURI(db.pathname.slice(1)))
          args.push('--dbname', target.href)
        }
        execFileSync('pg_dump', args, {
          env: { ...process.env, ...(fixtureConnection ? { PGHOSTADDR: '', PGSERVICE: '' } : {}),
            PGHOST: db.hostname.replace(/^\[|\]$/g, ''), PGPORT: db.port || '5432',
            PGDATABASE: decodeURIComponent(db.pathname.slice(1)), PGUSER: decodeURIComponent(db.username) || process.env.PGUSER,
            PGPASSWORD: decodeURIComponent(db.password) || process.env.PGPASSWORD },
        })
        const video = await anonymous.request.get(publicVideo)
        expect(video.status()).toBe(200)
        const otherPhoto = await anonymous.request.get(nextPhoto)
        expect(otherPhoto.status()).toBe(200)
        const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
        await writeFile(testInfo.outputPath('publication.json'), JSON.stringify({
          model, item: new URL(itemUrl).pathname, photos: [
            { path: url, hash: digest(bytes) }, { path: nextPhoto, hash: digest(await otherPhoto.body()) },
          ],
          video: { path: publicVideo, hash: digest(await video.body()) },
        }))
      }
      return url
    })

    await test.step('read anonymous totals and moderate a listing from the admin workspace', async () => {
      await administrator.getByRole('link', { name: 'Объявления', exact: true }).click()
      await administrator.getByRole('searchbox', { name: 'ID объявления' }).fill(listing.url.split('/').at(-1)!)
      await administrator.getByRole('button', { name: 'Найти' }).click()
      const card = administrator.getByRole('listitem').filter({ has: administrator.getByRole('heading', { name: model }) })
      await expect(card.getByText(/Просмотры [1-9].*Переходы 1/)).toBeVisible()
      await card.getByText('Заблокировать объявление', { exact: true }).click()
      await card.getByLabel('Причина решения').fill('DEMO Подтвердите сведения о товаре')
      await card.getByRole('button', { name: 'Подтвердить блокировку' }).click()
      await expect(card.getByText('Снять блокировку', { exact: true })).toBeVisible()
      await expect(card.getByText('DEMO Подтвердите сведения о товаре')).toBeVisible()
      expect((await anonymous.request.get(material)).status()).toBe(404)
      await seller.reload()
      await expect(seller.getByText('Публикация заблокирована администратором')).toBeVisible()
      await card.getByText('Снять блокировку', { exact: true }).click()
      await card.getByLabel('Причина решения').fill('DEMO Сведения подтверждены')
      await card.getByRole('button', { name: 'Подтвердить снятие блокировки' }).click()
      await expect(card.getByText('Заблокировать объявление', { exact: true })).toBeVisible()
      await expect(card.getByText('Скрыто', { exact: false })).toBeVisible()
      await seller.reload()
      await seller.getByRole('button', { name: 'Опубликовать', exact: true }).click()
      await expect(seller.getByRole('link', { name: 'Открыть в каталоге' })).toBeVisible()
    })

    await test.step('withdraw the listing and remove catalog, favorite and photo access', async () => {
      await seller.getByRole('button', { name: 'Снять с публикации' }).click()
      await expect(seller.getByRole('link', { name: 'Открыть в каталоге' })).toHaveCount(0)
      await anonymous.reload()
      await expect(anonymous.getByRole('heading', { name: 'Товар не найден' })).toBeVisible()
      expect((await anonymous.request.get(material)).status()).toBe(404)
      expect((await buyer.request.get(material)).status()).toBe(404)
      if (publicVideo) {
        expect((await anonymous.request.get(publicVideo)).status()).toBe(404)
        expect((await buyer.request.get(publicVideo, { headers: { Range: 'bytes=128-255' } })).status()).toBe(404)
      }
      await anonymous.goto('/' + query)
      await expect(anonymous.getByRole('heading', { name: 'Ничего не найдено' })).toBeVisible()
      await buyer.reload()
      await expect(buyer.getByRole('heading', { name: 'Пока ничего не сохранено' })).toBeVisible()
    })
    await test.step('suspend the buyer and revoke their session', async () => {
      await administrator.getByRole('link', { name: 'Пользователи', exact: true }).click()
      await administrator.getByRole('searchbox', { name: /@username/ }).fill(String(buyerId))
      await administrator.getByRole('button', { name: 'Найти' }).click()
      await administrator.getByText('Заблокировать аккаунт', { exact: true }).click()
      await administrator.getByLabel('Причина', { exact: true }).fill('DEMO Нарушение правил')
      await administrator.getByRole('button', { name: 'Подтвердить блокировку' }).click()
      await expect(administrator.getByRole('status').filter({ hasText: 'Аккаунт заблокирован' })).toBeVisible()
      expect((await buyer.request.get('/api/auth/session')).status()).toBe(401)
    })
  } finally {
    await Promise.all([seller, expert, buyer, administrator].map((page) => page.close()))
  }
})

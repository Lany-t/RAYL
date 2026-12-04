import { expect,test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { Campaign, UserRole } from '@rayl/shared'

test.use({baseURL:'http://127.0.0.1:4174'})
const userId='86908707-ac31-4a3e-ab3f-f001ce9bd2fb'
const sourceId='11aa7039-d48d-448d-bc6b-7f703391d31f'
const campaignId='5b5ba28d-2136-4580-8a4e-7f1285ed8564'
const csrfToken='b'.repeat(64)
async function session(page:Page,roles:UserRole[]) {
  await page.route('https://telegram.org/js/telegram-web-app.js*',(r) => r.abort())
  await page.route('**/api/auth/session',(r) => r.fulfill({json:{csrfToken,roles,user:{id:userId,telegramId:'47821',displayName:'QA'}}}))
  await page.route('**/api/favorites',(r) => r.fulfill({json:{items:[]}}))
}
test('founder changes the reporting window and reads funnel and retention figures',async ({page}) => {
  await session(page,['buyer','founder'])
  await page.route('**/api/internal/analytics?**',(r) => {
    const params=new URL(r.request().url()).searchParams
    return r.fulfill({json:{ from:params.get('from'),to:params.get('to'),since:'2025-01-01T00:00:00Z',environment:'test',
      audience:{total:12,new:4,active:9,returning:5,dau:3,wau:9,mau:12},
      catalog:{active:10,published:2,withdrawn:0,views:12,viewers:6,outbound:4,visitors:3,favorites:2,
        searches:8,emptySearches:3,perUser:12/9,conversion:.5},
      funnel:{opened:9,browsed:7,viewed:6,saved:2,clicked:3},retention:[{day:1,eligible:4,returned:2}],
      days:[],ranks:{products:[],brands:[],categories:[],sizes:[],unmetBrands:[],unmetCategories:[],
        filters:[{label:'Бренд',n:4}]},
    }})
  })
  await page.goto('/admin/analytics')
  await expect(page.getByRole('heading',{name:'Воронка покупателя'})).toBeVisible()
  await expect(page.getByText('50% · 2 из 4')).toBeVisible()
  await expect(page.getByText('Поиски по тексту',{exact:true}).locator('..')).toContainText('8')
  await expect(page.getByText('Поиски по тексту без результатов',{exact:true}).locator('..')).toContainText('3')
  await page.getByText('Использованные фильтры',{exact:true}).click()
  await expect(page.getByText('Бренд',{exact:true})).toBeVisible()
  await page.getByLabel('Период по UTC').selectOption('custom')
  await page.getByLabel('С',{exact:true}).fill('2025-08-01')
  const request=page.waitForRequest((r) => r.url().includes('/internal/analytics?from=2025-08-01&to=2025-08-05'))
  await page.getByLabel('По',{exact:true}).fill('2025-08-05')
  await request
  await expect(page.getByText('Зрители, перешедшие на тот же лот')).toBeVisible()
})

test('founder compares campaign costs and updates a campaign expense',async ({page}) => {
  await session(page,['buyer','founder'])
  const campaigns:Campaign[]=['Первый канал','Второй канал'].map((name,i) => ({
    id:i ? userId : campaignId,name,sourceId,placement:'Каталог каналов',launchedOn:'2026-01-01',comment:'',spendKopecks:12000,
    link:'https://t.me/fixture_bot?startapp=m_abcdefghABCDEFGH',active:3,acquired:4,eligible:4,returned:2,repeatVisitors:1,
    views:5,outbound:3,cac:3000,cpc:4000,
  }))
  await page.route('**/api/internal/marketing',(r) => r.fulfill({json:{campaigns,
    sources:[{id:sourceId,name:'Telegram'}],environment:'test',since:'2026-01-01T00:00:00Z'}}))
  await page.route('**/api/internal/marketing/campaigns/*/spend',(r) => {
    expect(r.request().headers()['x-csrf-token']).toBe(csrfToken)
    expect(r.request().postDataJSON()).toEqual({previous:12000,spendKopecks:15525})
    campaigns[0].spendKopecks=15525
    return r.fulfill({json:{id:campaignId}})
  })
  await page.goto('/admin/marketing')
  await page.getByRole('checkbox',{name:'Первый канал'}).check()
  await page.getByRole('checkbox',{name:'Второй канал'}).check()
  const table=page.getByRole('table',{name:'Сравнение кампаний'})
  await expect(table.getByRole('row',{name:/Цена привлечения/})).toContainText('30 ₽')
  await page.getByText('Первый канал · Telegram',{exact:true}).click()
  await page.getByLabel('Общая сумма расходов, ₽').first().fill('155.25')
  await page.getByRole('button',{name:'Обновить расходы'}).click()
  await expect(table.getByRole('row',{name:/Расход/})).toContainText('155,25 ₽')
})

test('direct marketing URL for admin does not fetch campaign data',async ({page}) => {
  await session(page,['buyer','admin'])
  let reads=0
  await page.route('**/api/internal/marketing',async (r) => { reads++; await r.abort() })
  await page.goto('/admin/marketing')
  await expect(page.getByRole('heading',{name:'Раздел недоступен'})).toBeVisible()
  expect(reads).toBe(0)
})

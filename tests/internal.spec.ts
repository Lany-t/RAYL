import { expect, test } from '@playwright/test'

test.use({ baseURL:'http://127.0.0.1:4174' })
const user={id:'608d2144-fb02-4562-9391-1eab5e5499c8',displayName:'Сотрудник DEMO',telegramId:'2400'}
const csrfToken='f'.repeat(64)

test.beforeEach(async ({context,page})=>{
  await context.route('https://telegram.org/js/telegram-web-app.js*',route=>route.abort())
  await page.route('**/api/favorites',route=>route.fulfill({json:{items:[]}}))
})

test('blocks a direct finance panel link for an ordinary administrator',async({page})=>{
  await page.route('**/api/auth/session',route=>route.fulfill({json:{user,csrfToken,roles:['buyer','admin']}}))
  let financeRequests=0
  await page.route('**/api/internal/finance**',route=>{ financeRequests++;return route.fulfill({status:403}) })
  await page.goto('/admin/finance')
  await expect(page.getByRole('heading',{name:'Раздел недоступен'})).toBeVisible()
  await expect(page.getByRole('link',{name:'Финансы'})).toHaveCount(0)
  expect(financeRequests).toBe(0)
})

test('shows finance on mobile and writes only after review',async({page})=>{
  await page.route('**/api/auth/session',route=>route.fulfill({json:{user,csrfToken,roles:['buyer','founder','finance']}}))
  let saved=0
  await page.route('**/api/internal/finance**',route=>{
    if (route.request().method()==='POST') {
      expect(route.request().headers()['x-csrf-token']).toBe(csrfToken)
      expect(route.request().postDataJSON()).toMatchObject({kind:'investment',amount:125000,category:'Капитал'})
      saved++
      return route.fulfill({json:{ok:true}})
    }
    return route.fulfill({json:{balance:0,monthly:0,advertising:0,infrastructure:0,runway:null,items:[],hasNext:false}})
  })
  await page.setViewportSize({width:375,height:812})
  await page.goto('/admin')
  await page.getByRole('link',{name:'Финансы',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Финансовый учёт'})).toBeVisible()
  await page.getByLabel('Категория').fill('Капитал')
  await page.getByLabel('Сумма, ₽').fill('1250')
  await page.getByLabel('Дата',{exact:true}).fill('2026-01-01')
  await page.getByRole('button',{name:'Проверить операцию'}).click()
  expect(saved).toBe(0)
  await page.getByRole('button',{name:/Подтвердить/}).click()
  await expect(page.getByText('Операция записана.')).toBeVisible()
  expect(saved).toBe(1)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(375)
})

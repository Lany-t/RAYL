import { randomInt,randomUUID } from 'node:crypto'
import { openDatabase,schema } from '@rayl/database'
import { eq,sql } from 'drizzle-orm'
import { afterAll,beforeAll,describe,expect,test } from 'vitest'
import { createApp } from '../src/app.js'
import { postgresSessionStore } from '../src/auth/postgres-store.js'
import { telegramVerifier } from '../src/auth/telegram.js'
import { recordEvent,recordLaunch,searchDetails } from '../src/insights/events.js'
import { analytics,dayMs,marketing } from '../src/insights/report.js'
import { systemMonitor } from '../src/internal/system.js'
import { botToken,signedData } from './telegram-data.js'

const url = process.env.RAYL_TEST_DATABASE_URL
const origin = 'https://rayl.test'
const telegramId = () => randomInt(1_000_000_000,2_000_000_000_000)
const token = 'm_abcdefghABCDEFGH'

test('campaign parameter participates in Telegram signature', () => {
  const now = new Date()
  const signed = signedData(Math.floor(+now/1000),telegramId(),undefined,token)
  expect(telegramVerifier(botToken)(signed,now)?.startParam).toBe(token)
  expect(telegramVerifier(botToken)(signed.replace(token,'m_0000000000000000'),now)).toBeNull()
})

test('records the presence of a search and retains valid filters without the search text', () => {
  expect(searchDetails({ page:1,limit:20,q:'synthetic search phrase',brand:'  СТОУН   Айленд ',size:'+7 999 555 2211' },true))
    .toEqual({ searched:true,brand:'стоун айленд',empty:true })
  expect(searchDetails({ page:1,limit:20,category:'shoes',size:'42' },false))
    .toEqual({ category:'shoes',size:'42',empty:false })
})

describe.skipIf(!url)('internal analytics and marketing on PostgreSQL', () => {
  let database: ReturnType<typeof openDatabase>
  beforeAll(() => { database=openDatabase(url!) })
  afterAll(async () => { await database?.close() })
  test('separates events, accounts, ordered funnel and eligible retention cohorts', async () => {
    // All numeric fixtures and their observation window are rolled back as a unit.
    const rollback = new Error('roll back numeric fixture')
    await expect(database.db.transaction(async (tx) => {
      const time = new Date(Date.now()-65*dayMs)
      time.setUTCHours(12,0,0,0)
      const at = (days: number,seconds=0) => new Date(+time+days*dayMs+seconds*1000)
      const day = (offset: number) => at(offset).toISOString().slice(0,10)
      await tx.execute(sql`UPDATE analytics_installation SET started_at=${at(-1).toISOString()}`)
      const baseline = await analytics(tx,day(0),day(31))
      const [a,b,staff,tester,owner] = await tx.insert(schema.users).values(
        ['A','B','Founder','Excluded','Seller'].map((name) => ({
          telegramId:BigInt(telegramId()),displayName:name,createdAt:name==='B' || name==='Seller' ? at(-2) : time,
        }))).returning({id:schema.users.id})
      await tx.insert(schema.userRoles).values({userId:staff.id,role:'founder'})
      await tx.execute(sql`UPDATE users SET analytics_test=true WHERE id=${tester.id}`)
      const [listing] = await tx.insert(schema.listings).values({ownerId:owner.id}).returning({id:schema.listings.id})
      const [demo] = await tx.insert(schema.listings).values({ownerId:owner.id}).returning({id:schema.listings.id})
      await tx.execute(sql`UPDATE listings SET analytics_demo=true WHERE id=${demo.id}`)
      const [source] = (await tx.execute<{id:string}>(sql`INSERT INTO marketing_sources(name) VALUES(${randomUUID()}) RETURNING id`)).rows
      const [c] = (await tx.execute<{id:string}>(sql`INSERT INTO marketing_campaigns(source_id,name,token,placement,launched_on,spend_kopecks)
        VALUES(${source.id},'Signed acquisition',${token},'Campaign fixture',${day(0)},9000) RETURNING id`)).rows
      await recordLaunch(tx,a.id,true,time,token)
      await recordLaunch(tx,b.id,false,time,token)
      await recordEvent(tx,a.id,{kind:'catalog',time:at(0,1),details:{searched:true,brand:'fixture',empty:true}})
      await recordEvent(tx,b.id,{kind:'outbound',listingId:listing.id,time:at(0,2)})
      const key=randomUUID()
      expect(await recordEvent(tx,a.id,{kind:'view',listingId:listing.id,time:at(0,3),key})).toBe(true)
      expect(await recordEvent(tx,a.id,{kind:'view',listingId:listing.id,time:at(0,4),key:randomUUID()})).toBe(false)
      expect(await recordEvent(tx,a.id,{kind:'view',listingId:listing.id,time:at(1),key})).toBe(false)
      await recordEvent(tx,a.id,{kind:'outbound',listingId:listing.id,time:at(0,5)})
      await recordEvent(tx,a.id,{kind:'view',listingId:listing.id,time:at(1)})
      await recordEvent(tx,b.id,{kind:'view',listingId:listing.id,time:at(0,6)})
      await recordEvent(tx,b.id,{kind:'catalog',time:at(0,7)})
      await recordEvent(tx,a.id,{kind:'favorite',listingId:listing.id,time:at(0,8)})
      await recordLaunch(tx,a.id,false,at(7))
      await recordLaunch(tx,a.id,false,at(30))
      for (const actor of [staff,tester,owner]) {
        expect(await recordEvent(tx,actor.id,{kind:'view',listingId:listing.id,time})).toBe(false)
      }
      expect(await recordEvent(tx,a.id,{kind:'view',listingId:demo.id,time})).toBe(false)
      const report=await analytics(tx,day(0),day(31))
      expect(report.audience.active-baseline.audience.active).toBe(2)
      expect(report.audience.returning-baseline.audience.returning).toBe(1)
      expect(report.catalog.views-baseline.catalog.views).toBe(3)
      expect(report.catalog.viewers-baseline.catalog.viewers).toBe(2)
      expect(report.catalog.outbound-baseline.catalog.outbound).toBe(2)
      expect(report.catalog.favorites-baseline.catalog.favorites).toBe(1)
      expect(report.catalog.conversion).toBe(0.5)
      expect(report.funnel).toEqual({opened:2,browsed:2,viewed:1,saved:1,clicked:1})
      expect(report.retention).toEqual([1,7,30].map((day) => ({day,eligible:1,returned:1})))
      expect(report.ranks.unmetBrands).toContainEqual({label:'fixture',n:1})
      const campaign=(await marketing(tx,'https://t.me/example_bot/app')).campaigns.find((entry) => entry.id===c.id)
      expect(campaign).toMatchObject({views:2,outbound:1,acquired:1,active:1,eligible:1,returned:1,
        repeatVisitors:1,cac:9000,cpc:9000,link:'https://t.me/example_bot/app?startapp='+token})
      throw rollback
    })).rejects.toBe(rollback)
  })

  test('counts legacy and new searches without reporting their text', async () => {
    const rollback = new Error('roll back search fixtures')
    await expect(database.db.transaction(async (tx) => {
      const time = new Date(Date.now() - 40 * dayMs)
      time.setUTCHours(12, 0, 0, 0)
      const day = time.toISOString().slice(0, 10)
      const baseline = await analytics(tx, day, day)
      const accounts = await tx.insert(schema.users).values(Array.from({ length: 4 }, () => ({
        telegramId: BigInt(telegramId()), displayName: 'Synthetic search fixture',
      }))).returning({ id: schema.users.id })
      const legacyText = 'synthetic legacy search phrase'
      for (const { id } of accounts.slice(0, 3)) {
        const details = JSON.stringify({ q: legacyText, brand: 'synthetic filter', empty: true })
        await tx.execute(sql`INSERT INTO analytics_events (user_id, kind, occurred_at, details)
          VALUES (${id}, 'catalog', ${time.toISOString()}, ${details}::jsonb)`)
      }
      const buyer = accounts[3]
      const text = 'synthetic new search phrase'
      const query = { page: 1, limit: 20, q: text, brand: 'synthetic filter', category: 'shoes' as const }
      expect(await recordEvent(tx, buyer.id, { kind: 'catalog', time, details: searchDetails(query, false) })).toBe(true)
      expect(await recordEvent(tx, buyer.id, { kind: 'catalog', time, details: searchDetails({ ...query, q: 'another phrase' }, false) })).toBe(false)
      const stored = (await tx.execute(sql`SELECT details FROM analytics_events WHERE user_id = ${buyer.id}`)).rows
      expect(stored).toEqual([{ details: { searched: true, brand: 'synthetic filter', category: 'shoes', empty: false } }])

      const report = await analytics(tx, day, day)
      expect(report.catalog.searches - baseline.catalog.searches).toBe(4)
      expect(report.catalog.emptySearches - baseline.catalog.emptySearches).toBe(3)
      expect(report.ranks.unmetBrands).toContainEqual({ label: 'synthetic filter', n: 3 })
      expect(report.ranks.filters).toContainEqual({ label: 'Категория', n: 1 + (baseline.ranks.filters.find(({ label }) => label === 'Категория')?.n ?? 0) })
      expect(report.ranks.queries).toEqual([])
      expect(report.ranks.emptyQueries).toEqual([])
      expect(JSON.stringify(report)).not.toContain(legacyText)
      expect(JSON.stringify(report)).not.toContain(text)
      throw rollback
    })).rejects.toBe(rollback)
  })

  test('requires current founder, Origin and CSRF on marketing commands and prevents lost spend changes', async () => {
    const db=database.db
    const app=createApp({db,monitor:systemMonitor(),store:postgresSessionStore(db),botToken,origin,telegramApp:'https://t.me/fixture_bot/app'})
    let actor: string | undefined
    try {
      const login=await app.inject({method:'POST',url:'/api/auth/telegram',headers:{origin},
        payload:{initData:signedData(Math.floor(Date.now()/1000),telegramId())}})
      expect(login.statusCode).toBe(201)
      actor=String(login.json().user.id)
      const headers={cookie:String(login.headers['set-cookie']).split(';')[0],origin,'x-csrf-token':login.json().csrfToken}
      const start='/api/internal/marketing'
      const day=new Date().toISOString().slice(0,10)
      const paths=[start,'/api/internal/analytics?from='+day+'&to='+day]
      const source={id:randomUUID(),name:'Synthetic '+randomUUID()}
      const campaign={id:randomUUID(),sourceId:source.id,name:'Test',placement:'Telegram',launchedOn:day,spendKopecks:10,comment:'Private'}
      const commands=[{method:'POST' as const,url:start+'/sources',payload:source},
        {method:'POST' as const,url:start+'/campaigns',payload:campaign},
        {method:'PUT' as const,url:start+'/campaigns/'+campaign.id+'/spend',payload:{previous:10,spendKopecks:20}}]
      for (const role of ['buyer','seller','expert','admin','moderator'] as const) {
        if(role!=='buyer') await db.insert(schema.userRoles).values({userId:actor,role})
        for (const url of paths) expect((await app.inject({url,headers})).statusCode).toBe(403)
        for (const command of commands) expect((await app.inject({...command,headers})).statusCode).toBe(403)
      }
      await db.insert(schema.userRoles).values({userId:actor,role:'founder'})
      for (const url of paths) expect((await app.inject({url,headers})).statusCode).toBe(200)
      for (const command of commands) {
        expect((await app.inject({...command,headers:{cookie:headers.cookie,origin}})).statusCode).toBe(403)
        expect((await app.inject({...command,headers:{...headers,origin:'https://other.test'}})).statusCode).toBe(403)
        expect((await app.inject({...command,headers})).statusCode).toBe(200)
        expect((await app.inject({...command,headers})).statusCode).toBe(200)
      }
      expect((await app.inject({...commands[2],headers,payload:{previous:10,spendKopecks:30}})).statusCode).toBe(409)
      const readCampaign = async () => (await app.inject({url:start,headers})).json().campaigns
        .find((c: {id:string}) => c.id===campaign.id)
      const campaignToken = new URL((await readCampaign()).link).searchParams.get('startapp')!
      async function launch(id: number,param?: string) {
        return app.inject({method:'POST',url:'/api/auth/telegram',headers:{origin},payload:{
          initData:signedData(Math.floor(Date.now()/1000),id,undefined,param),
        }})
      }
      const organicId=telegramId()
      expect((await launch(organicId)).statusCode).toBe(201)
      expect((await launch(organicId,campaignToken)).statusCode).toBe(201)
      expect((await launch(telegramId(),campaignToken)).statusCode).toBe(201)
      expect(await readCampaign()).toMatchObject({acquired:1,active:1,repeatVisitors:1})
      const history=await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.objectId,campaign.id))
      expect(history.map((e) => e.action).sort()).toEqual(['campaign_created','campaign_spend_updated'])
      await db.execute(sql`DELETE FROM user_roles WHERE user_id=${actor} AND role='founder'`)
      for (const url of paths) {
        expect((await app.inject({url})).statusCode).toBe(401)
        expect((await app.inject({url,headers})).statusCode).toBe(403)
      }
    } finally {
      if (actor) await db.delete(schema.userRoles).where(eq(schema.userRoles.userId,actor))
      await app.close()
    }
  })
})

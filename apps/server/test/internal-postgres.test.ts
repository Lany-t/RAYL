import { randomInt, randomUUID } from 'node:crypto'
import { openDatabase, schema } from '@rayl/database'
import { and, eq } from 'drizzle-orm'
import { expect, test } from 'vitest'
import { adminStore } from '../src/admin/store.js'
import { createApp } from '../src/app.js'
import { applicationsStore } from '../src/applications/store.js'
import { postgresSessionStore } from '../src/auth/postgres-store.js'
import { botToken, initialTime, signedData } from './telegram-data.js'

const url=process.env.RAYL_TEST_DATABASE_URL
const origin='https://rayl.test'
const { users,userRoles,listings,listingRevisions,checks }=schema
test.skipIf(!url)('enforces workspace permissions and preserves review history across transfers',async()=>{
  const {db,close}=openDatabase(url!)
  let administratorId: string | undefined
  const app=createApp({db,store:postgresSessionStore(db),botToken,origin,now:()=>new Date(initialTime),
    adminOptions:{admin:adminStore(db)},applicationsOptions:{applications:applicationsStore(db,new Set())}})
  async function login() {
    const response=await app.inject({method:'POST',url:'/api/auth/telegram',headers:{origin},
      payload:{initData:signedData(initialTime/1000,randomInt(1e12,1e14))}})
    expect(response.statusCode,response.body).toBe(201)
    const {user,csrfToken}=response.json()
    return {id:user.id as string,headers:{origin,cookie:String(response.headers['set-cookie']).split(';')[0],'x-csrf-token':String(csrfToken)}}
  }
  try {
    const [admin,founder,seller,previous,next,moderator]=await Promise.all(Array.from({length:6},login))
    administratorId=admin.id
    await db.insert(userRoles).values([{userId:admin.id,role:'admin'},{userId:founder.id,role:'founder'},
      {userId:seller.id,role:'seller'},{userId:previous.id,role:'expert'},{userId:next.id,role:'expert'},
      {userId:moderator.id,role:'moderator'}])
    expect((await app.inject('/api/health')).json()).toEqual({ok:true})
    for(const path of ['overview','audit','system','sellers','reviews','finance','reference']) {
      expect((await app.inject('/api/internal/'+path)).statusCode).toBe(401)
      expect((await app.inject({url:'/api/internal/'+path,headers:seller.headers})).statusCode).toBe(403)
    }
    const get=(path:string,headers:typeof founder.headers)=>app.inject({url:'/api/internal/'+path,headers})
    const finance='/api/internal/finance'
    expect((await get('audit',admin.headers)).statusCode).toBe(403)
    expect((await get('finance',admin.headers)).statusCode).toBe(403)
    expect((await get('finance',founder.headers)).statusCode).toBe(403)
    const crm='/api/internal/sellers/'+seller.id
    const contact={version:0,status:'onboarding',note:'Внутренняя заметка',manager:admin.id}
    expect((await app.inject({method:'PUT',url:crm,headers:seller.headers,payload:contact})).statusCode).toBe(403)
    expect((await app.inject({method:'PUT',url:crm,headers:admin.headers,payload:contact})).statusCode).toBe(200)
    const saved=await get('sellers?q='+seller.id,admin.headers)
    expect(saved.statusCode,saved.body).toBe(200)
    expect(saved.json().items).toMatchObject([{id:seller.id,note:contact.note,version:1}])
    expect((await app.inject({method:'PUT',url:crm,headers:admin.headers,payload:contact})).statusCode).toBe(409)
    const denied=await app.inject({method:'PUT',url:'/api/admin/users/'+admin.id+'/roles',headers:admin.headers,payload:{role:'founder',enabled:true}})
    expect(denied.statusCode).toBe(400)
    expect((await app.inject({url:'/api/admin/listings',headers:moderator.headers})).statusCode).toBe(200)
    expect((await app.inject({url:'/api/admin/users?q=synthetic',headers:moderator.headers})).statusCode).toBe(403)
    await db.insert(userRoles).values({userId:founder.id,role:'finance'})
    const summary=await get('finance',founder.headers)
    expect(summary.statusCode,summary.body).toBe(200)
    const entry={id:randomUUID(),kind:'investment',category:'Капитал',amount:12345,day:'2026-01-01',comment:'Проверка'}
    const book=(headers:typeof founder.headers)=>app.inject({method:'POST',url:finance,headers,payload:entry})
    expect((await book({...founder.headers,'x-csrf-token':'0'.repeat(64)})).statusCode).toBe(403)
    expect((await book(founder.headers)).statusCode).toBe(200)
    expect((await book(founder.headers)).statusCode).toBe(200)
    const updated=await get('finance',founder.headers)
    expect(updated.json().balance).toBe(summary.json().balance+12345)
    expect(updated.json().items.filter((i:{id:string})=>i.id===entry.id)).toHaveLength(1)
    await db.delete(userRoles).where(and(eq(userRoles.userId,founder.id),eq(userRoles.role,'founder')))
    expect((await get('finance',founder.headers)).statusCode).toBe(403)
    expect((await get('audit',founder.headers)).statusCode).toBe(403)

    const id=randomUUID(), revision=randomUUID()
    await db.insert(listings).values({ id,ownerId:seller.id })
    await db.insert(listingRevisions).values({ id:revision,listingId:id,revisionNumber:1,status:'in_review' })
    await db.update(listings).set({workingRevisionId:revision}).where(eq(listings.id,id))
    await db.insert(checks).values({revisionId:revision,expertId:previous.id,method:'photo',checklistVersion:'test'})
    const path='/api/internal/reviews/'+revision
    const command=(headers:typeof admin.headers,kind:string,version:number,recipient:string|null)=>app.inject({
      method:'POST',url:path,headers,payload:{kind,version,next:recipient,note:'Передача тестовой ревизии'}})
    expect((await command(previous.headers,'release',0,null)).statusCode).toBe(403)
    expect((await command(previous.headers,'transfer',0,seller.id)).statusCode).toBe(400)
    const handoff=await command(previous.headers,'second',0,next.id)
    expect(handoff.statusCode,handoff.body).toBe(200)
    expect((await app.inject({url:'/api/reviews/'+revision,headers:previous.headers})).statusCode).toBe(404)
    expect((await app.inject({url:'/api/reviews/'+revision,headers:next.headers})).statusCode).toBe(200)
    expect((await get('reviews/'+revision+'/notes',previous.headers)).statusCode).toBe(403)
    expect((await get('reviews/'+revision+'/notes',next.headers)).json()).toMatchObject([{kind:'second',note:'Передача тестовой ревизии'}])
    const released=await command(admin.headers,'release',1,null)
    expect(released.statusCode,released.body).toBe(200)
    expect((await app.inject({url:'/api/reviews/'+revision,headers:next.headers})).statusCode).toBe(404)
    const claim=await app.inject({method:'POST',url:'/api/reviews/'+revision+'/claim',headers:previous.headers,payload:{version:2}})
    expect(claim.statusCode,claim.body).toBe(200)
    const board=await get('reviews',admin.headers)
    expect(board.statusCode,board.body).toBe(200)
    expect(board.json().items).toContainEqual(expect.objectContaining({id:revision,expert:previous.id}))
    expect((await get('sellers',admin.headers)).statusCode).toBe(200)
  } finally {
    if(administratorId) await db.delete(userRoles).where(and(eq(userRoles.userId,administratorId),eq(userRoles.role,'admin')))
    await app.close()
    await close()
  }
})

test.skipIf(!url)('searches every stored user field and paginates exact matches first',async()=>{
  const {db,close}=openDatabase(url!)
  let administratorId: string | undefined
  try {
    const suffix=randomUUID().slice(0,8)
    const telegramId=BigInt(randomInt(1e12,1e14))
    const [first]=await db.insert(users).values({telegramId,telegramUsername:'rayl_'+suffix,displayName:'Светлана  Ёлкина Бета'+suffix,
      telegramFirstName:'Элеонора'+suffix,telegramLastName:'Фамилия'+suffix,publicDisplayName:'Salon '+suffix}).returning()
    administratorId=first.id
    await db.insert(userRoles).values({userId:first.id,role:'admin'})
    await db.insert(users).values(Array.from({length:21},(_,i)=>({telegramId:telegramId+BigInt(i+1),displayName:suffix+' результат '+i})))
    const admin=adminStore(db)
    const search=(query:string,page?:number)=>admin.searchUsers(first.id,query,page)
    for (const q of [first.id,first.id.slice(0,8),String(telegramId),String(telegramId).slice(2),suffix+' результат',
      '@RAYL_'+suffix,'rayl_'+suffix,'сВЕТЛАНА    ёЛКИНА','фАМИЛИЯ'+suffix,'ЭЛЕОНОРА'+suffix,'SALON '+suffix]) {
      const result=await search(q)
      if (!q.endsWith(' результат')) expect(result.items.some(i=>i.id===first.id),q).toBe(true)
      expect(result.items[0]).not.toHaveProperty('telegramLastName')
    }
    const a=await search(suffix), b=await search(suffix,2)
    expect(a.items).toHaveLength(20)
    expect(a.hasNext).toBe(true)
    expect(b.items).toHaveLength(2)
    expect(b.hasNext).toBe(false)
    expect(new Set([...a.items,...b.items].map(i=>i.id)).size).toBe(22)
    await db.update(users).set({publicDisplayName:suffix}).where(eq(users.id,first.id))
    expect((await search(suffix)).items[0]?.id).toBe(first.id)
    expect((await search("%' OR '1'='1")).items).toEqual([])
  } finally {
    if(administratorId) await db.delete(userRoles).where(and(eq(userRoles.userId,administratorId),eq(userRoles.role,'admin')))
    await close()
  }
})

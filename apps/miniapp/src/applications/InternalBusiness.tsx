import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { auditPage, financeInput, financeReport, receipt, sellerRows, sellerStatus, systemReport } from '@rayl/shared'
import { mutateJson, mutationError, useAction, useResource } from '../api'
import { RequestState } from '../components/RequestState'

const statuses = { prospect:'Потенциальный', onboarding:'Подключается', active:'Активен', inactive:'Временно неактивен', ended:'Сотрудничество завершено' }
const kinds = { investment:'Вложение', income:'Доход', expense:'Расход' }
const money = (v:number)=>new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB'}).format(v/100)
export const dateLabel = (v:string|null)=> v ? new Date(v).toLocaleString('ru-RU', { timeZone:'Europe/Moscow' }) : 'Нет данных'
export function Pages({page,next,go}:{page:number;next:boolean;go:(p:number)=>void}) {
  if(page===1 && !next) return null
  return <nav className="admin-tabs" aria-label="Страницы"><button disabled={page===1} onClick={()=>go(page-1)}>Назад</button>
    <span>{page}</span><button disabled={!next} onClick={()=>go(page+1)}>Далее</button></nav>
}
export function Metrics({items}:{items:[string,string|number][]}) {
  return <dl className="internal-metrics">{items.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
}
function Contact({seller,managers,csrf,reload}:{seller:ReturnType<typeof sellerRows.parse>['items'][number];managers:ReturnType<typeof sellerRows.parse>['managers'];csrf:string;reload:()=>void}) {
  const action=useAction()
  return <details className="internal-card"><summary><strong>{seller.name}</strong> · {statuses[seller.status]}</summary>
    <Link to={'/sellers/'+seller.id}>Публичный профиль</Link>
    <Metrics items={[[ 'Регистрация',dateLabel(seller.registered)],['Подключение',dateLabel(seller.connected)],['Последняя активность',dateLabel(seller.activeAt)],
      ['Активные объявления',seller.active],['На проверке',seller.pending],['Одобрены',seller.approved],['Отклонены',seller.rejected],
      ['Просмотры',seller.views],['Уникальные переходы',seller.outbound],['Жалобы',seller.complaints]]}/>
    <form className="application-form" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget)
      void action.run(async()=>{await mutateJson('/api/internal/sellers/'+seller.id,receipt,csrf,'PUT',{version:seller.version,
        status:f.get('status'),note:f.get('note'),manager:f.get('manager')||null});reload()})}}>
      <label>Статус<select name="status" defaultValue={seller.status}>{sellerStatus.options.map(v=><option key={v} value={v}>{statuses[v]}</option>)}</select></label>
      <label>Ответственный<select name="manager" defaultValue={seller.manager??''}><option value="">Не назначен</option>{managers.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
      <label>Внутренняя заметка<textarea name="note" maxLength={2000} defaultValue={seller.note}/></label>
      <button disabled={action.pending}>Сохранить</button>{!!action.error && <p role="alert">{mutationError(action.error)}</p>}
    </form></details>
}
export function SellerPanel({csrfToken}:{csrfToken:string}) {
  const [filter,setFilter]=useState(''),[page,go]=useState(1)
  const data=useResource('/api/internal/sellers?page='+page+'&'+filter,sellerRows)
  const create=useAction()
  const [added,setAdded]=useState(false)
  return <section><h2>Продавцы</h2><form className="application-form internal-filters" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget)
    const p=new URLSearchParams({q:String(f.get('q')),sort:String(f.get('sort'))});if(f.get('status'))p.set('status',String(f.get('status')));go(1);setFilter(p.toString())}}>
    <label>Имя продавца<input name="q" type="search" maxLength={100}/></label>
    <label>Статус<select name="status"><option value="">Все</option>{sellerStatus.options.map(v=><option key={v} value={v}>{statuses[v]}</option>)}</select></label>
    <label>Порядок<select name="sort"><option value="activity">По активности</option><option value="name">По имени</option><option value="listings">По объявлениям</option></select></label><button>Применить</button></form>
    <details className="internal-card"><summary>Добавить контакт</summary>
      <form className="application-form" onSubmit={event=>{
        event.preventDefault()
        const form=event.currentTarget, fields=new FormData(form)
        void create.run(async()=>{
          setAdded(false)
          const id=encodeURIComponent(String(fields.get('id')).trim())
          await mutateJson('/api/internal/sellers/'+id,receipt,csrfToken,'PUT',{
            version:0,status:'prospect',note:fields.get('note'),manager:null,
          })
          form.reset()
          setAdded(true)
          data.retry()
        })
      }}>
        <label>ID пользователя в RAYL<input name="id" required maxLength={36}/></label>
        <label>Внутренняя заметка<textarea name="note" maxLength={2000}/></label>
        <button disabled={create.pending}>Добавить</button>
        {!!create.error && <p role="alert">{mutationError(create.error)}</p>}
        {added && <p role="status">Контакт добавлен.</p>}
      </form>
    </details>
    {!data.data ? <RequestState {...data}/> : <>{!data.data.items.length && <p>Продавцы не найдены.</p>}
    {data.data.items.map(s=><Contact key={s.id+':'+s.version} seller={s} csrf={csrfToken} managers={data.data!.managers} reload={data.retry}/>)}
    <Pages page={page} go={go} next={data.data.hasNext}/></>}</section>
}
export function FinancePanel({csrfToken}:{csrfToken:string}) {
  const [page,go]=useState(1), data=useResource('/api/internal/finance?page='+page,financeReport), action=useAction()
  const key=useRef(crypto.randomUUID()),[confirm,setConfirm]=useState<ReturnType<typeof financeInput.parse>|null>(null)
  const form=useRef<HTMLFormElement>(null)
  const [saved,setSaved]=useState(false)
  return <section><h2>Финансовый учёт</h2>{data.data ? <><Metrics items={[
    ['Остаток',money(data.data.balance)],['Расходы за месяц',money(data.data.monthly)],['Реклама за всё время',money(data.data.advertising)],['Инфраструктура за всё время',money(data.data.infrastructure)],
    ['Запас бюджета',data.data.runway===null?'Нет данных':data.data.runway.toFixed(1)+' мес.']]}/>
    <p>Запас рассчитан по расходам за последние 30 дней. Суммы кампаний включены в рекламу по дате запуска.</p>
    {data.data.months.length>0 && <details className="internal-card"><summary>Расходы по месяцам</summary>
      <dl className="internal-metrics">{data.data.months.map(m=><div key={m.month}>
        <dt>{new Intl.DateTimeFormat('ru-RU',{month:'long',year:'numeric',timeZone:'Europe/Moscow'}).format(new Date(m.month))}</dt>
        <dd>{money(m.expenses)}</dd>
      </div>)}</dl>
    </details>}</> : <RequestState {...data}/>}
    <form ref={form} className="application-form" onChange={()=>{setConfirm(null);setSaved(false);key.current=crypto.randomUUID()}} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget)
      if(!confirm){const parsed=financeInput.safeParse({id:key.current,kind:f.get('kind'),category:f.get('category'),day:f.get('day'),amount:Math.round(Number(f.get('rub'))*100),comment:f.get('comment')})
        if(parsed.success)setConfirm(parsed.data);return}
      void action.run(async()=>{await mutateJson('/api/internal/finance',receipt,csrfToken,'POST',confirm);form.current?.reset();setConfirm(null);key.current=crypto.randomUUID();setSaved(true);go(1);data.retry()})}}>
      <fieldset disabled={action.pending}><legend>Новая операция</legend><label>Тип<select name="kind">{Object.entries(kinds).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label>Категория<input name="category" list="expense-categories" maxLength={80} required/></label>
      <datalist id="expense-categories">{['Инфраструктура','Реклама','Операционные расходы','Капитал'].map(v=><option key={v}>{v}</option>)}</datalist>
      <label>Сумма, ₽<input name="rub" type="number" min="0.01" max="1000000000" step="0.01" required/></label>
      <label>Дата<input name="day" type="date" max={new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date())} required/></label>
      <label>Комментарий<textarea name="comment" maxLength={1000}/></label>
      <button>{confirm?'Подтвердить · '+money(confirm.amount):'Проверить операцию'}</button></fieldset>
      {!!action.error && <p role="alert">{mutationError(action.error)}</p>}{saved && <p role="status">Операция записана.</p>}</form>
    {data.data && <><h3>История операций</h3>{data.data.items.length===0 && <p>Операций пока нет.</p>}
      <ul className="application-list">{data.data.items.map(i=><li key={i.kind+i.id}><b>{money(i.amount)}</b> · {kinds[i.kind as keyof typeof kinds]} · {i.category}<p>{i.day} {i.comment}</p></li>)}</ul>
      <Pages page={page} go={go} next={data.data.hasNext}/></>}</section>
}
export function AuditPanel() {
  const [page,go]=useState(1), data=useResource('/api/internal/audit?page='+page,auditPage)
  return <section><h2>Журнал действий</h2>{data.data?<>{!data.data.items.length && <p>Действий пока нет.</p>}
  <ul className="application-list">{data.data.items.map(a=><li key={a.id}><b>{a.action}</b><p>{a.actor??'Сервер'} · {dateLabel(a.date)}</p><small>{a.object} · {a.target}</small></li>)}</ul>
  <Pages page={page} go={go} next={data.data.hasNext}/></>:<RequestState {...data}/>}</section>
}
export function SystemPanel() {
  const data=useResource('/api/internal/system',systemReport), s=data.data
  const status=(v:boolean|null)=>v===null?'Не проверено':v?'Доступен':'Недоступен'
  return <section><h2>Состояние системы</h2>{!s?<RequestState {...data}/>:<>
  {(!s.backup || Date.now()-Date.parse(s.backup)>36*3600000) && <p role="alert">Нет подтверждения резервной копии за последние 36 часов.</p>}
  {(s.media===false || s.bot===false || (s.disk??0)>=90) && <p role="alert">Проверьте доступность сервисов и свободное место.</p>}
  <Metrics items={[[ 'API','Доступен'],['PostgreSQL',status(s.database)],['Хранилище медиа',status(s.media)],['Bot API · getMe',status(s.bot)],['CPU процесса',s.cpu===null?'Нет данных':s.cpu+'%'],['Память процесса',Math.round(s.rss/1048576)+' МБ'],['Диск приложения',s.disk===null?'Нет данных':s.disk+'%'],['Ошибки 5xx с запуска',s.errors],['Запуск процесса',dateLabel(s.started)],['Последняя копия БД',dateLabel(s.backup)],['Проверка восстановления',dateLabel(s.restored)],['Версия',s.version??'Нет данных'],['Обновление',dateLabel(s.deployed)]]}/><button onClick={data.retry}>Обновить</button></>}</section>
}

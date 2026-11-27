import { useState } from 'react'
import type { FormEvent } from 'react'
import { catalogIdSchema, insightsSchema, marketingSchema } from '@rayl/shared'
import type { Campaign, Insights } from '@rayl/shared'
import { mutateJson, mutationError, useAction, useResource } from '../api'
import { RequestState } from '../components/RequestState'
import './insights.css'

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const money = (kopecks: number | null) => kopecks === null ? 'Нет данных' : number.format(kopecks/100)+' ₽'
const percent = (part: number, total: number) => total ? number.format(100*part/total)+'%' : 'Нет данных'
const date = (offset = 0) => new Date(Date.now()+offset*86_400_000).toISOString().slice(0,10)
const labels: Record<string,string> = { clothing:'Одежда',shoes:'Обувь',accessories:'Аксессуары' }

function Coverage({ environment,since }: {environment: string; since: string}) {
  return <p className="application-hint">{environment==='production' ? 'Боевая база' : 'Тестовая база'} · События доступны с {since.slice(0,10)} UTC.</p>
}

function Stats({ items }: {items: [string,number|string][]}) {
  return <dl className="insight-stats">{items.map(([name,n]) => <div key={name}><dt>{name}</dt>
    <dd>{typeof n==='number' ? number.format(n) : n}</dd></div>)}</dl>
}

function AnalyticsResults({ report: r }: {report: Insights}) {
  const a = r.audience, c = r.catalog, f = r.funnel
  const since = r.since.slice(0,10)
  const available = r.to >= since
  const value = (n: number|string) => available ? n : 'Нет данных'
  const rolling = (n: number, d: number) => Date.parse(r.to)-Date.parse(since) >= (d-1)*86_400_000 ? n : 'Неполное окно'
  const ranks: [keyof Insights['ranks'],string][] = [['products','Товары'],['brands','Бренды'],['categories','Категории'],['sizes','Размеры'],
    ['queries','Поисковые запросы'],['emptyQueries','Поиск без результатов'],['unmetBrands','Запрошенные бренды без результатов'],
    ['unmetCategories','Запрошенные категории без результатов'],['filters','Использованные фильтры']]
  const stages: [string,number,number][] = [['Открыли приложение',f.opened,f.opened],['Посмотрели каталог',f.browsed,f.opened],
    ['Открыли карточку',f.viewed,f.browsed],['Сохранили вещь · по желанию',f.saved,f.viewed],['Перешли на внешний лот',f.clicked,f.viewed]]
  const max = Math.max(1,...r.days.map((d) => d.n))
  return <>
    <Coverage {...r} />
    {r.from < since && <p className="application-hint">Часть периода предшествует доступной истории событий.</p>}
    <h2>Аудитория</h2>
    <Stats items={ [['Зарегистрированы к концу периода',a.total],['Новые регистрации',a.new],['Активные за период',value(a.active)],
      ['Вернувшиеся из прошлых периодов',value(a.returning)],['DAU',rolling(a.dau,1)],['WAU',rolling(a.wau,7)],['MAU',rolling(a.mau,30)],
      ['Открытий карточек на активного',value(c.perUser === null ? 'Нет данных' : number.format(c.perUser))]] } />
    <h3>Активные пользователи по дням</h3>
    {r.days.length && r.days.some((d) => d.n>0) ? <>
      <div className="insight-trend" aria-hidden="true">{r.days.map((d) => <span key={d.day} title={d.day+' · '+d.n}
        style={{ height:(d.n/max*100)+'%' }} />)}</div>
      <p className="insight-axis"><span>{r.days[0].day}</span><span>Максимум {max}</span><span>{r.days.at(-1)?.day}</span></p>
      <details><summary>Значения по дням</summary><dl className="insight-days">{r.days.map((d) => <div key={d.day}>
        <dt>{d.day}</dt><dd>{d.n}</dd></div>)}</dl></details>
    </> : <p>Нет наблюдений за выбранный период.</p>}
    <h3>Возвращаемость по дню регистрации</h3>
    <Stats items={r.retention.map((d) => ['D'+d.day,percent(d.returned,d.eligible)+(d.eligible ? ' · '+d.returned+' из '+d.eligible : '')])} />
    <h2>Каталог</h2>
    <Stats items={ [['Активные объявления сейчас',c.active],['Опубликованы за период',c.published],['Сняты за период',c.withdrawn],
      ['Открытия карточек',value(c.views)],['Уникальные зрители',value(c.viewers)],['Переходы на внешний лот',value(c.outbound)],
      ['Уникальные посетители внешних лотов',value(c.visitors)],['Добавления в избранное',value(c.favorites)],
      ['Зрители, перешедшие на тот же лот',c.conversion===null ? 'Нет данных' : percent(c.conversion,1)]] } />
    <h2>Воронка покупателя</h2>
    <p className="application-hint">Доля от предыдущего шага. Для избранного и внешнего перехода база — зрители карточки. Завершение сделки на внешней площадке неизвестно.</p>
    <ol className="insight-funnel">{stages.map(([name,n,base],i) => <li key={name}>
      <span>{name}</span><strong>{value(n)}{i>0 && base>0 && ' · '+percent(n,base)}</strong>
      <progress value={n} max={Math.max(1,f.opened)} aria-label={name} /></li>)}</ol>
    <h2>Спрос</h2>
    <p className="application-hint">Топ-10 за период. Поисковая фраза появляется после запросов трёх разных пользователей.</p>
    {ranks.map(([key,name]) => <details key={key}><summary>{name}</summary>
      {r.ranks[key].length ? <dl className="insight-days">{r.ranks[key].map((v,i) =>
        <div key={i}><dt>{labels[v.label] ?? v.label}</dt><dd>{v.n}</dd></div>)}</dl> : <p>Нет данных.</p>}</details>)}
  </>
}

export function AnalyticsPanel({ csrfToken }: {csrfToken:string}) {
  const [period,setPeriod] = useState('7')
  const [range,setRange] = useState({ from: date(-6),to: date() })
  const valid = !!range.from && !!range.to && range.from<=range.to && range.to<=date()
  const report = useResource(valid ? '/api/internal/analytics?'+new URLSearchParams(range) : null,insightsSchema,undefined,csrfToken)
  return <section className="insight-panel"><h2>Аналитика проекта</h2>
    <div className="application-form"><label>Период по UTC<select value={period} onChange={(e) => {
      const v = e.target.value
      setPeriod(v)
      if (v!=='custom') setRange(v==='yesterday' ? {from:date(-1),to:date(-1)} : {from:date(1-Number(v)),to:date()})
    }}>{[['1','Сегодня'],['yesterday','Вчера'],['7','7 дней'],['30','30 дней'],['90','90 дней'],['custom','Свой диапазон']].map(([v,label]) =>
      <option value={v} key={v}>{label}</option>)}</select></label>
    {period==='custom' && <div className="insight-range">{(['from','to'] as const).map((key) => <label key={key}>
      {key==='from' ? 'С' : 'По'}<input type="date" max={date()} value={range[key]} onChange={(e) => setRange({...range,[key]:e.target.value})}/></label>)}</div>}</div>
    {!valid ? <p>Проверьте даты периода.</p> : report.data ? <AnalyticsResults report={report.data} /> : <RequestState {...report} />}
  </section>
}

const names: [keyof Campaign,string][] = [['acquired','Впервые привлечены'],['active','Активные из привлечённых'],
  ['repeatVisitors','Повторные посетители по ссылке'],['views','Открытия карточек'],['outbound','Внешние переходы'],
  ['spendKopecks','Расход'],['cac','Цена привлечения'],['cpc','Цена перехода'],['returned','Возвращаемость']]
function campaignMetric(c: Campaign,key: keyof Campaign) {
  if (key==='returned') return percent(c.returned,c.eligible)
  if (key==='cac' || key==='cpc' || key==='spendKopecks') return money(c[key])
  return String(c[key])
}

const campaignRoot = '/api/internal/marketing'
function readMoney(form: FormData, key: string) {
  const value = String(form.get(key) ?? '').trim().replace(',','.')
  if (!/^\d{1,11}(\.\d{1,2})?$/.test(value)) throw new Error('amount')
  const [whole,fraction=''] = value.split('.')
  return Number(whole)*100+Number(fraction.padEnd(2,'0'))
}
function CampaignDetails({ c,source,csrf,reload }: {c:Campaign;source:string;csrf:string;reload:()=>void}) {
  const action = useAction()
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    void action.run(async () => {
      await mutateJson(campaignRoot+'/campaigns/'+c.id+'/spend',catalogIdSchema,csrf,'PUT',
        { previous:c.spendKopecks,spendKopecks:readMoney(form,'amount') })
      reload()
    })
  }
  return <details><summary>{c.name} · {source}</summary><p>{c.placement} · {c.launchedOn}</p>
    {c.link ? <label className="application-form">Ссылка для размещения<input readOnly value={c.link} onFocus={(e) => e.currentTarget.select()} /></label>
      : <p>Для генерации ссылок требуется адрес Telegram Mini App в настройках сервера.</p>}
    {c.comment && <p>{c.comment}</p>}
    <Stats items={names.map(([key,label]) => [label,campaignMetric(c,key)])} />
    <form className="application-form" onSubmit={save}><label>Общая сумма расходов, ₽
      <input type="number" name="amount" min="0" max="10000000000" step=".01" required defaultValue={c.spendKopecks/100} /></label>
      <button className="action-button" disabled={action.pending}>Обновить расходы</button>
      {!!action.error && <p role="alert">{mutationError(action.error)}</p>}</form></details>
}

export function MarketingPanel({ csrfToken }: {csrfToken:string}) {
  const report = useResource(campaignRoot,marketingSchema,undefined,csrfToken)
  const action = useAction()
  const [message,setMessage] = useState('')
  const [selection,setSelection] = useState<string[]>([])
  function save(event: FormEvent<HTMLFormElement>, kind: 'sources'|'campaigns') {
    event.preventDefault()
    const element = event.currentTarget
    const form = new FormData(element)
    // Persist the request ID across retries; clear after the server acknowledges the mutation.
    const id = element.dataset.requestId ??= crypto.randomUUID()
    setMessage('')
    void action.run(async () => {
      const fields = Object.fromEntries(form)
      await mutateJson(campaignRoot+'/'+kind,catalogIdSchema,csrfToken,'POST',kind==='sources' ? {id,name:fields.name}
        : {id,name:fields.name,sourceId:fields.sourceId,placement:fields.placement,launchedOn:fields.launchedOn,
          comment:fields.comment,spendKopecks:readMoney(form,'amount')})
      delete element.dataset.requestId
      element.reset()
      setMessage(kind==='sources' ? 'Источник добавлен.' : 'Кампания создана.')
      report.retry()
    })
  }
  if (!report.data) return <RequestState {...report} />
  const { sources,campaigns } = report.data
  const chosen = campaigns.filter((c) => selection.includes(c.id))
  return <section className="insight-panel"><h2>Маркетинг</h2><Coverage {...report.data}/>
    <p className="application-hint">Привлечение и расходы показаны за всю кампанию. Активность и возвраты — за доступную историю событий.</p>
    <details><summary>Добавить источник трафика</summary><form className="application-form" onSubmit={(e) => save(e,'sources')}>
      <label>Название источника<input name="name" maxLength={100} required /></label>
      <button className="action-button" disabled={action.pending}>Добавить источник</button></form></details>
    {sources.length>0 && <details><summary>Создать рекламную кампанию</summary>
      <form className="application-form" onSubmit={(e) => save(e,'campaigns')}>
        <label>Название кампании<input name="name" maxLength={120} required /></label>
        <label>Источник трафика<select name="sourceId">{sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>Площадка или блогер<input name="placement" required maxLength={120} /></label>
        <label>Дата запуска<input type="date" name="launchedOn" required defaultValue={date()} /></label>
        <label>Расходы, ₽<input type="number" name="amount" min="0" max="10000000000" step=".01" required defaultValue="0" /></label>
        <label>Внутренний комментарий<textarea name="comment" maxLength={2000}/></label>
        <button className="action-button" disabled={action.pending}>Создать кампанию</button></form></details>}
    {message && <p role="status">{message}</p>}{!!action.error && <p role="alert">{mutationError(action.error)}</p>}
    <h3>Кампании</h3>{!campaigns.length && <p>Кампаний пока нет.</p>}
    {campaigns.map((c) => <CampaignDetails key={c.id+':'+c.spendKopecks} c={c} source={sources.find((s) => s.id===c.sourceId)?.name ?? ''}
      csrf={csrfToken} reload={report.retry}/>)}
    {campaigns.length>1 && <><h3>Сравнение кампаний</h3><div className="insight-select">{campaigns.map((c) =>
      <label key={c.id}><input type="checkbox" checked={selection.includes(c.id)} onChange={(e) =>
        setSelection(e.target.checked ? [...selection,c.id] : selection.filter((id) => id!==c.id))}/>{c.name}</label>)}</div>
    {chosen.length>=2 ? <div className="insight-table"><table><caption className="sr-only">Сравнение кампаний</caption>
      <thead><tr><th>Показатель</th>{chosen.map((c) => <th key={c.id}>{c.name}</th>)}</tr></thead><tbody>{names.map(([key,label]) =>
        <tr key={key}><th scope="row">{label}</th>{chosen.map((c) => <td key={c.id}>{campaignMetric(c,key)}</td>)}</tr>)}</tbody>
      </table></div> : <p>Выберите две кампании для сравнения.</p>}</>}
  </section>
}

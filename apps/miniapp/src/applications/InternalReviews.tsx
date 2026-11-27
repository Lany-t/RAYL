import { useState } from 'react'
import { Link } from 'react-router-dom'
import { receipt, references, reviewBoard, reviewHistory, type UserRole } from '@rayl/shared'
import { mutateJson, mutationError, useAction, useResource } from '../api'
import { RequestState } from '../components/RequestState'
import { dateLabel, Metrics, Pages } from './InternalBusiness'

const statuses = { submitted:'В очереди', in_review:'На проверке', approved:'Одобрено', rejected:'Отклонено', changes_requested:'Запрошены материалы' }
const commands = { comment:'Комментарий', transfer:'Передача', second:'Дополнительная проверка', release:'Возврат в очередь' }

function ReviewNotes({id,version,csrf,canReturn,experts,reload,editable}:{id:string;version:number;csrf:string;canReturn:boolean;
  experts:{id:string;name:string}[];reload:()=>void;editable:boolean}) {
  const action=useAction()
  const [kind,setKind]=useState<keyof typeof commands>('comment')
  const notes=useResource('/api/internal/reviews/'+id+'/notes',reviewHistory)
  const assign=kind==='transfer'||kind==='second'
  return <div className="internal-notes">
    {editable && <form className="application-form" onSubmit={event=>{
      event.preventDefault()
      const form=event.currentTarget,f=new FormData(form)
      void action.run(async()=>{
        await mutateJson('/api/internal/reviews/'+id,receipt,csrf,'POST',{version,kind,next:assign?f.get('next'):null,note:f.get('note')})
        form.reset();setKind('comment')
        if(kind==='comment') notes.retry()
        else reload()
      })
    }}>
      <label>Действие<select value={kind} onChange={e=>setKind(e.target.value as keyof typeof commands)} disabled={action.pending}>
        {Object.entries(commands).filter(([key])=>canReturn||key!=='release').map(([key,v])=><option key={key} value={key}>{v}</option>)}
      </select></label>
      {assign && <label>Эксперт<select name="next" required><option value="">Выберите эксперта</option>{experts.map(e=><option key={e.id} value={e.id}>{e.name}</option>)}</select></label>}
      <label>Внутренний комментарий<textarea name="note" maxLength={1000} required disabled={action.pending}/></label>
      <button disabled={action.pending}>{kind==='comment'?'Добавить комментарий':commands[kind]}</button>
      {!!action.error && <p role="alert">{mutationError(action.error)}</p>}
    </form>}
    {notes.data ? (notes.data.length===0?<p>Внутренних комментариев пока нет.</p>:<ul className="application-list">{notes.data.map((n,i)=><li key={i}>
      <b>{commands[n.kind as keyof typeof commands]} · {n.name}</b><p>{n.previous && n.next ? n.previous+' → '+n.next : ''}</p><p>{n.note}</p><small>{dateLabel(n.date)}</small>
    </li>)}</ul>) : <RequestState {...notes}/>}
  </div>
}

function Knowledge({csrf}:{csrf:string}) {
  const [q,setQ]=useState(''),[page,go]=useState(1),action=useAction()
  const data=useResource('/api/internal/reference?q='+encodeURIComponent(q)+'&page='+page,references)
  return <section><h3>Справочник экспертов</h3>
    <form className="application-form internal-filters" onSubmit={e=>{e.preventDefault();go(1);setQ(String(new FormData(e.currentTarget).get('q')))}}><label>Поиск материалов<input name="q" type="search" maxLength={100}/></label><button>Найти</button></form>
    {data.data ? <>{!data.data.length && <p>Материалы не найдены.</p>}{data.data.map(d=><details className="internal-card" key={d.id}><summary>{d.brand} · {d.topic}</summary><p className="reference-body">{d.body}</p></details>)}<Pages page={page} go={go} next={data.data.length===20}/></>:<RequestState {...data}/>}
    <details className="internal-card"><summary>Добавить материал</summary><form className="application-form" onSubmit={e=>{
      e.preventDefault();const form=e.currentTarget,f=new FormData(form)
      void action.run(async()=>{await mutateJson('/api/internal/reference',receipt,csrf,'POST',{id:crypto.randomUUID(),brand:f.get('brand'),topic:f.get('topic'),body:f.get('body')});form.reset();data.retry()})}}>
      <label>Бренд<input name="brand" required maxLength={100}/></label><label>Тема<input name="topic" required maxLength={150}/></label>
      <label>Признаки, примеры, источники или чек-лист<textarea name="body" required maxLength={6000}/></label>
      <button disabled={action.pending}>Добавить</button>{!!action.error && <p role="alert">{mutationError(action.error)}</p>}</form></details>
  </section>
}

export function ReviewPanel({csrfToken,roles,userId}:{csrfToken:string;roles:UserRole[];userId:string}) {
  const [page,go]=useState(1),[filter,setFilter]=useState('')
  const stats=useResource('/api/internal/reviews?page='+page+'&'+filter,reviewBoard)
  const canReturn=roles.includes('admin')||roles.includes('founder')
  return <section><h2>Легитчек</h2>
    <form className="application-form internal-filters" onSubmit={e=>{
      e.preventDefault();const params=new URLSearchParams()
      new FormData(e.currentTarget).forEach((value,key)=>{if(value)params.set(key,String(value))})
      go(1);setFilter(params.toString())
    }}>
      <label>Бренд<input name="brand" maxLength={100}/></label>
      <label>Категория<select name="category"><option value="">Все</option><option value="clothing">Одежда</option><option value="shoes">Обувь</option><option value="accessories">Аксессуары</option></select></label>
      <label>Статус<select name="status"><option value="">Все</option>{Object.entries(statuses).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
      <label>Ожидание от, ч<input name="hours" type="number" min="0" max="87600"/></label><button>Применить</button>
    </form>
    {stats.data ? <>
      <Metrics items={Object.entries(statuses).map(([s,label])=>[label,stats.data!.counts.find(c=>c.status===s)?.count??0])}/>
      <h3>Нагрузка экспертов</h3>
      <div className="internal-table"><table><thead><tr><th>Эксперт</th><th>В работе</th><th>Завершено</th><th>Запросы материалов</th><th>Среднее, мин</th><th>Медиана, мин</th></tr></thead>
        <tbody>{stats.data.experts.map(e=><tr key={e.id}><th>{e.name}</th><td>{e.load}</td><td>{e.completed}</td><td>{e.requested}</td><td>{e.mean?.toFixed(1)??'—'}</td><td>{e.median?.toFixed(1)??'—'}</td></tr>)}</tbody></table></div>
      <h3>Ревизии</h3>{!stats.data.items.length && <p>Заявки не найдены.</p>}
      {stats.data.items.map(r=><details key={r.id} className="internal-card"><summary><b>{r.model??'Заявка'}</b> · {r.brand} · {statuses[r.status as keyof typeof statuses]} · {r.hours.toFixed(1)} ч</summary>
        {r.expert===userId && roles.includes('expert') && <Link to={'/reviews/'+r.id}>Открыть материалы проверки</Link>}
        {(canReturn || r.expert===userId) && <ReviewNotes id={r.id} version={r.version} csrf={csrfToken} canReturn={canReturn}
          experts={stats.data!.experts.filter(e=>e.id!==r.expert && e.id!==r.owner)} reload={stats.retry} editable={r.status==='in_review' && r.owner!==userId}/>}
      </details>)}
      <Pages page={page} go={go} next={stats.data.hasNext}/>
    </> : <RequestState {...stats}/>}
    <Knowledge csrf={csrfToken}/>
  </section>
}

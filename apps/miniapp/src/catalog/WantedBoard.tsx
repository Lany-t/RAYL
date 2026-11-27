import {
  catalogIdSchema, wantedCreateSchema, wantedDetailSchema, wantedLimits, wantedPageSchema, wantedSchema,
} from '@rayl/shared'
import type { Session, WantedRequest } from '@rayl/shared'
import { useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Link, Navigate, Route, Routes, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { HttpError, mutateJson, mutationError, useAction, useResource } from '../api'
import { ApplicationBack } from '../applications/ApplicationContent'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'
import { categories, formatPrice, toProduct } from './catalog'
import { Pagination, parsePage } from './Pagination'
import { ProductGrid } from './ProductGrid'
import type { Favorites } from './useFavorites'

type SessionResource = { data?: Session; pending: boolean; retry: () => void }
const statusLabels = { pending: 'На модерации', open: 'Опубликован', rejected: 'Отклонён', closed: 'Закрыт' }

export function wantedError(error: unknown) {
  if (typeof error === 'string') return error
  if (error instanceof HttpError && error.code === 'preference_limit') return 'Достигнут лимит активных запросов или предложений.'
  if (error instanceof HttpError && error.status === 404) return 'Запрос или объявление больше недоступны.'
  if (error instanceof HttpError && error.status === 409) return 'Действие больше недоступно. Обновите страницу.'
  return mutationError(error)
}

export function WantedBoard({ session, favorites }: { session: SessionResource; favorites: Favorites }) {
  return <Routes>
    <Route index element={<WantedIndex session={session.data} personal={false} />} />
    <Route path="mine" element={<BuyerGate session={session}>{(account) => <WantedIndex session={account} personal />}</BuyerGate>} />
    <Route path="new" element={<BuyerGate session={session}>{(account) => <WantedCreate session={account} />}</BuyerGate>} />
    <Route path="mine/:id" element={<BuyerGate session={session}>{(account) =>
      <WantedOwnerDetail session={account} favorites={favorites} />}</BuyerGate>} />
    <Route path=":id" element={<WantedPublicDetail session={session.data} />} />
    <Route path="*" element={<Navigate to="/wanted" replace />} />
  </Routes>
}

function BuyerGate({ session, children }: { session: SessionResource; children: (session: Session) => ReactNode }) {
  if (session.data?.roles.includes('buyer')) return children(session.data)
  return <section className="standalone-page">
    <ApplicationBack to="/wanted">К запросам</ApplicationBack>
    {session.pending ? <RequestState {...session} /> : <EmptyState title="Войдите через Telegram" heading="h1">
      <p>Откройте RAYL через бота, чтобы публиковать запросы.</p>
    </EmptyState>}
  </section>
}

function WantedIndex({ session, personal }: { session?: Session; personal: boolean }) {
  const [params] = useSearchParams()
  const page = parsePage(params.get('page'))
  const base = personal ? '/wanted/mine' : '/wanted'
  const resource = useResource('/api' + base + '?page=' + page, wantedPageSchema, undefined, personal ? session?.user.id : undefined)
  return <section className="standalone-page">
    <ApplicationBack to={personal ? '/wanted' : '/'}>{personal ? 'К запросам' : 'В каталог'}</ApplicationBack>
    <h1>{personal ? 'Мои запросы' : 'Ищу вещь'}</h1>
    {session?.roles.includes('buyer') && <div className="buyer-tools wanted-nav">
      <Link to="/wanted/new" className="action-button">Создать запрос</Link>
      {!personal && <Link to="/wanted/mine" className="buyer-button">Мои запросы</Link>}
    </div>}
    {resource.data ? <>
      {resource.data.items.length ? <ul className="buyer-rows">
        {resource.data.items.map((entry) => <li key={entry.id}>
          <Link to={base + '/' + entry.id}>
            <strong>{entry.title}</strong><small>{wantedSummary(entry)}{personal ? ' · ' + statusLabels[entry.status] : ''}</small>
          </Link>
        </li>)}
      </ul> : <EmptyState title="Здесь пока нет запросов">
        <p>{personal ? 'Создайте запрос, чтобы продавцы могли предложить подходящую вещь.' : 'Здесь появятся запросы после модерации.'}</p>
      </EmptyState>}
      <Pagination page={page} hasNext={resource.data.hasNext} />
    </> : <RequestState {...resource} />}
  </section>
}

function wantedSummary(request: WantedRequest) {
  return [categories.find(({ id }) => id === request.category)?.label, request.brand, request.size,
    request.budgetKopecks !== null ? 'до ' + formatPrice(request.budgetKopecks / 100) : null].filter(Boolean).join(' · ')
}

export function WantedRequestCopy({ request }: { request: WantedRequest }) {
  return <>
    <p className="buyer-caption">{wantedSummary(request)}</p>
    {request.description && <p className="wanted-description">{request.description}</p>}
  </>
}

function WantedCreate({ session }: { session: Session }) {
  const navigate = useNavigate()
  const id = useRef<string>(undefined)
  const action = useAction()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = (field: string) => String(form.get(field) ?? '').trim() || null
    void action.run(async () => {
      const budget = value('budget')?.replace(',', '.')
      if (budget && !/^\d+(\.\d{1,2})?$/.test(budget)) throw 'Укажите бюджет в рублях, до двух знаков после запятой.'
      id.current ??= crypto.randomUUID()
      const result = wantedCreateSchema.safeParse({
        id: id.current, title: value('title'), category: value('category'),
        brand: value('brand'), size: value('size'), description: value('description'),
        budgetKopecks: budget ? Math.round(Number(budget) * 100) : null,
      })
      if (!result.success) throw 'Проверьте название, категорию и бюджет.'
      const request = await mutateJson('/api/wanted', wantedSchema, session.csrfToken, 'POST', result.data)
      await navigate('/wanted/mine/' + request.id, { replace: true })
    })
  }

  return <section className="standalone-page">
    <ApplicationBack to="/wanted">К запросам</ApplicationBack>
    <h1>Новый запрос</h1>
    <form className="wishlist-form" onSubmit={submit}>
      <label>Какую вещь ищете?<input name="title" maxLength={wantedLimits.title} required /></label>
      <label>Категория<select name="category" defaultValue="" required>
        <option value="" disabled>Выберите категорию</option>
        {categories.filter(({ id }) => id !== 'all').map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>Бренд<input name="brand" maxLength={wantedLimits.brand} /></label>
      <label>Размер<input name="size" maxLength={wantedLimits.size} /></label>
      <label>Бюджет в ₽<input name="budget" inputMode="decimal" maxLength={14} /></label>
      <label>Пожелания<textarea name="description" maxLength={wantedLimits.description} rows={3} /></label>
      <p className="buyer-caption">Запрос появится на витрине после модерации. Контакты в описание добавлять не нужно.</p>
      <button className="action-button" type="submit" disabled={action.pending}>Отправить на модерацию</button>
    </form>
    {action.error !== undefined && <p role="alert">{wantedError(action.error)}</p>}
  </section>
}

function WantedPublicDetail({ session }: { session?: Session }) {
  const { id } = useParams()
  const valid = catalogIdSchema.safeParse({ id }).success
  const resource = useResource(valid ? '/api/wanted/' + encodeURIComponent(id!) : null, wantedSchema)
  return <section className="standalone-page">
    <ApplicationBack to="/wanted">К запросам</ApplicationBack>
    {!valid || resource.status === 404 ? <EmptyState title="Запрос недоступен" heading="h1">
      <p>Проверьте ссылку или вернитесь к витрине запросов.</p>
    </EmptyState>
      : resource.data ? <>
        <h1>{resource.data.title}</h1>
        <WantedRequestCopy request={resource.data} />
        {session?.roles.includes('seller') && <WantedOffer key={resource.data.id} request={resource.data} session={session} />}
      </> : <RequestState {...resource} />}
  </section>
}

function WantedOffer({ request, session }: { request: WantedRequest; session: Session }) {
  const action = useAction()
  const [sent, setSent] = useState(false)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSent(false)
    const raw = String(new FormData(event.currentTarget).get('listing') ?? '').trim()
    const origin = window.location.origin
    const path = raw.startsWith(origin) ? /^\/items\/([\da-f-]+)\/?(?:[?#].*)?$/i.exec(raw.slice(origin.length)) : null
    const listing = catalogIdSchema.safeParse({ id: path?.[1] ?? raw })
    void action.run(async () => {
      if (!listing.success) throw 'Вставьте ссылку на свою карточку товара в RAYL.'
      const response = await fetch('/api/wanted/' + request.id + '/offers', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
        body: JSON.stringify({ listingId: listing.data.id }), redirect: 'error',
      })
      if (response.status === 400) throw 'Объявление должно соответствовать категории, бренду, размеру и бюджету запроса.'
      if (!response.ok) {
        if (response.status === 409) throw 'Объявление не удалось предложить. Запрос мог быть закрыт или заполнен.'
        throw new HttpError(response.status)
      }
      setSent(true)
    })
  }
  return <>
    <form className="wishlist-form" onSubmit={submit}>
      <label>Ссылка на вашу карточку в RAYL<input name="listing" required maxLength={512} autoComplete="off" /></label>
      <button type="submit" className="action-button" disabled={action.pending}>Предложить товар</button>
    </form>
    {sent && <p role="status">Объявление появилось в предложениях покупателя.</p>}
    {action.error !== undefined && <p role="alert">{wantedError(action.error)}</p>}
  </>
}

function WantedOwnerDetail({ session, favorites }: { session: Session; favorites: Favorites }) {
  const { id } = useParams()
  const valid = catalogIdSchema.safeParse({ id }).success
  const url = '/api/wanted/mine/' + encodeURIComponent(id ?? '')
  const resource = useResource(valid ? url : null, wantedDetailSchema, undefined, session.user.id)
  const [closedId, setClosedId] = useState<string>()
  const action = useAction()
  const request = resource.data

  function close() {
    void action.run(async () => {
      const closed = await mutateJson(url + '/close', wantedSchema, session.csrfToken, 'PUT', {})
      setClosedId(closed.id)
    })
  }

  return <section className="standalone-page">
    <ApplicationBack to="/wanted/mine">К моим запросам</ApplicationBack>
    {!valid || resource.status === 404 ? <EmptyState title="Запрос недоступен" heading="h1">
      <p>Проверьте ссылку или вернитесь к своим запросам.</p>
    </EmptyState>
      : request ? <>
        <h1>{request.title}</h1>
        <p><strong>{statusLabels[closedId === request.id ? 'closed' : request.status]}</strong></p>
        <WantedRequestCopy request={request} />
        {request.status === 'open' && closedId !== request.id && <Link className="buyer-button" to={'/wanted/' + request.id}>На витрине запросов</Link>}
        {closedId !== request.id && (request.status === 'open' || request.status === 'pending') && <button type="button"
          className="buyer-button" disabled={action.pending} onClick={close}>Закрыть запрос</button>}
        <section className="buyer-following" aria-labelledby="offers-title">
          <h2 id="offers-title">Предложения продавцов</h2>
          {request.offers.length ? <ProductGrid products={request.offers.map(toProduct)} favorites={favorites}
            returnTo={'/wanted/mine/' + request.id} /> : <p>Предложений пока нет.</p>}
        </section>
      </> : <RequestState {...resource} />}
    {action.error !== undefined && <p role="alert">{wantedError(action.error)}</p>}
  </section>
}

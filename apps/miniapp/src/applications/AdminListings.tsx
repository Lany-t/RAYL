import { adminListingPageSchema, adminListingSchema, catalogIdSchema, moderateListingSchema } from '@rayl/shared'
import type { AdminListing } from '@rayl/shared'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { HttpError, mutateJson, mutationError, useAction, useResource } from '../api'
import { Pagination, parsePage } from '../catalog/Pagination'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'

const numbers = new Intl.NumberFormat('ru-RU')

export function AdminListings({ csrfToken }: { csrfToken: string }) {
  const [params, setParams] = useSearchParams()
  const id = params.get('id') ?? ''
  const page = parsePage(params.get('page'))
  const query = new URLSearchParams({ page: String(page) })
  if (id) query.set('id', id)
  const listings = useResource(`/api/admin/listings?${query}`, adminListingPageSchema)
  const [status, setStatus] = useState('')

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const input = event.currentTarget.elements.namedItem('id') as HTMLInputElement
    const value = input.value.trim()
    if (value && !catalogIdSchema.safeParse({ id: value }).success) {
      input.setCustomValidity('Укажите ID объявления из ссылки на карточку.')
      input.reportValidity()
      return
    }
    setStatus('')
    if (value === id && page === 1) listings.retry()
    else setParams(value ? { id: value } : {})
  }

  return <>
    <form className="application-form admin-search" role="search" onSubmit={search}>
      <label htmlFor="admin-listing-query">ID объявления</label>
      <input id="admin-listing-query" name="id" type="search" key={id} defaultValue={id} maxLength={36}
        onInput={(event) => event.currentTarget.setCustomValidity('')} />
      <button type="submit" className="action-button">Найти</button>
      {id && <Link to="/admin/listings">Все объявления</Link>}
    </form>
    <p className="application-hint">Просмотры и переходы по внешней ссылке за 30 дней по UTC.</p>
    <p className="application-hint" role="status">{status}</p>
    {!listings.data ? <RequestState {...listings} /> : <>
      {listings.data.items.length ? <ul className="application-list">
        {listings.data.items.map((item) => <ListingModeration key={`${item.id}:${item.version}`} item={item} csrfToken={csrfToken}
          onChange={(message) => { setStatus(message); listings.retry() }} reload={listings.retry} />)}
      </ul> : <EmptyState title="Объявления не найдены"><p>Проверьте ID объявления.</p></EmptyState>}
      <Pagination page={page} hasNext={listings.data.hasNext} />
    </>}
  </>
}

function ListingModeration({ item, csrfToken, onChange, reload }: {
  item: AdminListing; csrfToken: string; onChange: (message: string) => void; reload: () => void
}) {
  const [reason, setReason] = useState('')
  const { error, pending, run } = useAction()
  const blocked = item.moderationReason !== null

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const input = moderateListingSchema.safeParse({ version: item.version, blocked: !blocked, reason })
    if (!input.success) return
    void run(async () => {
      await mutateJson(`/api/admin/listings/${item.id}/moderation`, adminListingSchema, csrfToken, 'PUT', input.data)
      onChange(blocked ? 'Блокировка снята' : 'Объявление заблокировано')
    })
  }

  const stale = error instanceof HttpError && error.code === 'version_conflict'
  return <li className="application-row admin-card">
    <header>
      <h2>{item.model || 'Объявление без названия'}</h2>
      <p className="application-hint">{item.sellerName} · {blocked ? 'Заблокировано' : item.published ? 'На витрине' : 'Скрыто'}</p>
    </header>
    <p>Просмотры {numbers.format(item.views)} · Переходы {numbers.format(item.outbound)}</p>
    {item.published && <Link className="admin-card-link" to={`/items/${item.id}`}>Открыть карточку</Link>}
    {blocked && <p className="application-note">{item.moderationReason}</p>}
    <details>
      <summary className="admin-card-link">{blocked ? 'Снять блокировку' : 'Заблокировать объявление'}</summary>
      <form className="application-form" onSubmit={submit}>
        <label htmlFor={`listing-reason-${item.id}`}>Причина решения</label>
        <textarea id={`listing-reason-${item.id}`} value={reason} onChange={(event) => setReason(event.target.value)}
          maxLength={1000} required rows={2} disabled={pending} />
        <button type="submit" className="action-button secondary-action" disabled={pending || stale || !reason.trim()}>
          {blocked ? 'Подтвердить снятие блокировки' : 'Подтвердить блокировку'}
        </button>
      </form>
    </details>
    {pending && <p className="application-hint" role="status">Сохраняем…</p>}
    {!!error && <p className="application-error" role="alert">{stale ? 'Объявление изменилось.' : mutationError(error)}</p>}
    {stale && <button type="button" className="action-button secondary-action" onClick={reload}>Обновить</button>}
  </li>
}

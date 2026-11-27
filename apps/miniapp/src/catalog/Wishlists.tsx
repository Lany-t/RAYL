import {
  catalogIdSchema, sharedWishlistSchema, wishlistLimits, wishlistSchema, wishlistsSchema, wishlistTitleSchema,
} from '@rayl/shared'
import type { Session, WishlistCommand } from '@rayl/shared'
import { Copy, ListPlus, X } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { HttpError, mutateJson, mutationError, useAction, useResource } from '../api'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'
import { useTelegramBackButton } from '../telegram'
import { formatPrice, toProduct } from './catalog'
import { ProductGrid } from './ProductGrid'
import { handleExternalLink } from './ProductToolbar'
import type { Favorites } from './useFavorites'

const endpoint = '/api/wishlists'
type SessionResource = { data?: Session; pending?: boolean; retry: () => void }

function wishlistError(error: unknown) {
  if (error instanceof HttpError && error.code === 'preference_limit') return 'Достигнут лимит списков или товаров в списке.'
  if (error instanceof HttpError && error.status === 404) return 'Список или объявление больше недоступны.'
  return mutationError(error)
}

function WishlistBack({ to, label }: { to: string; label: string }) {
  const navigate = useNavigate()
  const back = useCallback(() => { void navigate(to, { replace: true }) }, [navigate, to])
  useTelegramBackButton(back)
  return <Link className="back-link" to={to}>{label}</Link>
}

export function WishlistsPage({ session }: { session: SessionResource }) {
  const { id } = useParams()
  return <section className="standalone-page">
    <WishlistBack to={id ? '/wishlists' : '/saved'} label={id ? 'К спискам' : 'К сохранённому'} />
    {session.data ? id ? <WishlistDetail key={id + session.data.user.id} id={id} session={session.data} />
      : <WishlistIndex key={session.data.user.id} session={session.data} />
      : session.pending ? <RequestState pending={session.pending} retry={session.retry} />
        : <EmptyState title="Войдите через Telegram" heading="h1"><p>Откройте RAYL через бота, чтобы создавать свои списки.</p></EmptyState>}
  </section>
}

function WishlistIndex({ session }: { session: Session }) {
  const remote = useResource(endpoint, wishlistsSchema, undefined, session.user.id)
  const [params] = useSearchParams()
  const item = catalogIdSchema.safeParse({ id: params.get('item') }).data?.id
  const id = useRef<string>(undefined)
  const titleInput = useRef<HTMLInputElement>(null)
  const action = useAction()
  const navigate = useNavigate()

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const title = titleInput.current?.value.trim() ?? ''
    if (!title) return
    id.current ??= crypto.randomUUID()
    const payload = wishlistTitleSchema.parse({ id: id.current, title })
    void action.run(async () => {
      const list = await mutateJson(endpoint, wishlistSchema, session.csrfToken, 'POST', payload)
      if (item) await mutateJson(endpoint + '/' + list.id, wishlistSchema, session.csrfToken, 'PUT',
        { type: 'item', listingId: item, enabled: true })
      await navigate('/wishlists/' + list.id, { replace: !!item })
    })
  }

  return <>
    <h1>Мои списки</h1>
    {item && <p className="buyer-caption">После создания товар будет добавлен в список.</p>}
    <form onSubmit={create} className="wishlist-form">
      <label>Название списка<input name="title" ref={titleInput} required maxLength={wishlistLimits.title} /></label>
      <button type="submit" className="action-button" disabled={action.pending}>Создать список</button>
    </form>
    {action.error !== undefined && <p role="alert">{wishlistError(action.error)}</p>}
    {remote.data ? remote.data.items.length ? <ul className="buyer-rows">
      {remote.data.items.map((list) => <li key={list.id}>
        <Link to={'/wishlists/' + list.id}>{list.title}<small>{list.shareToken ? 'Доступ по ссылке' : 'Личный список'}</small></Link>
        <span aria-label={'Сохранено товаров ' + list.count}>{list.count}</span>
      </li>)}
    </ul> : <p className="buyer-caption">Создайте список, чтобы сохранять в него товары из каталога.</p> : <RequestState {...remote} />}
  </>
}

function WishlistDetail({ id, session }: { id: string; session: Session }) {
  const activeId = catalogIdSchema.safeParse({ id }).success
  const url = endpoint + '/' + encodeURIComponent(id)
  const remote = useResource(activeId ? url : null, wishlistSchema, undefined, session.user.id)
  const [current, setCurrent] = useState<typeof remote.data>()
  const [confirmRemove, setConfirmRemove] = useState(false)
  const action = useAction()
  const navigate = useNavigate()
  const list = current ?? remote.data

  if (!activeId || remote.status === 404) return <EmptyState title="Список недоступен" heading="h1">
    <Link className="action-button" to="/wishlists">Открыть мои списки</Link>
  </EmptyState>
  if (!list) return <RequestState {...remote} />

  function update(command: WishlistCommand) {
    void action.run(async () => {
      setCurrent(await mutateJson(url, wishlistSchema, session.csrfToken, 'PUT', command))
    })
  }

  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const title = String(new FormData(event.currentTarget).get('title')).trim()
    if (title && title !== list?.title) update({ type: 'rename', title })
  }

  function remove() {
    void action.run(async () => {
      const response = await fetch(url, { method: 'DELETE', headers: { 'X-CSRF-Token': session.csrfToken }, redirect: 'error' })
      if (!response.ok) throw new HttpError(response.status)
      await navigate('/wishlists', { replace: true })
    })
  }

  return <>
    <h1>{list.title}</h1>
    <ul className="buyer-rows">
      {list.items.map(({ id: itemId, card }) => <li key={itemId}>
        {card ? <Link to={'/items/' + itemId} state={{ returnTo: '/wishlists/' + id }}>
          {card.model ?? 'Товар'}{card.priceKopecks !== null && <small>{formatPrice(card.priceKopecks / 100, card.currency)}</small>}
        </Link> : <span>Объявление недоступно</span>}
        <button type="button" className="buyer-button buyer-remove" disabled={action.pending}
          aria-label={'Убрать из списка ' + (card?.model ?? 'товар')} onClick={() => update({ type: 'item', listingId: itemId, enabled: false })}>
          <X aria-hidden="true" />
        </button>
      </li>)}
    </ul>
    {!list.items.length && <p className="buyer-caption">В этом списке пока нет товаров.</p>}
    <Link className="buyer-button" to="/">Открыть каталог</Link>
    <details className="buyer-product-more wishlist-settings">
      <summary>Настройки списка</summary>
      <form className="wishlist-form" onSubmit={rename} key={list.title}>
        <label>Название списка<input name="title" defaultValue={list.title} required maxLength={wishlistLimits.title} /></label>
        <button type="submit" className="buyer-button" disabled={action.pending}>Сохранить название</button>
      </form>
      <div className="buyer-tools">
        <button type="button" className="buyer-button" aria-pressed={!!list.shareToken} disabled={action.pending}
          onClick={() => update({ type: 'share', enabled: !list.shareToken })}>
          {list.shareToken ? 'Закрыть доступ по ссылке' : 'Включить доступ по ссылке'}
        </button>
        {!confirmRemove && <button type="button" className="buyer-button" onClick={() => setConfirmRemove(true)}>Удалить список</button>}
      </div>
      {list.shareToken && <ShareWishlist key={list.shareToken} token={list.shareToken} title={list.title} />}
      {confirmRemove && <div className="buyer-preferences">
        <p>Удалить «{list.title}»? Товары останутся в каталоге.</p>
        <div className="buyer-tools">
          <button type="button" className="buyer-button" onClick={remove} disabled={action.pending}>Удалить</button>
          <button type="button" className="buyer-button" onClick={() => setConfirmRemove(false)} disabled={action.pending}>Отмена</button>
        </div>
      </div>}
    </details>
    {action.error !== undefined && <p role="alert">{wishlistError(action.error)}</p>}
  </>
}

function ShareWishlist({ token, title }: { token: string; title: string }) {
  const url = new URL('/shared/wishlists/' + token, window.location.origin).href
  const telegram = 'https://t.me/share/url?' + new URLSearchParams({ url, text: title })
  const [copied, setCopied] = useState<boolean>()
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return <div className="buyer-preferences">
    <p>Список увидит любой, у кого есть ссылка.</p>
    <div className="buyer-tools">
      <button type="button" className="buyer-button" onClick={() => void copy()}><Copy aria-hidden="true" />Скопировать ссылку</button>
      <a className="buyer-button" href={telegram} target="_blank" rel="noreferrer" onClick={handleExternalLink}>Отправить в Telegram</a>
    </div>
    {copied === true && <p role="status">Ссылка скопирована.</p>}
    {copied === false && <input className="detail-share-url" aria-label="Ссылка на список" value={url} readOnly
      onFocus={(event) => event.currentTarget.select()} />}
  </div>
}

export function SharedWishlist({ favorites, session }: { favorites: Favorites; session?: Session }) {
  const { id } = useParams()
  const { pathname } = useLocation()
  const token = catalogIdSchema.safeParse({ id }).data?.id
  const url = token ? '/api/shared/wishlists/' + encodeURIComponent(token) : null
  const remote = useResource(url, sharedWishlistSchema, undefined, session?.user.id)
  const [updated, setUpdated] = useState<{ url: string; viewer: string; data: NonNullable<typeof remote.data> }>()
  const action = useAction()
  const data = updated?.url === url && updated.viewer === session?.user.id ? updated.data : remote.data
  const voting = (data?.items.length ?? 0) > 1 && !!data?.votes
  const votes = new Map(data?.votes?.map(({ id: listingId, count }) => [listingId, count]))

  function vote(id: string) {
    if (!session || !url || !data) return
    void action.run(async () => {
      try {
        const next = await mutateJson(url + '/vote', sharedWishlistSchema, session.csrfToken, 'PUT',
          { listingId: data.votedFor === id ? null : id })
        setUpdated({ url, viewer: session.user.id, data: next })
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) {
          setUpdated(undefined)
          remote.retry()
        }
        throw error
      }
    })
  }

  return <section className="standalone-page">
    <WishlistBack to="/" label="В каталог" />
    {!token || remote.status === 404 ? <EmptyState title="Список недоступен" heading="h1">
      <p>Если владелец открыл доступ заново, попросите у него новую ссылку.</p>
    </EmptyState>
      : data ? <>
        <h1>{data.title}</h1>
        {voting && <p className="buyer-caption">{session ? 'Можно выбрать один товар и изменить свой голос.'
          : 'Откройте RAYL в Telegram, чтобы проголосовать.'}</p>}
        {action.error !== undefined && <p role="alert">{wishlistError(action.error)}</p>}
        {data.items.length ? <ProductGrid products={data.items.map(toProduct)} favorites={favorites} returnTo={pathname}
          renderExtra={voting ? (item) => <div className="wishlist-vote">
            <small>Голосов {votes.get(item.slug) ?? 0}</small>
            {session && <button type="button" className="buyer-button" disabled={action.pending}
              aria-pressed={data.votedFor === item.slug}
              aria-label={(data.votedFor === item.slug ? 'Снять голос за ' : 'Голосовать за ') + item.name}
              onClick={() => vote(item.slug)}>{data.votedFor === item.slug ? 'Ваш выбор' : 'Голосовать'}</button>}
          </div> : undefined} />
          : <p className="buyer-caption">В списке сейчас нет доступных товаров.</p>}
      </> : <RequestState {...remote} />}
  </section>
}

export function AddToWishlist({ listingId, session }: { listingId: string; session: Session }) {
  const [open, setOpen] = useState(false)
  const [added, setAdded] = useState<{ id: string; title: string }>()
  const remote = useResource(open ? endpoint : null, wishlistsSchema, undefined, session.user.id)
  const action = useAction()

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const id = String(new FormData(event.currentTarget).get('wishlist') ?? '')
    if (!catalogIdSchema.safeParse({ id }).success) return
    void action.run(async () => {
      const list = await mutateJson(endpoint + '/' + id, wishlistSchema, session.csrfToken, 'PUT',
        { type: 'item', listingId, enabled: true })
      setAdded({ id: list.id, title: list.title })
    })
  }

  return <details className="buyer-product-more wishlist-picker" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary><ListPlus aria-hidden="true" size={16} />Добавить в список</summary>
    {open && (remote.data ? <>
      {!!remote.data.items.length && <form className="wishlist-form" onSubmit={add}>
        <label>Выберите список<select name="wishlist" required defaultValue="">
          <option value="" disabled>Мои списки</option>
          {remote.data.items.map((list) => <option key={list.id} value={list.id}>{list.title}</option>)}
        </select></label>
        <button type="submit" className="buyer-button" disabled={action.pending}>Добавить</button>
      </form>}
      <Link className="buyer-button" to={'/wishlists?item=' + encodeURIComponent(listingId)}>Создать список</Link>
      {added && <p role="status">Товар в списке <Link className="buyer-text-link" to={'/wishlists/' + added.id}>{added.title}</Link>.</p>}
      {action.error !== undefined && <p role="alert">{wishlistError(action.error)}</p>}
    </> : <RequestState {...remote} />)}
  </details>
}

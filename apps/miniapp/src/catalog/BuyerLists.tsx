import { buyerText, listingPageSchema, searchKey } from '@rayl/shared'
import type { CatalogFilters } from '@rayl/shared'
import { X } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { demoMode, useResource } from '../api'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'
import { followKinds } from './BuyerActions'
import { categories, formatPrice, matchesFilters, searchUrl, toProduct } from './catalog'
import type { CatalogProduct } from './catalog'
import { demoProducts } from './demoProducts'
import { Pagination, parsePage } from './Pagination'
import { ProductGrid } from './ProductGrid'
import type { BuyerLibrary } from './useBuyerLibrary'
import type { Favorites } from './useFavorites'

export const buyerTabs = [
  ['favorites', 'Избранное'], ['searches', 'Поиски'], ['following', 'Подписки'],
  ['history', 'Просмотры'], ['prices', 'Цены'], ['compare', 'Сравнение'], ['hidden', 'Скрытые'],
] as const

export function BuyerLists({ tab, buyer, favorites }: {
  tab: Exclude<typeof buyerTabs[number][0], 'favorites'>; buyer: BuyerLibrary; favorites: Favorites
}) {
  const state = buyer.state
  if (!state) return <RequestState pending={!buyer.readError} retry={buyer.retry} />
  const items = new Map(buyer.items?.map((item) => [item.slug, item]))
  const returnTo = '/saved?tab=' + tab
  if (tab === 'following') return <Following buyer={buyer} favorites={favorites} />
  if (tab === 'searches') return state.searches.length ? <ul className="buyer-rows">
    {state.searches.map((entry) => <li key={searchKey(entry)}>
      <Link to={searchUrl(entry)}>{searchName(entry)}</Link>
      <Remove label={'Удалить поиск «' + searchName(entry) + '»'} busy={buyer.busy}
        onClick={() => buyer.dispatch({ type: 'search', filters: entry, enabled: false })} />
    </li>)}
  </ul> : <ListEmpty title="Поиски пока не сохранены">Сохраните фильтры или запрос в каталоге.</ListEmpty>

  if (tab === 'history') {
    const products = state.history.flatMap((id) => items.get(id) ?? [])
    return <>
      {!!state.history.length && <button type="button" className="buyer-button buyer-clear" disabled={buyer.busy}
        onClick={() => buyer.dispatch({ type: 'clear_history' })}>Очистить историю</button>}
      {products.length ? <ProductGrid products={products} favorites={favorites} returnTo={returnTo} />
        : <ListEmpty title="Нет недавних просмотров">Здесь появятся открытые вами товары.</ListEmpty>}
    </>
  }

  if (tab === 'compare') return state.compare.length
    ? <Comparison buyer={buyer} items={items} ids={state.compare} returnTo={returnTo} />
    : <ListEmpty title="Список сравнения пуст">Добавьте до четырёх вещей из карточек товаров.</ListEmpty>

  if (tab === 'hidden') return state.hidden.length ? <ul className="buyer-rows">
    {state.hidden.map((id) => <li key={id}>
      <ItemLink item={items.get(id)} returnTo={returnTo} />
      <button type="button" className="buyer-button" disabled={buyer.busy}
        onClick={() => buyer.dispatch({ type: 'hidden', id, enabled: false })}>Вернуть</button>
    </li>)}
  </ul> : <ListEmpty title="Скрытых товаров нет">Скрыть объявление можно из карточки товара.</ListEmpty>

  return state.prices.length ? <>
    {!demoMode && <button type="button" className="buyer-button buyer-clear" disabled={buyer.busy} onClick={buyer.refresh}>Обновить цены</button>}
    <ul className="buyer-rows">
      {state.prices.map((watch) => {
        const item = items.get(watch.id)
        const current = item?.price
        const drop = current != null && (item?.currency ?? 'RUB') === watch.currency
          && Math.round(current * 100) < watch.price
        return <li key={watch.id}>
          <div>
            <ItemLink item={item} returnTo={returnTo} />
            <small>При подписке {formatPrice(watch.price / 100, watch.currency)}</small>
            {current != null && <small className={drop ? 'buyer-price-drop' : undefined}>
              {drop ? 'Цена снизилась до ' : 'Сейчас '}{formatPrice(current, item?.currency)}
            </small>}
          </div>
          <Remove label="Перестать следить за ценой" busy={buyer.busy}
            onClick={() => buyer.dispatch({ type: 'price', id: watch.id, enabled: false })} />
        </li>
      })}
    </ul>
  </> : <ListEmpty title="Вы пока не следите за ценами">Включите отслеживание на странице товара.</ListEmpty>
}

function searchName(filters: CatalogFilters) {
  return [filters.q, filters.brand, filters.size, categories.find(({ id }) => id === filters.category)?.label]
    .filter(Boolean).join(' · ')
}

function ListEmpty({ title, children }: { title: string; children: string }) {
  return <EmptyState title={title}><p>{children}</p><Link className="action-button" to="/">Открыть каталог</Link></EmptyState>
}

function Remove({ label, busy, onClick }: { label: string; busy: boolean; onClick: () => void }) {
  return <button className="buyer-button buyer-remove" type="button" aria-label={label} title={label}
    disabled={busy} onClick={onClick}><X aria-hidden="true" /></button>
}

function ItemLink({ item, returnTo }: { item?: CatalogProduct; returnTo: string }) {
  return item ? <Link to={'/items/' + encodeURIComponent(item.slug)} state={{ returnTo }}>{item.name}</Link>
    : <span>Объявление недоступно</span>
}

function Comparison({ buyer, items, ids, returnTo }: {
  buyer: BuyerLibrary; items: Map<string, CatalogProduct>; ids: string[]; returnTo: string
}) {
  return <div className="comparison-scroll" role="region" aria-label="Таблица сравнения" tabIndex={0}>
    <table className="comparison-table">
      <thead><tr><th scope="col">Характеристики</th>{ids.map((id) => <th key={id} scope="col">
        <ItemLink item={items.get(id)} returnTo={returnTo} />
      </th>)}</tr></thead>
      <tbody>
        {(['price', 'brand', 'size', 'condition', 'city'] as const).map((field) => (
          <tr key={field}><th scope="row">{{ price: 'Цена', brand: 'Бренд', size: 'Размер', condition: 'Состояние', city: 'Город' }[field]}</th>
            {ids.map((id) => {
              const item = items.get(id)
              const value = field === 'price' && item?.price != null ? formatPrice(item.price, item.currency) : item?.[field]
              return <td key={id}>{value || '—'}</td>
            })}
          </tr>
        ))}
        <tr><th scope="row">Из списка</th>{ids.map((id) => <td key={id}>
          <Remove label={'Убрать из сравнения ' + (items.get(id)?.name ?? 'недоступное объявление')} busy={buyer.busy}
            onClick={() => buyer.dispatch({ type: 'compare', id, enabled: false })} />
        </td>)}</tr>
      </tbody>
    </table>
  </div>
}

function Following({ buyer, favorites }: { buyer: BuyerLibrary; favorites: Favorites }) {
  const [params] = useSearchParams()
  const page = parsePage(params.get('page'))
  const state = buyer.state!
  const enabled = state.follows.length > 0 || state.searches.length > 0
  const filterKey = JSON.stringify([state.follows, state.searches, state.hidden])
  const remote = useResource(demoMode || !enabled ? null : '/api/buyer/following?page=' + page, listingPageSchema, undefined, filterKey)
  const products = demoMode ? demoProducts.filter((item) => !state.hidden.includes(item.slug) && (
    state.follows.some(({ kind, value }) => buyerText(item[kind]) === buyerText(value))
    || state.searches.some((filter) => matchesFilters(item, filter))
  )) : remote.data?.items.map(toProduct)
  const returnTo = '/saved?tab=following' + (page > 1 ? '&page=' + page : '')
  return <>
    {!!state.follows.length && <ul className="buyer-rows">
      {state.follows.map(({ kind, value, label }) => <li key={kind + ':' + value}>
        <span><small>{followKinds[kind]}</small>{label}</span>
        <Remove label={'Отписаться от «' + label + '»'} busy={buyer.busy}
          onClick={() => buyer.dispatch({ type: 'follow', kind, value, enabled: false })} />
      </li>)}
    </ul>}
    {enabled ? <section className="buyer-following" aria-labelledby="following-title">
      <h2 id="following-title">По вашим подпискам и поискам</h2>
      {!products ? <RequestState {...remote} /> : products.length
        ? <ProductGrid products={products} favorites={favorites} returnTo={returnTo} />
        : <p>На этой странице нет подходящих объявлений.</p>}
      {remote.data && <Pagination page={page} hasNext={remote.data.hasNext} />}
    </section> : <ListEmpty title="Подписок пока нет">Подпишитесь на продавца, бренд или размер в карточке товара.</ListEmpty>}
  </>
}

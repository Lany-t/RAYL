import { useCallback, useRef } from 'react'
import { ChevronRight } from 'lucide-react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'
import { useTelegramBackButton } from '../telegram'
import { toProduct } from './catalog'
import { buyerTabs, BuyerLists } from './BuyerLists'
import { demoProducts } from './demoProducts'
import { ProductGrid } from './ProductGrid'
import type { Favorites } from './useFavorites'
import type { BuyerLibrary } from './useBuyerLibrary'
import type { useServerFavorites } from './useServerFavorites'

export function SavedPage({ favorites, saved, buyer, signedIn }: {
  favorites: Favorites; saved?: ReturnType<typeof useServerFavorites>; buyer: BuyerLibrary; signedIn: boolean
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const products = saved ? saved.items?.map(toProduct) : demoProducts.filter(({ slug }) => favorites.ids.has(slug))
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [tab, title] = buyerTabs.find(([id]) => id === params.get('tab')) ?? buyerTabs[0]
  const goBack = useCallback(() => { void navigate('/', { replace: true }) }, [navigate])
  useTelegramBackButton(goBack)

  return (
    <section className="standalone-page saved-page">
      <header className="saved-heading">
        <h1 ref={heading} tabIndex={-1}>{title}</h1>
        {tab === 'favorites' && products && !saved?.guest && <span className="saved-count">Вещей в избранном: {products.length}</span>}
      </header>
      {signedIn && <nav className="saved-tabs" aria-label="Сохранённые вещи и поиски">
        {buyerTabs.slice(0, 4).map(([id, label]) => <Link key={id} aria-current={tab === id ? 'page' : undefined}
          to={id === 'favorites' ? '/saved' : '/saved?tab=' + id}>{id === 'favorites' ? 'Вещи' : label}</Link>)}
      </nav>}
      {saved?.guest ? <EmptyState title="Войдите через Telegram">
        <p>Откройте RAYL в Telegram, чтобы сохранять товары.</p>
        <Link className="action-button" to="/">Открыть каталог</Link>
      </EmptyState> : tab !== 'favorites' && signedIn ? <BuyerLists tab={tab} buyer={buyer} favorites={favorites} />
        : !products && saved ? <RequestState {...saved} /> : products?.length ? (
        <ProductGrid
          products={products}
          favorites={{
            ...favorites,
            toggle: (slug) => {
              heading.current?.focus()
              favorites.toggle(slug)
            },
          }}
          returnTo="/saved"
        />
      ) : (
        <EmptyState title="Пока ничего не сохранено" className="saved-empty">
          <p>Добавляйте вещи в избранное, чтобы вернуться к ним позже.</p>
          <Link className="action-button" to="/">Открыть каталог</Link>
        </EmptyState>
      )}
      {signedIn && <nav className="saved-links" aria-label="Другие сохранённые списки">
        {saved && <Link to="/wishlists"><span><strong>Списки</strong><small>Подборки, которые вы собрали</small></span><ChevronRight aria-hidden="true" /></Link>}
        <Link to="/saved?tab=prices" aria-current={tab === 'prices' ? 'page' : undefined}>
          <span><strong>Отслеживание цен</strong><small>Изменения цены после подписки</small></span><ChevronRight aria-hidden="true" />
        </Link>
        <Link to="/saved?tab=compare" aria-current={tab === 'compare' ? 'page' : undefined}><strong>Сравнение</strong><ChevronRight aria-hidden="true" /></Link>
        <Link to="/saved?tab=hidden" aria-current={tab === 'hidden' ? 'page' : undefined}><strong>Скрытые</strong><ChevronRight aria-hidden="true" /></Link>
        {saved && <Link to="/saved/notifications"><span><strong>Уведомления</strong><small>Сводки о новых вещах и ценах</small></span><ChevronRight aria-hidden="true" /></Link>}
      </nav>}
    </section>
  )
}

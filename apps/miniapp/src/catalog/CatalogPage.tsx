import { ArrowUpRight, Bookmark, Search, Shuffle, SlidersHorizontal, X } from 'lucide-react'
import { catalogQueryLength, listingPageSchema, searchKey } from '@rayl/shared'
import { useCallback, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import hero from '../assets/demo-hero.jpg'
import { demoMode, HttpError, requestJson, useResource } from '../api'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'
import { TelegramControls } from '../components/TelegramControls'
import { telegramSelectionChanged } from '../telegram'
import { catalogFilters, categories, matchesFilters, selectedCategory, toProduct } from './catalog'
import { demoProducts } from './demoProducts'
import { Pagination, parsePage } from './Pagination'
import { ProductGrid } from './ProductGrid'
import { ProductImage } from './ProductImage'
import type { Favorites } from './useFavorites'
import type { BuyerLibrary } from './useBuyerLibrary'

export function CatalogPage({ favorites, buyer, csrf }: { favorites: Favorites; buyer: BuyerLibrary; csrf?: string }) {
  const [params, setParams] = useSearchParams()
  const [showFilters, setShowFilters] = useState(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const category = selectedCategory(params.get('category'))
  const query = params.get('q') ?? ''
  const page = parsePage(params.get('page'))
  const filters = new URLSearchParams({ page: String(page) })
  if (category !== 'all') filters.set('category', category)
  for (const key of ['q', 'brand', 'size']) {
    const value = params.get(key)?.trim().slice(0, catalogQueryLength)
    if (value) filters.set(key, value)
  }
  const hidden = buyer.state?.hidden
  const base = hidden?.length ? '/api/buyer/catalog?' : '/api/listings?'
  const loadCatalog = useCallback(async (url: string, schema: Pick<typeof listingPageSchema,'parse'>, options?: RequestInit) => {
    if (!csrf) return requestJson(url, schema, options)
    if (/[?&](q|size|brand)=/.test(url)) {
      await new Promise((resolve) => window.setTimeout(resolve, 300))
      options?.signal?.throwIfAborted()
    }
    try {
      return await requestJson(url, schema, { ...options, headers: { 'X-CSRF-Token': csrf } })
    } catch (error) {
      if (url.startsWith('/api/listings?') && error instanceof HttpError && [401,403].includes(error.status)) {
        return requestJson(url, schema, options)
      }
      throw error
    }
  }, [csrf])
  const remote = useResource(demoMode ? null : base + filters, listingPageSchema, loadCatalog, csrf)
  const selection = catalogFilters(filters)
  const products = demoMode
    ? demoProducts.filter((product) => !hidden?.includes(product.slug) && matchesFilters(product, selection))
    : remote.data?.items.map(toProduct)
  const extraFilters = Number(filters.has('brand')) + Number(filters.has('size'))
  const filtered = category !== 'all' || filters.has('q') || extraFilters > 0
  const latest = params.get('feed') === 'latest'
  const showCover = page === 1 && !filtered && !latest
  const isSaved = buyer.state?.searches.some((entry) => searchKey(entry) === searchKey(selection))
  const coverProduct = showCover && (demoMode
    ? products?.find(({ slug }) => slug === 'terrain-shell')
    : products?.find(({ image }) => image))

  function updateFilter(key: 'q' | 'category' | 'brand' | 'size', value: string) {
    // Browser history updates before React Router renders the next location.
    const next = new URLSearchParams(window.location.search)
    next.delete('page')
    if (!value || (key === 'category' && value === 'all')) next.delete(key)
    else next.set(key, value)
    setParams(next, { replace: key !== 'category', preventScrollReset: true })
  }

  function findSomething() {
    if (!products?.length) return
    const product = products[Math.floor(Math.random() * products.length)]
    void navigate('/items/' + encodeURIComponent(product.slug), { state: { returnTo: pathname + search } })
  }

  return (
    <>
      <header className={coverProduct ? 'catalog-hero catalog-hero-cover' : 'catalog-hero'}>
        <div className="hero-copy">
          <h1 id="catalog-title">{showCover ? <>Вещи в <em>обращении</em></> : latest ? 'Новинки' : 'Каталог'}</h1>
          {showCover && <p>Одежда, обувь и аксессуары с проверкой</p>}
        </div>
        {coverProduct && (
          <Link className="catalog-cover" to={`/items/${encodeURIComponent(coverProduct.slug)}`}
            state={{ returnTo: pathname + search }} aria-label={`На обложке: ${coverProduct.name}`}>
            <ProductImage product={{ ...coverProduct, image: demoMode ? hero : coverProduct.image, imageDescription: '' }} eager />
            {demoMode && <span className="demo-tag" title="Демонстрационное фото">DEMO</span>}
            <div className="cover-caption">
              <span>В витрине</span>
              <strong>{coverProduct.name} <ArrowUpRight aria-hidden="true" /></strong>
            </div>
          </Link>
        )}
      </header>

      <section className="catalog-list" aria-labelledby="catalog-title">
        <div className="catalog-tools">
          <div className="catalog-controls">
            <div className="search-field">
              <Search aria-hidden="true" />
              <label className="sr-only" htmlFor="catalog-search">Поиск по каталогу</label>
              <input
                id="catalog-search"
                ref={searchInput}
                type="search"
                value={query}
                maxLength={catalogQueryLength}
                onChange={(event) => updateFilter('q', event.target.value)}
                placeholder="Бренд, модель или вещь"
                autoComplete="off"
              />
              {query && <button type="button" aria-label="Очистить поиск" onClick={() => {
                searchInput.current?.focus()
                updateFilter('q', '')
              }}><X aria-hidden="true" /></button>}
            </div>
            <button type="button" className="filter-toggle" aria-expanded={showFilters}
              aria-controls="catalog-filters" onClick={() => setShowFilters(!showFilters)}>
              <SlidersHorizontal aria-hidden="true" /><span className="sr-only">Фильтры</span>
              {extraFilters > 0 && <span className="filter-count">{extraFilters}</span>}
            </button>
          </div>
          <div id="catalog-filters" className="catalog-filters" hidden={!showFilters}>
            <label>Бренд<input value={params.get('brand') ?? ''} maxLength={catalogQueryLength}
              onChange={(event) => updateFilter('brand', event.target.value)} /></label>
            <label>Размер<input value={params.get('size') ?? ''} maxLength={catalogQueryLength}
              onChange={(event) => updateFilter('size', event.target.value)} /></label>
          </div>
          <div className="categories" role="group" aria-labelledby="catalog-categories">
            <span className="categories-label" id="catalog-categories">Категории</span>
            {categories.map(({ id, label }) => (
              <button key={id} type="button" aria-pressed={category === id} onClick={() => {
                if (category !== id) telegramSelectionChanged()
                updateFilter('category', id)
              }}>
                {label}
              </button>
            ))}
          </div>
          {filtered && buyer.state && <button type="button" className="buyer-button catalog-save-search" disabled={buyer.busy}
              aria-pressed={!!isSaved} onClick={() => buyer.dispatch({ type: 'search', filters: selection, enabled: !isSaved })}>
              <Bookmark aria-hidden="true" />{isSaved ? 'Поиск сохранён' : 'Сохранить поиск'}
          </button>}
        </div>
        <div className="catalog-results">
          {products && products.length > 0 && <div className="catalog-results-heading">
            <h2>{filtered ? 'Результаты' : 'Свежие лоты'}</h2>
            {!filtered && (latest ? <Link to="/">Весь каталог</Link> : <Link to="/?feed=latest">Все новинки</Link>)}
          </div>}
          {!products ? <RequestState {...remote} /> : products.length ? (
            <ProductGrid products={products} favorites={favorites} returnTo={pathname + search} />
          ) : filtered ? (
            <EmptyState title="Ничего не найдено">
              <p>Измените запрос или сбросьте фильтры.</p>
              <button type="button" className="action-button" onClick={() => {
                searchInput.current?.focus()
                setShowFilters(false)
                setParams({})
              }}>Сбросить поиск</button>
            </EmptyState>
          ) : <h2 className="catalog-empty">{page === 1 ? 'Пока нет опубликованных вещей' : 'На этой странице нет вещей'}</h2>}
          {remote.data && <Pagination page={page} hasNext={remote.data.hasNext} />}
          {(!demoMode || !!products?.length) && <div className="buyer-tools catalog-shortcuts">
            {!demoMode && <Link className="buyer-button" to="/wanted">Ищу вещь</Link>}
            {!!products?.length && <button type="button" className="buyer-button" onClick={findSomething}>
              <Shuffle aria-hidden="true" />Случайная находка
            </button>}
          </div>}
          <TelegramControls />
        </div>
      </section>
    </>
  )
}

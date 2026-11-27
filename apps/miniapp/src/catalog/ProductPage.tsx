import { ArrowUpRight, ChevronRight, FileSearch, Play, ShieldCheck, VideoOff } from 'lucide-react'
import { buyerText, listingDetailSchema, listingPageSchema } from '@rayl/shared'
import type { ListingActivity, Session } from '@rayl/shared'
import { useEffect, useRef } from 'react'
import { Link, useLocation, useMatch, useParams } from 'react-router-dom'
import { demoMode, useResource } from '../api'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'
import { BackLink } from './BackLink'
import { BuyerActions, FollowButton } from './BuyerActions'
import { categories, formatPrice, toProduct } from './catalog'
import { demoProducts } from './demoProducts'
import { ListingReport } from './ListingReport'
import { ProductGallery } from './ProductGallery'
import { ProductGrid } from './ProductGrid'
import { PriceCheck } from './PriceCheck'
import { handleExternalLink, ProductToolbar } from './ProductToolbar'
import type { Favorites } from './useFavorites'
import type { BuyerLibrary } from './useBuyerLibrary'
import { VerificationHistory } from './VerificationHistory'
import { AddToWishlist } from './Wishlists'

function countActivity(id: string, publicationId: string, event: ListingActivity['event'], csrf?: string) {
  void fetch(`/api/listings/${id}/activity`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(csrf && { 'X-CSRF-Token': csrf }) },
    body: JSON.stringify({ publicationId, event, key: csrf ? crypto.randomUUID() : undefined }),
    credentials: csrf ? 'same-origin' : 'omit', keepalive: true,
  }).catch(() => undefined)
}

export function ProductPage({ favorites, session, sessionPending, buyer }: {
  favorites: Favorites; session?: Session; sessionPending?: boolean; buyer: BuyerLibrary
}) {
  const { slug } = useParams()
  const { pathname, state } = useLocation()
  const verification = !!useMatch('/items/:slug/verification')
  const remote = useResource(demoMode || !slug ? null : '/api/listings/' + encodeURIComponent(slug), listingDetailSchema)
  const example = demoMode ? demoProducts.find((entry) => entry.slug === slug) : undefined
  const listing = remote.data
  const product = listing ? toProduct(listing) : example
  const { record } = buyer
  const viewedId = verification ? undefined : product?.slug
  const viewedPublication = verification ? undefined : listing?.publicationId
  const lastCounted = useRef<string>(undefined)

  useEffect(() => {
    if (viewedId) record(viewedId)
  }, [record, viewedId])

  useEffect(() => {
    if (sessionPending) return
    if (viewedId && viewedPublication && lastCounted.current !== viewedPublication) {
      countActivity(viewedId, viewedPublication, 'view', session?.csrfToken)
    }
    lastCounted.current = viewedPublication
  }, [viewedId, viewedPublication, sessionPending, session?.csrfToken])

  if (!product) return <div className="detail-page">
    <BackLink origin={verification ? 'verification' : 'listing'} />
    {demoMode || remote.status === 404 ? <EmptyState title="Товар не найден" heading="h1">
      <p>Проверьте ссылку или выберите другую вещь в каталоге.</p>
      <Link className="action-button" to="/">Открыть каталог</Link>
    </EmptyState> : <RequestState {...remote} />}
  </div>

  const seller = listing?.seller
  const sellerUrl = listing?.sellerUrl
  const sellerHost = sellerUrl ? new URL(sellerUrl).hostname : ''
  const onAvito = sellerHost === 'avito.ru' || sellerHost.endsWith('.avito.ru')
  const contact = seller?.publicNickname
  const telegramContact = contact && /^@[a-z\d_]{5,32}$/i.test(contact) ? 'https://t.me/' + contact.slice(1) : null
  const category = categories.find(({ id }) => id === product.category)?.label ?? product.category
  const materials = listing?.history.flatMap(({ materials }) => materials) ?? []
  const photos = [...new Set([
    ...(product.image ? [product.image] : []),
    ...materials.filter(({ mimeType }) => mimeType.startsWith('image/')).map(({ url }) => url),
  ])]
  const videos = materials.filter(({ mimeType }) => mimeType.startsWith('video/'))
  const videoPreview = videos[0]
  const verified = !!listing?.history.length
  const description = listing?.description ?? example?.description

  return <div className="detail-page">
    <ProductToolbar key={product.slug} slug={product.slug} name={product.name} favorites={favorites} verification={verification} />
    <article className={verification ? 'detail-layout verification-layout' : 'detail-layout'}>
      <ProductGallery key={listing?.publicationId ?? product.slug} product={product} photos={photos} hidden={verification} />
      {verification ? <>
        <header className="detail-copy verification-heading">
          <h1>Проверка вещи</h1>
          <p className="detail-brand">{[product.name, product.brand, demoMode && 'DEMO'].filter(Boolean).join(' · ')}</p>
        </header>
        {videos.length > 0 && <div className="detail-videos">
          {videos.map(({ url, mimeType }, index) => <video key={url} controls playsInline preload="metadata"
            aria-label={videos.length === 1 ? 'Видео проверки' : `Видео проверки ${index + 1}`}>
            <source src={url} type={mimeType} />
          </video>)}
        </div>}
        <div className="detail-copy verification-copy">
          <VerificationHistory history={listing?.history} checkId={listing?.checkId} />
          {!demoMode && videos.length === 0 && <p className="verification-no-video"><VideoOff aria-hidden="true" />Видео проверки пока нет</p>}
          {!demoMode && <section className="verification-note">
            <h2>Перед покупкой</h2>
            <p>Проверка относится к вещи, которую показал продавец. RAYL не гарантирует, что продавец отправит именно её.</p>
            <p>Сверьте полученную вещь с фото или видео проверки. Обратите внимание на бирки, маркировку и другие детали.</p>
          </section>}
        </div>
      </> : <>
        <div className="detail-copy">
          <header className="detail-title">
            {(product.brand || category) && <p className="detail-brand">
              {product.brand && <strong>{product.brand}</strong>}
              {product.brand && category && <span aria-hidden="true"> / </span>}
              {category}
            </p>}
            <h1>{product.name}</h1>
            {listing?.availability === 'reserved' && <p className="availability-label">Забронировано продавцом</p>}
            {product.price !== null && <p className="detail-price price">{formatPrice(product.price, listing?.currency)}</p>}
            {(product.size || product.condition || product.city) && <dl className="detail-specs">
              {product.size && <div><dt className="sr-only">Размер</dt><dd>{product.size}</dd></div>}
              {product.condition && <div><dt className="sr-only">Состояние</dt><dd>{product.condition}</dd></div>}
              {product.city && <div><dt className="sr-only">Город</dt><dd>{product.city}</dd></div>}
            </dl>}
          </header>
          {description && <section className="detail-description" aria-labelledby="detail-description">
            <h2 className="sr-only" id="detail-description">Описание</h2>
            <p className="detail-description-text">{description}</p>
          </section>}
          <div className="detail-actions">
            <Link className="detail-verification" to={`/items/${encodeURIComponent(product.slug)}/verification`}
              state={{ ...state, fromListing: true }}>
              {verified ? <span className="verification-thumbnail" aria-hidden="true">
                {photos[0] && <img src={photos[0]} alt="" loading="lazy" />}
                {videoPreview && <video key={videoPreview.url} src={videoPreview.url + '#t=0.1'}
                  preload="metadata" muted playsInline
                  onLoadedData={(event) => { event.currentTarget.dataset.ready = 'true' }} />}
                {videoPreview ? <Play /> : <ShieldCheck />}
              </span> : <span className="verification-file" aria-hidden="true"><FileSearch /></span>}
              <span className="verification-link-copy">
                <strong>Проверка вещи</strong>
                {verified && <small>{videoPreview ? 'Видео и история проверки' : 'История проверки'}</small>}
                {demoMode && <small>Демонстрационный пример</small>}
              </span>
              <ChevronRight className="verification-chevron" aria-hidden="true" />
            </Link>
          </div>
          <section className="detail-seller" aria-labelledby="detail-seller">
            <h2 id="detail-seller">{demoMode ? 'Продавец · DEMO' : 'Продавец'}</h2>
            <div className="seller">
              {example && <strong>@{example.seller}</strong>}
              {seller && <Link to={`/sellers/${seller.id}`} state={{ returnTo: pathname }}>{seller.displayName}<ChevronRight size={15} aria-hidden="true" /></Link>}
              {telegramContact ? <a href={telegramContact} target="_blank" rel="noreferrer" onClick={handleExternalLink}>{contact}</a>
                : contact && <span>{contact}</span>}
            </div>
            {(seller || example) && <FollowButton buyer={buyer} kind="seller" value={seller?.id ?? example?.seller ?? ''} />}
            {listing?.shipsOutsideAvito != null && <p className="detail-shipping">{listing.shipsOutsideAvito
              ? 'Продавец готов отправить вне Авито.' : 'Продавец не отправляет вне Авито.'}</p>}
          </section>
          {sellerUrl ? <div className="detail-purchase">
            <a className="action-button detail-buy" href={sellerUrl} target="_blank" rel="noreferrer"
              onClick={(event) => {
                countActivity(listing.id, listing.publicationId, 'outbound', session?.csrfToken)
                handleExternalLink(event)
              }} onAuxClick={(event) => {
                if (event.button === 1) countActivity(listing.id, listing.publicationId, 'outbound', session?.csrfToken)
              }}>
              <span>{onAvito ? 'К объявлению на Авито' : 'Перейти к продавцу'}</span>
              <ArrowUpRight aria-hidden="true" />
            </a>
          </div> : <p className="detail-link-unavailable">Ссылка на объявление недоступна</p>}
          {product.tags.length > 0 && <ul className="product-tags" aria-label="Особенности товара">
            {[...new Set(product.tags)].map((tag) => <li key={tag}>{tag}</li>)}
          </ul>}
          <BuyerActions product={product} buyer={buyer} />
          {listing && session && <AddToWishlist key={listing.id + session.user.id} listingId={listing.id} session={session} />}
          {listing?.priceKopecks != null && <PriceCheck key={listing.id} id={listing.id} />}
          {listing && session?.roles.includes('buyer') && <ListingReport key={listing.publicationId}
            listing={listing} csrfToken={session.csrfToken} reload={remote.retry} />}
          <SimilarProducts product={product} buyer={buyer} favorites={favorites} />
        </div>
      </>}
    </article>
  </div>
}

function SimilarProducts({ product, buyer, favorites }: {
  product: ReturnType<typeof toProduct>; buyer: BuyerLibrary; favorites: Favorites
}) {
  const { pathname } = useLocation()
  const remote = useResource(demoMode ? null : '/api/listings/' + encodeURIComponent(product.slug) + '/similar', listingPageSchema)
  const candidates = demoMode ? demoProducts.filter((item) => !!product.category && item.category === product.category
    || !!product.brand && buyerText(item.brand) === buyerText(product.brand)) : remote.data?.items.map(toProduct)
  const items = candidates?.filter(({ slug }) => slug !== product.slug && !buyer.state?.hidden.includes(slug)).slice(0, 4)
  if (!items?.length) return null
  return <section className="buyer-related" aria-labelledby="related-title">
    <h2 id="related-title">Похожие товары</h2>
    <ProductGrid products={items} favorites={favorites} returnTo={pathname} />
  </section>
}

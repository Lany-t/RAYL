import { sellerProfileSchema } from '@rayl/shared'
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom'
import { demoMode, useResource } from '../api'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'
import { BackLink } from './BackLink'
import { FollowButton } from './BuyerActions'
import { toProduct } from './catalog'
import { Pagination, parsePage } from './Pagination'
import { ProductGrid } from './ProductGrid'
import type { Favorites } from './useFavorites'
import type { BuyerLibrary } from './useBuyerLibrary'

export function SellerPage({ favorites, buyer }: { favorites: Favorites; buyer: BuyerLibrary }) {
  const { id } = useParams()
  const [params] = useSearchParams()
  const { pathname, search } = useLocation()
  const page = parsePage(params.get('page'))
  const seller = useResource(demoMode || !id ? null : `/api/sellers/${encodeURIComponent(id)}?page=${page}`, sellerProfileSchema)

  return (
    <section className="standalone-page seller-page">
      <BackLink origin="seller" />
      {demoMode || seller.status === 404 ? (
        <EmptyState title="Продавец не найден" heading="h1">
          <Link className="action-button" to="/">Открыть каталог</Link>
        </EmptyState>
      ) : seller.data ? <>
        <header className="seller-profile-heading">
          <p className="detail-brand">Продавец</p>
          <h1>{seller.data.displayName}</h1>
          {seller.data.publicNickname && <p className="seller-nickname">{seller.data.publicNickname}</p>}
          <FollowButton buyer={buyer} kind="seller" value={seller.data.id} />
        </header>
        <h2 className="seller-listings-title">Объявления продавца</h2>
        {seller.data.listings.items.length > 0
          ? <ProductGrid products={seller.data.listings.items.map(toProduct)} favorites={favorites} returnTo={pathname + search} />
          : <EmptyState title="На этой странице нет объявлений">
            <Link className="action-button" to="/">Открыть каталог</Link>
          </EmptyState>}
        <Pagination page={page} hasNext={seller.data.listings.hasNext} />
      </> : <RequestState {...seller} />}
    </section>
  )
}

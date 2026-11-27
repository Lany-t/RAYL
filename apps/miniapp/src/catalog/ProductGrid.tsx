import { Heart } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { demoMode } from '../api'
import { formatPrice } from './catalog'
import type { CatalogProduct } from './catalog'
import { ProductImage } from './ProductImage'
import type { Favorites } from './useFavorites'

type Props = {
  products: readonly CatalogProduct[]
  favorites: Favorites
  returnTo: string
  renderExtra?: (product: CatalogProduct) => ReactNode
}

export function ProductGrid({ products, favorites, returnTo, renderExtra }: Props) {
  return (
    <div className="product-grid">
      {products.map((product, index) => {
        const saved = favorites.ids.has(product.slug)

        return (
          <article className="product-card" key={product.slug}>
            <Link to={`/items/${product.slug}`} state={{ returnTo }} className="product-link" aria-labelledby={`name-${product.slug}`}>
              <div className="product-media">
                <ProductImage product={product} eager={index < 2} />
                {demoMode && <span className="demo-tag">DEMO</span>}
              </div>
              <div className="product-copy">
                {product.brand && <p className="product-brand">{product.brand}</p>}
                <h3 id={`name-${product.slug}`}>{product.name}</h3>
                {product.availability === 'reserved' && <p className="availability-label">Забронировано</p>}
                {(product.size || product.price !== null) && (
                  <div className="product-record">
                    {product.price !== null && <p className="price">{formatPrice(product.price, product.currency)}</p>}
                    {product.size && <span className="product-size"><span className="sr-only">Размер </span>{product.size}</span>}
                  </div>
                )}
                {product.condition && <p className="product-condition">{product.condition}</p>}
              </div>
            </Link>
            <button
              className="favorite-icon"
              type="button"
              aria-label={`${saved ? 'Убрать из избранного' : 'В избранное'} · ${product.name}`}
              aria-pressed={saved}
              disabled={favorites.disabled || favorites.pending?.has(product.slug)}
              onClick={() => favorites.toggle(product.slug)}
            >
              <Heart aria-hidden="true" />
            </button>
            {renderExtra?.(product)}
          </article>
        )
      })}
    </div>
  )
}

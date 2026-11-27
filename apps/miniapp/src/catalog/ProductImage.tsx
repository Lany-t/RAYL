import { ImageOff } from 'lucide-react'
import { useState } from 'react'
import type { CatalogProduct } from './catalog'

export function ProductImage({ product, eager = false }: { product: CatalogProduct; eager?: boolean }) {
  const [failed, setFailed] = useState<string>()

  if (!product.image || failed === product.image) {
    return <div className="product-image-fallback"><ImageOff aria-hidden="true" />Фото недоступно</div>
  }

  return (
    <img
      src={product.image}
      alt={product.imageDescription}
      width="1000"
      height="1000"
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      onError={() => setFailed(product.image ?? undefined)}
    />
  )
}

import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { demoMode } from '../api'
import type { CatalogProduct } from './catalog'
import { ProductImage } from './ProductImage'

export function ProductGallery({ product, photos, hidden }: {
  product: CatalogProduct; photos: readonly string[]; hidden: boolean
}) {
  const [selected, setSelected] = useState(0)
  const index = selected < photos.length ? selected : 0
  const image = photos[index] ?? null
  const imageDescription = index ? `Фото ${index + 1} · ${product.name}` : product.imageDescription
  const multiple = photos.length > 1

  return <div className="product-media detail-media" hidden={hidden}>
    <ProductImage product={{ ...product, image, imageDescription }} eager={!hidden} />
    {demoMode && <span className="demo-tag">DEMO</span>}
    {multiple && <>
      <button className="gallery-arrow gallery-previous" type="button" aria-label="Предыдущее фото"
        onClick={() => setSelected((index + photos.length - 1) % photos.length)}><ChevronLeft aria-hidden="true" /></button>
      <button className="gallery-arrow gallery-next" type="button" aria-label="Следующее фото"
        onClick={() => setSelected((index + 1) % photos.length)}><ChevronRight aria-hidden="true" /></button>
      <span className="gallery-count" aria-live="polite">{index + 1} / {photos.length}</span>
    </>}
  </div>
}

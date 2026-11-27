import { buyerText } from '@rayl/shared'
import type { BuyerFollow } from '@rayl/shared'
import { Bell, Bookmark, EyeOff, Scale } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { CatalogProduct } from './catalog'
import type { BuyerLibrary } from './useBuyerLibrary'

export const followKinds = { seller: 'Продавец', brand: 'Бренд', size: 'Размер' }

export function FollowButton({ buyer, kind, value }: {
  buyer: BuyerLibrary
  kind: BuyerFollow['kind']
  value: string
}) {
  if (!buyer.state || !value.trim()) return null
  const following = buyer.state.follows.some((entry) => entry.kind === kind && buyerText(entry.value) === buyerText(value))
  const label = kind === 'seller' ? 'продавца' : kind === 'brand' ? 'бренд' : 'размер'
  return <button type="button" className="buyer-button" disabled={buyer.busy} aria-pressed={following}
    onClick={() => buyer.dispatch({ type: 'follow', kind, value, enabled: !following })}>
    <Bookmark aria-hidden="true" />{following ? 'Отписаться от ' + (kind === 'seller' ? 'продавца' : kind === 'brand' ? 'бренда' : 'размера')
      : 'Подписаться на ' + label}
  </button>
}

export function BuyerActions({ product, buyer }: { product: CatalogProduct; buyer: BuyerLibrary }) {
  if (!buyer.state) return null
  const id = product.slug
  const compared = buyer.state.compare.includes(id)
  const hidden = buyer.state.hidden.includes(id)
  const tracked = buyer.state.prices.some((entry) => entry.id === id)
  return <section className="buyer-product" aria-label="Действия с товаром">
    <div className="buyer-tools">
      <button type="button" className="buyer-button" aria-pressed={compared} disabled={buyer.busy}
        onClick={() => buyer.dispatch({ type: 'compare', id, enabled: !compared })}>
        <Scale aria-hidden="true" />{compared ? 'В сравнении' : 'Сравнить'}
      </button>
      {(tracked || product.price !== null) && <button type="button" className="buyer-button" aria-pressed={tracked}
        disabled={buyer.busy} onClick={() => buyer.dispatch({ type: 'price', id, enabled: !tracked })}>
        <Bell aria-hidden="true" />{tracked ? 'Цена отслеживается' : 'Следить за ценой'}
      </button>}
    </div>
    {compared && <Link className="buyer-text-link" to="/saved?tab=compare">Открыть сравнение</Link>}
    <details className="buyer-product-more">
      <summary>Ещё действия</summary>
      <div className="buyer-tools">
        <FollowButton buyer={buyer} kind="brand" value={product.brand} />
        <FollowButton buyer={buyer} kind="size" value={product.size} />
        <button type="button" className="buyer-button" aria-pressed={hidden} disabled={buyer.busy}
          onClick={() => buyer.dispatch({ type: 'hidden', id, enabled: !hidden })}>
          <EyeOff aria-hidden="true" />{hidden ? 'Вернуть в каталог' : 'Скрыть объявление'}
        </button>
      </div>
    </details>
  </section>
}

import { priceCheckSchema } from '@rayl/shared'
import { useState } from 'react'
import { useResource } from '../api'
import { RequestState } from '../components/RequestState'
import { formatPrice } from './catalog'

export function PriceCheck({ id }: { id: string }) {
  const [open, setOpen] = useState(false)
  const remote = useResource(open ? '/api/listings/' + encodeURIComponent(id) + '/price-check' : null, priceCheckSchema)
  const comparison = remote.data?.comparison

  return <details className="buyer-product-more price-check" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Сравнить цену</summary>
    {open && (remote.data ? (comparison ? <>
      <dl className="detail-facts">
        <div><dt>Медианная цена</dt><dd>{formatPrice(comparison.medianKopecks / 100, comparison.currency)}</dd></div>
        <div><dt>Диапазон</dt><dd>{formatPrice(comparison.minKopecks / 100, comparison.currency)} — {formatPrice(comparison.maxKopecks / 100, comparison.currency)}</dd></div>
      </dl>
      <p className="buyer-caption">Сопоставимых объявлений в RAYL — {comparison.count}. Указаны цены продавцов.</p>
    </> : <p className="buyer-caption">Для сравнения нужно минимум три сопоставимых объявления.</p>) : <RequestState {...remote} />)}
  </details>
}

import { Link, useSearchParams } from 'react-router-dom'
import { catalogPageLimit } from '@rayl/shared'

export function parsePage(value: string | null) {
  const page = Number(value)
  return Number.isInteger(page) && page >= 1 && page <= catalogPageLimit ? page : 1
}

export function Pagination({ page, hasNext, label = 'Страницы объявлений' }: { page: number; hasNext: boolean; label?: string }) {
  const [params] = useSearchParams()

  function href(number: number) {
    const next = new URLSearchParams(params)
    if (number === 1) next.delete('page')
    else next.set('page', String(number))
    return { search: next.toString() }
  }

  if (page === 1 && !hasNext) return null
  return (
    <nav className="pagination" aria-label={label}>
      {page > 1 && <Link className="action-button" to={href(page - 1)}>Назад</Link>}
      <span>Страница {page}</span>
      {hasNext && <Link className="action-button" to={href(page + 1)}>Вперёд</Link>}
    </nav>
  )
}

import { ArrowLeft } from 'lucide-react'
import { useCallback } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useTelegramBackButton } from '../telegram'

export function BackLink({ origin }: { origin: 'listing' | 'seller' | 'verification' }) {
  const { state } = useLocation()
  const { slug } = useParams()
  const navigate = useNavigate()
  const from: unknown = state?.returnTo
  const hasListingOrigin = typeof from === 'string' && (origin === 'listing'
    ? from === '/' || /^\/saved(?:\?|$)/.test(from) || from.startsWith('/?') || /^\/sellers\/[\da-f-]+(?:\?|$)/i.test(from)
      || /^\/admin\/reports(?:\?page=[1-9][0-9]*)?$/.test(from)
      || /^\/items\/[a-z\d-]+$/i.test(from)
      || /^\/(?:shared\/)?wishlists\/[\da-f-]+$/i.test(from)
      || /^\/wanted\/mine\/[\da-f-]+$/i.test(from)
    : /^\/items\/[\da-f-]+$/i.test(from))
  const hasOrigin = origin === 'verification' ? state?.fromListing === true : hasListingOrigin
  const returnTo = origin === 'verification' ? '/items/' + encodeURIComponent(slug ?? '') : hasListingOrigin ? from : '/'
  const goBack = useCallback(() => {
    if (hasOrigin) void navigate(-1)
    else void navigate(returnTo, { replace: true })
  }, [hasOrigin, navigate, returnTo])
  useTelegramBackButton(goBack)

  const label = returnTo === '/saved' ? 'В избранное'
    : returnTo.startsWith('/saved?') ? 'К списку'
    : /^\/(?:shared\/)?wishlists\//.test(returnTo) ? 'К списку'
    : returnTo.startsWith('/wanted/mine/') ? 'К запросу'
    : returnTo.startsWith('/sellers/') ? 'К продавцу'
    : returnTo.startsWith('/admin/reports') ? 'К жалобам'
    : returnTo.startsWith('/items/') ? 'К товару'
    : returnTo === '/' ? 'В каталог' : 'К результатам'

  return (
    <Link to={returnTo} replace={origin === 'verification' && !hasOrigin} className="back-link" onClick={(event) => {
      if (hasOrigin && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        goBack()
      }
    }}>
      <ArrowLeft aria-hidden="true" />{label}
    </Link>
  )
}

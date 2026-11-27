import type { UserRole } from '@rayl/shared'
import { ClipboardCheck, Files, Grid2X2, Heart, Shield } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Link, Outlet, useLocation, useMatch, useNavigationType } from 'react-router-dom'
import logo from '../../../../brand/svg/rayl-monochrome-black.svg'
import { demoMode } from '../api'

function Navigation({ roles }: { roles?: UserRole[] }) {
  const { pathname, state } = useLocation()
  const isProduct = pathname.startsWith('/items/')
  const fromSaved = isProduct && typeof state?.returnTo === 'string' && /^\/saved(?:\?|$)/.test(state.returnTo)
  const catalogCurrent = pathname === '/' ? 'page' : isProduct && !fromSaved ? 'location' : undefined
  const savedCurrent = pathname === '/saved' ? 'page' : fromSaved ? 'location' : undefined

  return (
    <nav className="navigation" aria-label="Основная навигация">
      <Link to="/" aria-current={catalogCurrent}><Grid2X2 aria-hidden="true" />Витрина</Link>
      <Link to="/saved" aria-current={savedCurrent}><Heart aria-hidden="true" />Избранное</Link>
      {roles?.includes('seller') && <Link to="/applications" aria-current={
        pathname === '/applications' ? 'page' : pathname.startsWith('/applications/') ? 'location' : undefined
      }><Files aria-hidden="true" />Заявки</Link>}
      {roles?.includes('expert') && <Link to="/reviews" aria-current={
        pathname === '/reviews' ? 'page' : pathname.startsWith('/reviews/') ? 'location' : undefined
      }><ClipboardCheck aria-hidden="true" />Проверка</Link>}
      {roles?.some(role => role === 'admin' || role === 'founder' || role === 'moderator') && <Link to="/admin" aria-current={
        pathname === '/admin' ? 'page' : pathname.startsWith('/admin/') ? 'location' : undefined
      }><Shield aria-hidden="true" />Админка</Link>}
    </nav>
  )
}

export function Shell({ favoriteError, buyerError, roles }: { favoriteError?: string; buyerError?: string; roles?: UserRole[] }) {
  const { pathname } = useLocation()
  const listing = useMatch('/items/:slug')
  const verification = useMatch('/items/:slug/verification')
  const hasDetailToolbar = !!(listing || verification)
  const navigationType = useNavigationType()
  const previousPath = useRef(pathname)
  const content = useRef<HTMLElement>(null)

  useEffect(() => {
    if (previousPath.current === pathname) return
    previousPath.current = pathname
    if (navigationType !== 'POP') window.scrollTo(0, 0)
    content.current?.focus({ preventScroll: true })
  }, [pathname, navigationType])

  return (
    <>
      <a className="skip-link" href="#content">Перейти к содержимому</a>
      <header className={hasDetailToolbar ? 'site-header site-header-detail' : 'site-header'}>
        <div className="shell header-inner">
          <div className="header-brand">
            <Link to="/" className="wordmark" aria-label="RAYL — главная">
              <img src={logo} width="1600" height="520" alt="" />
            </Link>
            {demoMode && <span className="demo-mode" title="Демонстрационный режим">DEMO</span>}
          </div>
          <Navigation roles={roles} />
        </div>
      </header>
      <main id="content" ref={content} className={hasDetailToolbar ? 'shell main-content listing-content' : 'shell main-content'} tabIndex={-1}>
        {favoriteError && <p className="favorite-error" role="alert">{favoriteError}</p>}
        {buyerError && <p className="favorite-error" role="alert">{buyerError}</p>}
        <Outlet />
        <footer className="legal-links" aria-label="Документы RAYL">
          <Link to="/terms">Правила RAYL</Link>
          <Link to="/privacy">Обработка данных</Link>
        </footer>
      </main>
    </>
  )
}

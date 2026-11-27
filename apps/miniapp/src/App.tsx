import { lazy, Suspense, useEffect, useRef } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { ApplicationRoutes } from './applications/ApplicationRoutes'
import { demoMode } from './api'
import { CatalogPage } from './catalog/CatalogPage'
import { BuyerNotificationsPage } from './catalog/BuyerNotificationsPage'
import { ProductPage } from './catalog/ProductPage'
import { SavedPage } from './catalog/SavedPage'
import { SellerPage } from './catalog/SellerPage'
import { useFavorites } from './catalog/useFavorites'
import type { Favorites } from './catalog/useFavorites'
import { useServerFavorites } from './catalog/useServerFavorites'
import { useBuyerLibrary } from './catalog/useBuyerLibrary'
import { SharedWishlist, WishlistsPage } from './catalog/Wishlists'
import { WantedBoard } from './catalog/WantedBoard'
import { Shell } from './components/Shell'
import { LegalPage } from './components/LegalPage'
import { RequestState } from './components/RequestState'
import { telegramStartPath, useTelegramReady } from './telegram'

const AdminWorkspace = lazy(async () => ({ default: (await import('./applications/AdminWorkspace')).AdminWorkspace }))

export function App() {
  useTelegramReady()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const startHandled = useRef(false)
  useEffect(() => {
    if (startHandled.current) return
    startHandled.current = true
    const target = !demoMode && pathname === '/' ? telegramStartPath() : null
    if (target) void navigate(target, { replace: true })
  }, [navigate, pathname])
  return demoMode ? <DemoApp /> : <LiveApp />
}

function DemoApp() {
  return <CatalogRoutes favorites={useFavorites()} />
}

function LiveApp() {
  const saved = useServerFavorites()
  return <CatalogRoutes favorites={saved.favorites} saved={saved} />
}

function CatalogRoutes({ favorites, saved }: { favorites: Favorites; saved?: ReturnType<typeof useServerFavorites> }) {
  const buyer = useBuyerLibrary(saved?.session.data)
  const item = <ProductPage favorites={favorites} session={saved?.session.data} sessionPending={saved?.session.pending} buyer={buyer} />
  return (
    <Routes>
      <Route element={<Shell favoriteError={saved?.error} buyerError={buyer.error} roles={saved?.session.data?.roles} />}>
        <Route index element={<CatalogPage favorites={favorites} buyer={buyer} csrf={saved?.session.data?.csrfToken} />} />
        <Route path="items/:slug" element={item} />
        <Route path="items/:slug/verification" element={item} />
        <Route path="sellers/:id" element={<SellerPage favorites={favorites} buyer={buyer} />} />
        <Route path="terms" element={<LegalPage document="terms" />} />
        <Route path="privacy" element={<LegalPage document="privacy" />} />
        <Route path="saved" element={<SavedPage favorites={favorites} saved={saved} buyer={buyer}
          signedIn={demoMode || !!saved?.session.data} />} />
        {saved && <>
          <Route path="saved/notifications" element={<BuyerNotificationsPage session={saved.session} />} />
          <Route path="wishlists/:id?" element={<WishlistsPage session={saved.session} />} />
          <Route path="shared/wishlists/:id" element={<SharedWishlist favorites={favorites} session={saved.session.data} />} />
          <Route path="wanted/*" element={<WantedBoard session={saved.session} favorites={favorites} />} />
          <Route path="applications/*" element={<ApplicationRoutes session={saved.session} role="seller" />} />
          <Route path="reviews/*" element={<ApplicationRoutes session={saved.session} role="expert" />} />
          <Route path="admin/*" element={<Suspense fallback={<RequestState pending retry={() => location.reload()} />}>
            <AdminWorkspace session={saved.session} updateOwnRoles={saved.updateRoles} />
          </Suspense>} />
        </>}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}

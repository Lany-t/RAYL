import { internalSummary, type Session, type UserRole } from '@rayl/shared'
import { Link, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'
import { AdminReports } from './AdminReports'
import { AdminListings } from './AdminListings'
import { AdminUsers } from './AdminUsers'
import { AdminWanted } from './AdminWanted'
import { AnalyticsPanel, MarketingPanel } from './Insights'
import { AuditPanel, dateLabel, FinancePanel, Metrics, SellerPanel, SystemPanel } from './InternalBusiness'
import { useResource } from '../api'
import { ReviewPanel } from './InternalReviews'
import './internal.css'
import { ApplicationBack } from './ApplicationContent'

type SessionResource = { data?: Session; pending: boolean; status?: number; retry: () => void }

function Overview() {
  const summary=useResource('/api/internal/overview',internalSummary)
  return summary.data ? <Metrics items={[
    ['Ожидают проверки',summary.data.queued],
    ...(summary.data.complaints===undefined ? [] : [['Открытые жалобы',summary.data.complaints] as [string,number]]),
    ...(summary.data.backup===undefined ? [] : [['Последняя копия БД',dateLabel(summary.data.backup)] as [string,string]]),
  ]}/> : <RequestState {...summary}/>
}

export function AdminWorkspace({ session, updateOwnRoles }: {
  session: SessionResource; updateOwnRoles: (roles: UserRole[]) => void
}) {
  const { pathname } = useLocation()
  if (!session.data) {
    if (session.status === 401 || session.status === 403 || session.status === 409) {
      return <EmptyState heading="h1" title="Войдите через Telegram">
        <Link className="action-button" to="/">В каталог</Link>
      </EmptyState>
    }
    return <RequestState pending={session.pending} retry={session.retry} />
  }
  const { csrfToken, user, roles } = session.data
  const admin = roles.includes('admin')
  const founder = roles.includes('founder')
  const finance = founder && roles.includes('finance')
  const moderation = admin || roles.includes('moderator')
  const legit = admin || founder || roles.includes('expert')
  if (!moderation && !legit) return <EmptyState heading="h1" title="Раздел недоступен">
    <Link className="action-button" to="/">В каталог</Link>
  </EmptyState>

  const inSection = pathname !== '/admin'

  function changeOwnRoles(updated: { id: string; state: string; roles: UserRole[] }) {
    if (updated.id === user.id) updateOwnRoles(updated.state === 'active' ? updated.roles : [])
  }

  return <>
    <ApplicationBack to={inSection ? '/admin' : '/'}>{inSection ? 'К рабочему пространству' : 'В каталог'}</ApplicationBack>
    <div className="application-page">
      <header className="application-heading"><h1>Рабочее пространство</h1></header>
      <nav className="admin-tabs" aria-label="Разделы администрирования">
        <NavLink to="/admin" end>{admin && !founder ? 'Пользователи' : 'Обзор'}</NavLink>
        {founder && <><NavLink to="/admin/analytics">Аналитика</NavLink><NavLink to="/admin/marketing">Маркетинг</NavLink></>}
        {(admin || founder) && <NavLink to="/admin/sellers">Продавцы</NavLink>}
        {legit && <NavLink to="/admin/legit">Легитчек</NavLink>}
        {admin && founder && <NavLink to="/admin/users">Пользователи</NavLink>}
        {finance && <NavLink to="/admin/finance">Финансы</NavLink>}
        {founder && <><NavLink to="/admin/system">Система</NavLink><NavLink to="/admin/audit">Журнал действий</NavLink></>}
        {moderation && <><NavLink to="/admin/listings">Объявления</NavLink><NavLink to="/admin/reports">Жалобы</NavLink>
          <NavLink to="/admin/wanted">Запросы</NavLink></>}
      </nav>
      <Routes>
        <Route index element={admin && !founder ? <AdminUsers csrfToken={csrfToken} onChange={changeOwnRoles} /> : <section>
          <h2>Обзор</h2>
          <Overview />
          <div className="internal-overview">
            {founder && <><Link to="analytics">Активность витрины</Link><Link to="marketing">Рекламные кампании</Link><Link to="system">Доступность и копии</Link></>}
            {legit && <Link to="legit">Очередь легитчека</Link>}
            {moderation && <Link to="reports">Жалобы покупателей</Link>}
          </div>
        </section>} />
        {admin && <Route path="users" element={<AdminUsers csrfToken={csrfToken} onChange={changeOwnRoles} />} />}
        {founder && <>
          <Route path="analytics" element={<AnalyticsPanel csrfToken={csrfToken} />} />
          <Route path="marketing" element={<MarketingPanel csrfToken={csrfToken} />} />
          <Route path="system" element={<SystemPanel />} />
          <Route path="audit" element={<AuditPanel />} />
        </>}
        {finance && <Route path="finance" element={<FinancePanel csrfToken={csrfToken} />} />}
        {(admin || founder) && <Route path="sellers" element={<SellerPanel csrfToken={csrfToken} />} />}
        {legit && <Route path="legit" element={<ReviewPanel csrfToken={csrfToken} roles={roles} userId={user.id} />} />}
        {moderation && <>
          <Route path="reports" element={<AdminReports csrfToken={csrfToken} />} />
          <Route path="listings" element={<AdminListings csrfToken={csrfToken} />} />
          <Route path="wanted" element={<AdminWanted csrfToken={csrfToken} />} />
        </>}
        <Route path="analytics" element={<EmptyState title="Раздел недоступен"><Link to="/admin">К обзору</Link></EmptyState>} />
        <Route path="marketing" element={<EmptyState title="Раздел недоступен"><Link to="/admin">К обзору</Link></EmptyState>} />
        <Route path="finance" element={<EmptyState title="Раздел недоступен"><Link to="/admin">К обзору</Link></EmptyState>} />
        <Route path="system" element={<EmptyState title="Раздел недоступен"><Link to="/admin">К обзору</Link></EmptyState>} />
        <Route path="*" element={<Navigate to="/admin" replace />} />
      </Routes>
    </div>
  </>
}

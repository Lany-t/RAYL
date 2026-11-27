import { applicationIdSchema, applicationsSchema, applicationSchema } from '@rayl/shared'
import type { ApplicationSummary, Session } from '@rayl/shared'
import { Camera, ChevronRight, Plus } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom'
import { useResource } from '../api'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'
import { changeApplication, useApplicationAction } from './applicationApi'
import { ActionError, ApplicationBack, ApplicationMeta, applicationTitle } from './ApplicationContent'
import { ExpertReview } from './ExpertReview'
import { SellerApplication } from './SellerApplication'
import { SellerProfileForm } from './SellerProfileForm'

type Role = 'seller' | 'expert'
type SessionResource = { data?: Session; pending: boolean; status?: number; retry: () => void }

const workspaces = {
  seller: { path: '/applications', heading: 'Мои заявки', back: 'К заявкам' },
  expert: { path: '/reviews', heading: 'Проверка заявок', back: 'К проверкам' },
} as const

export function ApplicationRoutes({ role, session }: { role: Role; session: SessionResource }) {
  if (!session.data) {
    if (session.status === 401 || session.status === 403 || session.status === 409) {
      return <EmptyState heading="h1" title="Войдите через Telegram">
        <p>Этот раздел доступен в мини-приложении для участников пилота.</p>
        <Link className="action-button" to="/">В каталог</Link>
      </EmptyState>
    }
    return <RequestState pending={session.pending} retry={session.retry} />
  }
  if (!session.data.roles.includes(role)) return <EmptyState heading="h1" title="Раздел недоступен">
    <p>Для доступа к разделу нужна роль {role === 'seller' ? 'продавца' : 'эксперта'}.</p>
    <Link className="action-button" to="/">В каталог</Link>
  </EmptyState>

  const { csrfToken } = session.data
  return <Routes>
    <Route index element={<ApplicationList role={role} csrfToken={csrfToken} />} />
    {role === 'seller' && <Route path="profile" element={<SellerProfileForm csrfToken={csrfToken} />} />}
    <Route path=":id" element={<ApplicationPage role={role} csrfToken={csrfToken} />} />
    <Route path="*" element={<Navigate to={workspaces[role].path} replace />} />
  </Routes>
}

function ApplicationList({ role, csrfToken }: { role: Role; csrfToken: string }) {
  const { path, heading } = workspaces[role]
  const url = `/api${path}`
  const list = useResource(url, applicationsSchema)
  const action = useApplicationAction()
  const navigate = useNavigate()
  const creationId = useRef<string>(undefined)
  const items = list.data?.items
  const [showArchive, setShowArchive] = useState(false)
  const requests = showArchive ? [] : items?.filter((item) => !item.archived && item.status === 'changes_requested') ?? []
  const sellerItems = items?.filter((item) =>
    showArchive ? item.archived : !item.archived && item.status !== 'changes_requested') ?? []

  function create() {
    void action.run(async () => {
      creationId.current ??= crypto.randomUUID()
      const added = await changeApplication(url, csrfToken, 'POST', { id: creationId.current })
      await navigate(`${path}/${added.id}`)
    })
  }

  function claim(item: ApplicationSummary) {
    void action.run(async () => {
      const claimed = await changeApplication(`${url}/${item.revisionId}/claim`, csrfToken, 'POST', { version: item.version })
      await navigate(`${path}/${claimed.revisionId}`)
    })
  }

  const expertGroups = items && [
    { heading: 'В очереди', empty: 'Новых заявок пока нет.', items: items.filter(({ status }) => status === 'submitted') },
    { heading: 'Мои проверки', empty: 'У вас нет заявок в работе.', items: items.filter(({ status }) => status === 'in_review') },
    { heading: 'История проверок', empty: 'У вас ещё нет завершённых проверок.',
      items: items.filter(({ status }) => status === 'approved' || status === 'rejected' || status === 'changes_requested') },
  ]

  return <div className={role === 'seller' ? 'application-page seller-workspace' : 'application-page'}>
    <header className="application-heading application-heading-actions">
      <h1>{heading}</h1>
      {role === 'seller' && <button type="button" className="action-button" disabled={action.pending} onClick={create}>
        Новая заявка<Plus aria-hidden="true" />
      </button>}
    </header>
    {role === 'seller' && <Link className="action-button secondary-action seller-profile-link"
      to="/applications/profile">Профиль продавца</Link>}
    {role === 'expert' && <Link className="action-button secondary-action" to="/admin/legit">Очередь и передача заявок</Link>}
    {action.pending && <p className="application-hint" role="status">Сохраняем…</p>}
    <ActionError error={action.error} reload={list.retry} />
    {!items ? <RequestState pending={list.pending} retry={list.retry} />
      : role === 'seller' ? <>
        {requests.length > 0 && <section className="application-section seller-requests" aria-labelledby="seller-requests-title">
          <h2 id="seller-requests-title"><Camera aria-hidden="true" />Нужно дополнить заявки</h2>
          <ul className="application-list">
            {requests.map((item) => <ApplicationRow key={item.id} item={item} to={`${path}/${item.id}`} />)}
          </ul>
        </section>}
        {sellerItems.length > 0 ? <section className="application-section">
          <h2>{showArchive ? 'Архив заявок' : 'В работе'}</h2>
          <ul className="application-list">
            {sellerItems.map((item) => <ApplicationRow key={item.id} item={item} to={`${path}/${item.id}`} />)}
          </ul>
        </section> : showArchive ? <EmptyState title="Архив пуст"><p>Здесь будут снятые и проданные вещи.</p></EmptyState>
          : requests.length === 0 && <EmptyState title="Заявок пока нет"><p>Создайте черновик, чтобы подготовить товар к проверке.</p></EmptyState>}
        {items.length > 0 && <button type="button" className="seller-archive" onClick={() => setShowArchive(!showArchive)}>
          <span><strong>{showArchive ? 'Мои заявки' : 'Архив'}</strong>
            {!showArchive && <small>Снятые с публикации и завершённые</small>}</span><ChevronRight aria-hidden="true" />
        </button>}
      </>
      : expertGroups?.map((group) => <section key={group.heading} className="application-section">
        <h2>{group.heading}</h2>
        {group.items.length ? <ul className="application-list">
          {group.items.map((item) => <ApplicationRow key={item.revisionId} item={item} to={`${path}/${item.revisionId}`}
            claim={item.status === 'submitted' ? () => claim(item) : undefined} disabled={action.pending} />)}
        </ul> : <p className="application-hint">{group.empty}</p>}
      </section>)}
  </div>
}

function ApplicationRow({ item, to, claim, disabled }: {
  item: ApplicationSummary; to: string; claim?: () => void; disabled?: boolean
}) {
  const text = <div className="application-row-copy">
    {item.brand && <span className="application-hint">{item.brand}</span>}
    <strong>{applicationTitle(item)}</strong>
    <ApplicationMeta application={item} />
    {item.availability === 'sold' && <span className="availability-label">Продано</span>}
  </div>

  return <li className="application-row">
    {claim ? <>
      {text}
      <button type="button" className="action-button secondary-action" disabled={disabled} onClick={claim}>Взять в работу</button>
    </> : <Link to={to}>{text}<ChevronRight aria-hidden="true" /></Link>}
  </li>
}

function ApplicationPage({ role, csrfToken }: { role: Role; csrfToken: string }) {
  const { id: rawId } = useParams()
  const id = applicationIdSchema.safeParse({ id: rawId }).data?.id
  const { path, back } = workspaces[role]
  const url = id ? `/api${path}/${id}` : null
  const application = useResource(url, applicationSchema)

  return <>
    <ApplicationBack to={path}>{back}</ApplicationBack>
    {application.data && url ? (role === 'seller'
      ? <SellerApplication key={url} initial={application.data} csrfToken={csrfToken} url={url} reload={application.retry} />
      : <ExpertReview key={url} initial={application.data} csrfToken={csrfToken} url={url} reload={application.retry} />)
      : !url || application.status === 404 || application.status === 403 ? <EmptyState heading="h1" title="Заявка недоступна">
        <p>Проверьте ссылку или вернитесь к списку.</p>
      </EmptyState> : <RequestState pending={application.pending} retry={application.retry} />}
  </>
}

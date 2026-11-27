import { adminUserSchema, adminUserSearchSchema, adminUsersSchema, changeUserStateSchema, } from '@rayl/shared'
import type { AdminUser, UserRole } from '@rayl/shared'
import type { FormEvent } from 'react'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { HttpError, mutateJson, mutationError, useAction, useResource } from '../api'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'

const roleNames: Record<UserRole, string> = {
  buyer: 'Покупатель',
  seller: 'Продавец',
  expert: 'Эксперт',
  admin: 'Администратор', moderator: 'Модератор', founder: 'Основатель', finance: 'Финансы',
}

export function AdminUsers({ csrfToken, onChange }: {
  csrfToken: string; onChange: (user: AdminUser) => void
}) {
  const [params, setParams] = useSearchParams()
  const raw = params.get('q') ?? ''
  const page = adminUserSearchSchema.safeParse({ q: raw, page: params.get('page') ?? undefined }).data?.page ?? 1
  const query = adminUserSearchSchema.safeParse({ q: raw }).data?.q
  const users = useResource(query ? `/api/admin/users?q=${encodeURIComponent(query)}&page=${page}` : null, adminUsersSchema)

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const input = event.currentTarget.elements.namedItem('q') as HTMLInputElement
    const next = adminUserSearchSchema.safeParse({ q: input.value })
    if (!next.success) {
      input.setCustomValidity('Проверьте поисковый запрос.')
      input.reportValidity()
      return
    }
    if (next.data.q === query && page === 1) users.retry()
    else setParams({ q: next.data.q })
  }

  return <>
    <form className="application-form admin-search" role="search" onSubmit={search}>
      <label htmlFor="admin-user-query">Имя, @username, ID или публичное имя продавца</label>
      <input id="admin-user-query" key={raw} name="q" type="search" defaultValue={raw} maxLength={257} required
        onInput={(event) => event.currentTarget.setCustomValidity('')} />
      <button className="action-button" type="submit">Найти</button>
    </form>
    {!query ? (raw && <p role="alert">Проверьте поисковый запрос.</p>)
      : !users.data ? <RequestState {...users} />
      : users.data.items.length ? <><ul className="application-list">
        {users.data.items.map((user) => <UserRoles key={user.id} initial={user} csrfToken={csrfToken} onChange={onChange} />)}
      </ul><nav className="admin-tabs" aria-label="Страницы поиска">
        {page > 1 && <button onClick={() => setParams({ q: raw, page: String(page - 1) })}>Назад</button>}
        {users.data.hasNext && <button onClick={() => setParams({ q: raw, page: String(page + 1) })}>Далее</button>}
      </nav></>
      : <EmptyState title="Пользователи не найдены"><p>Проверьте имя, @username или Telegram ID.</p></EmptyState>}
  </>
}

function UserRoles({ initial, csrfToken, onChange }: {
  initial: AdminUser; csrfToken: string; onChange: (user: AdminUser) => void
}) {
  const [user, setUser] = useState(initial)
  const [saved, setSaved] = useState('')
  const [reason, setReason] = useState('')
  const { pending, error, run } = useAction()

  function change(role: UserRole, enabled: boolean) {
    void run(async () => {
      setSaved('')
      const updated = await mutateJson(`/api/admin/users/${user.id}/roles`, adminUserSchema, csrfToken, 'PUT', { role, enabled })
      setUser(updated)
      setSaved('Роли обновлены')
      onChange(updated)
    })
  }

  function changeState(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const input = changeUserStateSchema.safeParse({ suspended: user.state === 'active', reason })
    if (!input.success) return
    void run(async () => {
      setSaved('')
      const updated = await mutateJson(`/api/admin/users/${user.id}/state`, adminUserSchema, csrfToken, 'PUT', input.data)
      setUser(updated)
      setReason('')
      setSaved(updated.state === 'suspended' ? 'Аккаунт заблокирован' : 'Доступ восстановлен')
      onChange(updated)
    })
  }

  const message = error instanceof HttpError && error.code === 'last_admin'
    ? 'Нужен хотя бы один активный администратор.' : mutationError(error)

  return <li className="application-row admin-card">
    <header>
      <h2>{user.displayName}</h2>
      {user.telegramUsername && <p className="application-hint">@{user.telegramUsername}</p>}
      <p className="application-hint">ID RAYL {user.id}</p>
      <p className="application-hint">Telegram ID {user.telegramId} · {user.state === 'active' ? 'Активен' : 'Приостановлен'}</p>
      {user.roles.includes('founder') && <p className="application-hint">{roleNames.founder}{user.roles.includes('finance') ? ' · '+roleNames.finance : ''}</p>}
    </header>
    <fieldset className="application-form admin-role-list" disabled={pending || user.roles.includes('founder')}>
      <legend className="application-hint">Роли</legend>
      <div className="admin-role-options">
        {(['buyer', 'seller', 'expert', 'moderator', 'admin'] as const).map((role) => <label className="application-option" key={role}>
          <input type="checkbox" checked={user.roles.includes(role)}
            onChange={(event) => change(role, event.currentTarget.checked)} />
          {roleNames[role]}
        </label>)}
      </div>
    </fieldset>
    <details key={user.state}>
      <summary className="admin-card-link">{user.state === 'active' ? 'Заблокировать аккаунт' : 'Восстановить доступ'}</summary>
      <form className="application-form" onSubmit={changeState}>
        <label htmlFor={`user-state-${user.id}`}>Причина</label>
        <textarea id={`user-state-${user.id}`} value={reason} onChange={(event) => setReason(event.target.value)}
          maxLength={1000} required rows={2} disabled={pending} />
        <button type="submit" className="action-button secondary-action" disabled={pending || !reason.trim()}>
          {user.state === 'active' ? 'Подтвердить блокировку' : 'Подтвердить восстановление'}
        </button>
      </form>
    </details>
    <p className="application-hint" role="status">{pending ? 'Сохраняем…' : saved}</p>
    {!!error && <p className="application-error" role="alert">{message}</p>}
  </li>
}

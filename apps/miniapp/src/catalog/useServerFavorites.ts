import { useRef, useState } from 'react'
import { favoritesSchema, sessionSchema } from '@rayl/shared'
import type { Session, UserRole } from '@rayl/shared'
import { HttpError, useResource } from '../api'
import { loadSession } from '../telegram'
import type { Favorites } from './useFavorites'

export function useServerFavorites() {
  const session = useResource('/api/auth/session', sessionSchema, loadSession)
  const [roleUpdate, setRoleUpdate] = useState<{ source: Session; roles: UserRole[] }>()
  const identity = session.data && roleUpdate?.source === session.data
    ? { ...session.data, roles: roleUpdate.roles } : session.data
  const saved = useResource(session.data ? '/api/favorites' : null, favoritesSchema)
  const [error, setError] = useState<string>()
  const inFlight = useRef(new Set<string>())
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const ids = new Set(saved.data?.items.map(({ id }) => id))
  const guest = session.status === 401 || session.status === 403 || session.status === 409

  async function toggle(id: string) {
    if (!session.data || !saved.data || inFlight.current.has(id)) return
    const add = !ids.has(id)
    inFlight.current.add(id)
    setPending(new Set(inFlight.current))
    setError(undefined)
    try {
      const response = await fetch('/api/favorites/' + id, {
        method: add ? 'PUT' : 'DELETE',
        headers: { 'X-CSRF-Token': session.data.csrfToken },
        redirect: 'error',
      })
      if (!response.ok) throw new HttpError(response.status)
      saved.retry()
    } catch (failure) {
      if (failure instanceof HttpError && (failure.status === 401 || failure.status === 403)) {
        session.retry()
      }
      setError(failure instanceof HttpError && failure.status === 404
        ? 'Товар больше недоступен.' : 'Не удалось изменить избранное. Попробуйте ещё раз.')
    } finally {
      inFlight.current.delete(id)
      setPending(new Set(inFlight.current))
    }
  }

  const favorites: Favorites = {
    ids,
    toggle: (id) => { void toggle(id) },
    disabled: !saved.data,
    pending,
  }
  return {
    favorites, error, guest, session: { ...session, data: identity },
    updateRoles(roles: UserRole[]) {
      if (session.data) setRoleUpdate({ source: session.data, roles })
    },
    items: saved.data?.items,
    pending: session.pending || saved.pending,
    retry: () => {
      if (session.error || saved.status === 401) session.retry()
      else saved.retry()
    },
  }
}

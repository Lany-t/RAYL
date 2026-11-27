import { useCallback, useRef, useState } from 'react'
import { buyerLibrarySchema, buyerStateSchema, changeBuyerState, emptyBuyerState } from '@rayl/shared'
import type { BuyerCommand, Session } from '@rayl/shared'
import { demoMode, HttpError, mutateJson, mutationError, requestJson, useResource } from '../api'
import { toProduct } from './catalog'
import type { CatalogProduct } from './catalog'
import { demoProducts } from './demoProducts'

const endpoint = '/api/buyer/library'
const storageKey = 'rayl:demo:buyer-library'

function loadDemo() {
  try {
    return buyerStateSchema.parse(JSON.parse(localStorage.getItem(storageKey) ?? 'null'))
  } catch {
    return emptyBuyerState()
  }
}

export function useBuyerLibrary(session?: Session) {
  const accountId = session?.user.id
  const csrf = session?.csrfToken
  const remote = useResource(!demoMode && accountId ? endpoint : null, buyerLibrarySchema, undefined, accountId)
  const [local, setLocal] = useState(() => demoMode ? loadDemo() : emptyBuyerState())
  const currentDemo = useRef(local)
  const queue = useRef(Promise.resolve())
  const [changes, setChanges] = useState<{ accountId: string; data: NonNullable<typeof remote.data> }>()
  const [waiting, setWaiting] = useState(0)
  const [error, setError] = useState<string>()
  const data = changes?.accountId === accountId ? changes?.data ?? remote.data : remote.data

  const dispatch = useCallback((command: BuyerCommand) => {
    const silent = command.type === 'view'
    if (!silent) setError(undefined)
    if (demoMode) {
      const product = command.type === 'price' ? demoProducts.find(({ slug }) => slug === command.id) : undefined
      const changed = changeBuyerState(currentDemo.current, command, {
        price: product && { id: product.slug, price: product.price * 100, currency: 'RUB' },
        sellerLabel: command.type === 'follow' && command.kind === 'seller' ? '@' + command.value : undefined,
      })
      if (!changed) {
        setError('Достигнут лимит. Удалите один из сохранённых пунктов.')
        return
      }
      currentDemo.current = changed
      setLocal(changed)
      try {
        localStorage.setItem(storageKey, JSON.stringify(changed))
      } catch {
        if (!silent) setError('Браузер не смог сохранить изменения между запусками.')
      }
      return
    }
    if (!csrf || !accountId) return
    if (!silent) setWaiting((count) => count + 1)
    queue.current = queue.current.then(async () => {
      try {
        const data = await mutateJson(endpoint, buyerLibrarySchema, csrf, 'PUT', command)
        setChanges({ accountId, data })
      } catch (failure) {
        if (!silent) setError(failure instanceof HttpError && failure.code === 'preference_limit'
          ? 'Достигнут лимит. Удалите один из сохранённых пунктов.'
          : failure instanceof HttpError && failure.status === 404 ? 'Объявление больше недоступно.' : mutationError(failure))
      } finally {
        if (!silent) setWaiting((count) => count - 1)
      }
    })
  }, [accountId, csrf])

  const record = useCallback((id: string) => dispatch({ type: 'view', id }), [dispatch])
  const items: readonly CatalogProduct[] | undefined = demoMode ? demoProducts : data?.items.map(toProduct)

  function refresh() {
    if (!accountId || demoMode) return
    setError(undefined)
    setWaiting((count) => count + 1)
    queue.current = queue.current.then(async () => {
      try {
        setChanges({ accountId, data: await requestJson(endpoint, buyerLibrarySchema) })
      } catch {
        setError('Не удалось обновить сохранённые товары. Попробуйте ещё раз.')
      } finally {
        setWaiting((count) => count - 1)
      }
    })
  }

  return {
    state: demoMode ? local : data?.state,
    items,
    dispatch, record, error, busy: waiting > 0, readError: remote.error,
    retry: remote.retry, refresh,
  }
}

export type BuyerLibrary = ReturnType<typeof useBuyerLibrary>

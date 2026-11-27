import { useEffect, useRef, useState } from 'react'
import { apiErrorSchema } from '@rayl/shared'
import type { ApiErrorCode } from '@rayl/shared'

export const demoMode = import.meta.env.MODE === 'demo' || (import.meta.env.DEV && import.meta.env.MODE !== 'api')

export class HttpError extends Error {
  constructor(readonly status: number, readonly code?: ApiErrorCode) {
    super(`API status ${status}`)
  }
}

type Decoder<T> = { parse: (data: unknown) => T }

export async function requestJson<T>(url: string, schema: Decoder<T>, options?: RequestInit) {
  const response = await fetch(url, { ...options, redirect: 'error' })
  if (!response.ok) {
    const error = apiErrorSchema.safeParse(await response.json().catch(() => null))
    throw new HttpError(response.status, error.data?.code)
  }
  return schema.parse(await response.json())
}

export function mutateJson<T>(url: string, schema: Decoder<T>, csrfToken: string, method: 'POST' | 'PUT', payload: object) {
  return requestJson(url, schema, {
    method,
    headers: { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export function mutationError(error: unknown) {
  if (error instanceof HttpError) {
    if (error.status === 401) return 'Сессия истекла. Откройте мини-приложение заново из Telegram.'
    if (error.status === 403) return 'Действие недоступно для вашей роли.'
    if (error.status === 429) return 'Слишком много запросов. Повторите попытку чуть позже.'
  }
  return 'Не удалось выполнить действие. Попробуйте ещё раз.'
}

export function useAction() {
  const inFlight = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>()

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setPending(true)
    setError(undefined)
    try {
      await action()
    } catch (failure) {
      setError(failure)
    } finally {
      inFlight.current = false
      setPending(false)
    }
  }

  return { run, pending, error }
}

type Resource<T> = { data: T; error?: never } | { error: unknown; data?: never }

export function useResource<T>(url: string | null, schema: Decoder<T>, load = requestJson<T>, key?: string) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ url: string; key?: string; attempt: number; value: Resource<T>; lastData?: T }>()
  const current = result?.url === url && result.key === key && result.attempt === attempt ? result.value : undefined

  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    function save(value: Resource<T>) {
      if (!controller.signal.aborted && url) setResult((previous) => ({
        url, key, attempt, value,
        lastData: value.data ?? (previous?.url === url && previous.key === key ? previous.lastData : undefined),
      }))
    }
    void load(url, schema, { signal: controller.signal }).then(
      (data) => save({ data }), (error: unknown) => save({ error }),
    )
    return () => controller.abort()
  }, [url, schema, load, key, attempt])

  return {
    data: current?.data,
    lastData: result?.url === url && result.key === key ? result.lastData : undefined,
    error: current?.error,
    status: current?.error instanceof HttpError ? current.error.status : undefined,
    pending: !!url && !current,
    retry: () => setAttempt((value) => value + 1),
  }
}

import { useEffect, useRef, useState } from 'react'
import { demoProducts } from './demoProducts'

const storageKey = 'rayl:demo:favorites'

function readFavorites() {
  const legacyValue = localStorage.getItem(storageKey)
  let legacyIds: unknown
  try {
    legacyIds = JSON.parse(legacyValue ?? '[]')
  } catch {
    legacyIds = []
  }

  const ids = new Set<string>()
  for (const { slug } of demoProducts) {
    const flag = localStorage.getItem(`${storageKey}:${slug}`)
    if (flag === '1' || (flag === null && Array.isArray(legacyIds) && legacyIds.includes(slug))) {
      ids.add(slug)
    }
  }
  return ids
}

export function useFavorites() {
  const persistent = useRef(true)
  const [ids, setIds] = useState(() => {
    try {
      return readFavorites()
    } catch {
      return new Set<string>()
    }
  })

  useEffect(() => {
    function synchronize(event: StorageEvent) {
      if (!persistent.current) return
      if (event.key !== null && event.key !== storageKey && !event.key.startsWith(`${storageKey}:`)) return
      try {
        setIds(readFavorites())
      } catch {
        persistent.current = false
      }
    }

    window.addEventListener('storage', synchronize)
    return () => window.removeEventListener('storage', synchronize)
  }, [])

  function toggle(slug: string) {
    let next = new Set(ids)
    if (persistent.current) {
      try {
        next = readFavorites()
        localStorage.setItem(`${storageKey}:${slug}`, next.has(slug) ? '0' : '1')
      } catch {
        persistent.current = false
        next = new Set(ids)
      }
    }
    if (!next.delete(slug)) next.add(slug)
    setIds(next)
  }

  return { ids, toggle }
}

export type Favorites = ReturnType<typeof useFavorites> & {
  disabled?: boolean
  pending?: ReadonlySet<string>
}

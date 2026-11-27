import { useState } from 'react'

export function ApplicationVideo({ id, url }: { id: string; url: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <p className="application-hint">Не удалось загрузить видео. Обновите заявку и повторите попытку.</p>
  return <video className="application-video" src={`${url}/video/${id}`} controls playsInline
    preload="metadata" aria-label="Видео товара" onError={() => setFailed(true)} />
}

import { Copy, Heart, Share2 } from 'lucide-react'
import { useState } from 'react'
import type { MouseEvent } from 'react'
import { openInTelegram } from '../telegram'
import { BackLink } from './BackLink'
import type { Favorites } from './useFavorites'

export function handleExternalLink(event: MouseEvent<HTMLAnchorElement>) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  if (openInTelegram(event.currentTarget.href)) event.preventDefault()
}

export function ProductToolbar({ slug, name, favorites, verification }: {
  slug: string; name: string; favorites: Favorites; verification: boolean
}) {
  const [copyStatus, setCopyStatus] = useState<'copied' | 'manual'>()
  const url = new URL('/items/' + encodeURIComponent(slug), window.location.origin).href
  const shareUrl = 'https://t.me/share/url?' + new URLSearchParams({ url, text: name })
  const saved = favorites.ids.has(slug)

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('manual')
    }
  }

  return <header className="detail-toolbar">
    <div className="detail-toolbar-row">
      <BackLink origin={verification ? 'verification' : 'listing'} />
      <div className="detail-tools">
        <a href={shareUrl} target="_blank" rel="noreferrer" onClick={handleExternalLink}
          className="detail-tool" aria-label="Поделиться" title="Поделиться"><Share2 aria-hidden="true" /></a>
        <button type="button" className="detail-tool" aria-label="Скопировать ссылку" title="Скопировать ссылку"
          onClick={() => void copyLink()}><Copy aria-hidden="true" /></button>
        <button type="button" className="detail-tool detail-favorite" aria-pressed={saved}
          aria-label={saved ? 'Убрать из избранного' : 'В избранное'}
          title={saved ? 'Убрать из избранного' : 'В избранное'}
          disabled={favorites.disabled || favorites.pending?.has(slug)} onClick={() => favorites.toggle(slug)}>
          <Heart aria-hidden="true" />
        </button>
      </div>
    </div>
    <p className="detail-feedback" role="status">
      {copyStatus === 'copied' ? 'Ссылка скопирована' : copyStatus === 'manual' ? 'Скопируйте ссылку вручную' : null}
    </p>
    {copyStatus === 'manual' && <input className="detail-share-url" aria-label="Ссылка на товар" readOnly value={url}
      onFocus={(event) => event.currentTarget.select()} />}
  </header>
}

import { createReportSchema, reportReceiptSchema } from '@rayl/shared'
import type { ListingDetail } from '@rayl/shared'
import { ChevronDown, Flag } from 'lucide-react'
import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { HttpError, mutateJson, mutationError, useAction } from '../api'

export function ListingReport({ listing, csrfToken, reload }: {
  listing: ListingDetail; csrfToken: string; reload: () => void
}) {
  const submission = useRef<{ id: string; reason: string }>(undefined)
  const summary = useRef<HTMLElement>(null)
  const [sent, setSent] = useState(false)
  const { pending, error, run } = useAction()
  const changed = error instanceof HttpError && (error.status === 404 || error.status === 409)
  const message = changed ? 'Публикация изменилась. Обновите карточку товара.' : mutationError(error)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const field = event.currentTarget.elements.namedItem('reason') as HTMLTextAreaElement
    const reason = field.value.trim()
    const id = submission.current?.reason === reason ? submission.current.id : crypto.randomUUID()
    const parsed = createReportSchema.safeParse({ id, publicationId: listing.publicationId, reason })
    if (!parsed.success) {
      field.setCustomValidity('Укажите причину жалобы.')
      field.reportValidity()
      return
    }
    void run(async () => {
      submission.current = { id, reason }
      await mutateJson(`/api/listings/${listing.id}/reports`, reportReceiptSchema, csrfToken, 'POST', parsed.data)
      summary.current?.focus()
      setSent(true)
    })
  }

  return <details className="review listing-report">
    <summary ref={summary}><Flag aria-hidden="true" />Пожаловаться на объявление<ChevronDown aria-hidden="true" /></summary>
    <p role="status" className="application-hint">{sent ? 'Жалоба отправлена на рассмотрение.' : ''}</p>
    {!sent && <form className="application-form admin-inline-form" onSubmit={submit}>
      <fieldset disabled={pending || changed}>
        <label>Причина жалобы
          <textarea name="reason" rows={3} maxLength={1000} required
            onInput={(event) => event.currentTarget.setCustomValidity('')} />
        </label>
        <button className="action-button" type="submit">{pending ? 'Отправляем…' : 'Отправить жалобу'}</button>
      </fieldset>
      {!!error && <p className="application-error" role="alert">{message}</p>}
      {changed && <button type="button" className="action-button secondary-action" onClick={reload}>Обновить карточку</button>}
    </form>}
  </details>
}

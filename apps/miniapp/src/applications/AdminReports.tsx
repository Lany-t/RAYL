import { adminReportSchema, adminReportsSchema, reportDecisionSchema } from '@rayl/shared'
import type { AdminReport } from '@rayl/shared'
import { ChevronDown } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { HttpError, mutateJson, mutationError, useAction, useResource } from '../api'
import { Pagination, parsePage } from '../catalog/Pagination'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'

const decisionNames = { keep: 'Публикация оставлена', withdraw: 'Публикация снята' }
const dateTime = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' })

export function AdminReports({ csrfToken }: { csrfToken: string }) {
  const [params] = useSearchParams()
  const state = params.get('state') === 'resolved' ? 'resolved' : 'open'
  const page = parsePage(params.get('page'))

  return <>
    <nav className="admin-tabs admin-queue-tabs" aria-label="Статус жалоб">
      <Link to="/admin/reports" aria-current={state === 'open' ? 'page' : undefined}>Открытые</Link>
      <Link to="/admin/reports?state=resolved" aria-current={state === 'resolved' ? 'page' : undefined}>История</Link>
    </nav>
    <ReportList key={`${state}:${page}`} state={state} page={page} csrfToken={csrfToken} />
  </>
}

function ReportList({ state, page, csrfToken }: { state: 'open' | 'resolved'; page: number; csrfToken: string }) {
  const reports = useResource(`/api/admin/reports?state=${state}&page=${page}`, adminReportsSchema)
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set())
  const data = reports.status === 401 || reports.status === 403 ? undefined : reports.data ?? reports.lastData
  const items = data?.items.filter(({ id }) => !closed.has(id)) ?? []

  function save(id: string) {
    setClosed((previous) => new Set(previous).add(id))
    reports.retry()
  }

  return <>
    <p className="application-hint" role="status">{closed.size ? 'Решение сохранено' : ''}</p>
    {!data ? <RequestState {...reports} /> : <>
      {!!reports.error && <div className="application-error">
        <p role="alert">Не удалось обновить очередь.</p>
        <button type="button" className="action-button secondary-action" onClick={reports.retry}>Повторить обновление</button>
      </div>}
      {items.length ? <ul className="application-list">
        {items.map((report) => <li key={report.id} className="application-row admin-card">
          <header>
            <h2>{report.model || 'Объявление'}</h2>
            <p className="application-hint">{report.reporter.displayName} · <ReportDate value={report.createdAt} /></p>
          </header>
          <p className="application-note">{report.reason}</p>
          {state === 'open' && <Link className="admin-card-link" to={`/items/${report.listingId}`}
            state={{ returnTo: page > 1 ? `/admin/reports?page=${page}` : '/admin/reports' }}>
            Открыть текущую карточку
          </Link>}
          {report.decision ? <section className="application-section">
            <h3>{report.publicationId && report.decision.outcome
              ? decisionNames[report.decision.outcome] : 'Жалоба рассмотрена'}</h3>
            <p className="application-note">{report.decision.reason}</p>
            <p className="application-hint"><ReportDate value={report.decision.decidedAt} /></p>
          </section> : state === 'open' && <ReportDecision report={report} csrfToken={csrfToken}
            onSave={() => save(report.id)} reload={reports.retry} />}
        </li>)}
      </ul> : <EmptyState title={state === 'open' ? 'Открытых жалоб нет' : 'История пока пуста'}>
        <p>{state === 'open' ? 'Новые жалобы появятся здесь.' : 'Здесь сохраняются решения по жалобам.'}</p>
      </EmptyState>}
      <Pagination page={page} hasNext={data.hasNext} label="Страницы жалоб" />
    </>}
  </>
}

function ReportDate({ value }: { value: AdminReport['createdAt'] }) {
  return <time dateTime={value}>{dateTime.format(new Date(value))}</time>
}

function ReportDecision({ report, csrfToken, onSave, reload }: {
  report: AdminReport; csrfToken: string; onSave: () => void; reload: () => void
}) {
  const { run, pending, error } = useAction()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const parsed = reportDecisionSchema.safeParse({ outcome: fields.get('outcome'), reason: fields.get('reason') })
    if (!parsed.success) {
      const reason = event.currentTarget.elements.namedItem('reason') as HTMLTextAreaElement
      reason.setCustomValidity('Укажите причину решения.')
      reason.reportValidity()
      return
    }
    void run(async () => {
      await mutateJson(`/api/admin/reports/${report.id}/decision`, adminReportSchema, csrfToken, 'PUT', parsed.data)
      onSave()
    })
  }

  const alreadyDecided = error instanceof HttpError && error.code === 'report_decided'
  const changed = error instanceof HttpError && (error.status === 409 || error.status === 404)
  const message = alreadyDecided ? 'Жалобу уже рассмотрели.'
    : changed ? 'Данные жалобы изменились. Обновите очередь.' : mutationError(error)

  return <details className="review admin-disclosure">
    <summary>Рассмотреть жалобу<ChevronDown aria-hidden="true" /></summary>
    <form className="application-form admin-inline-form" onSubmit={submit}>
      <fieldset disabled={pending || changed}>
        <label>Решение
          <select name="outcome" defaultValue="" required>
            <option value="" disabled>Выберите решение</option>
            <option value="keep">{report.publicationId ? 'Оставить публикацию из жалобы' : 'Закрыть жалобу'}</option>
            {report.publicationId && <option value="withdraw">Снять публикацию из жалобы</option>}
          </select>
        </label>
        <label>Причина решения
          <textarea name="reason" rows={3} maxLength={1000} required
            onInput={(event) => event.currentTarget.setCustomValidity('')} />
        </label>
        <button className="action-button" type="submit">{pending ? 'Сохраняем…' : 'Сохранить решение'}</button>
      </fieldset>
      {!!error && <p className="application-error" role="alert">{message}</p>}
      {changed && <button type="button" className="action-button secondary-action" onClick={reload}>Обновить очередь</button>}
    </form>
  </details>
}

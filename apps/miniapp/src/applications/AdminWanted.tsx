import { wantedPageSchema, wantedSchema } from '@rayl/shared'
import type { WantedModeration } from '@rayl/shared'
import { useSearchParams } from 'react-router-dom'
import { mutateJson, useAction, useResource } from '../api'
import { Pagination, parsePage } from '../catalog/Pagination'
import { wantedError, WantedRequestCopy } from '../catalog/WantedBoard'
import { RequestState } from '../components/RequestState'

export function AdminWanted({ csrfToken }: { csrfToken: string }) {
  const [params, setParams] = useSearchParams()
  const open = params.get('status') === 'open'
  const page = parsePage(params.get('page'))
  const url = '/api/admin/wanted'
  const queue = useResource(url + '?' + new URLSearchParams({ status: open ? 'open' : 'pending', page: String(page) }), wantedPageSchema)
  const action = useAction()

  function decide(id: string, decision: WantedModeration) {
    void action.run(async () => {
      await mutateJson(url + '/' + id, wantedSchema, csrfToken, 'PUT', { decision })
      queue.retry()
    })
  }

  return <>
    <h2>Запросы покупателей</h2>
    <div className="buyer-tools wanted-nav">
      <button type="button" className="buyer-button" aria-pressed={!open} onClick={() => setParams({})}>На модерации</button>
      <button type="button" className="buyer-button" aria-pressed={open} onClick={() => setParams({ status: 'open' })}>Опубликованные</button>
    </div>
    {action.error !== undefined && <p role="alert">{wantedError(action.error)}</p>}
    {queue.data ? <>
      {queue.data.items.length ? queue.data.items.map((request) => <section className="application-section" key={request.id}>
        <h3>{request.title}</h3>
        <WantedRequestCopy request={request} />
        <div className="buyer-tools">
          {!open && <button type="button" className="buyer-button" disabled={action.pending}
            onClick={() => decide(request.id, 'open')}>Опубликовать запрос</button>}
          <button type="button" className="buyer-button" disabled={action.pending}
            onClick={() => decide(request.id, 'rejected')}>{open ? 'Снять с витрины' : 'Отклонить запрос'}</button>
        </div>
      </section>) : <p>Запросов в этом разделе пока нет.</p>}
      <Pagination page={page} hasNext={queue.data.hasNext} label="Страницы запросов" />
    </> : <RequestState {...queue} />}
  </>
}

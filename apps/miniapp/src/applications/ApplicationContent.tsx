import { ArrowLeft, ImageOff } from 'lucide-react'
import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { Application, ApplicationStatus, ApplicationSummary } from '@rayl/shared'
import { photoChecklist } from '@rayl/shared'
import { HttpError } from '../api'
import { categories, formatPrice } from '../catalog/catalog'
import { verificationMethods } from '../catalog/VerificationHistory'
import { useTelegramBackButton } from '../telegram'
import { applicationError } from './applicationApi'

export const applicationStatuses: Record<ApplicationStatus, string> = {
  draft: 'Черновик', submitted: 'Подано', in_review: 'На проверке',
  changes_requested: 'Нужны дополнения', approved: 'Одобрено', rejected: 'Отклонено',
}

const checkDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeZone: 'UTC' })

export function applicationTitle(application: ApplicationSummary) {
  return application.model || 'Заявка без названия'
}

export function ApplicationMeta({ application }: { application: ApplicationSummary }) {
  const { revisionNumber, publishedRevisionNumber, status } = application
  return <div className="application-meta">
    <span className="application-status" data-status={status}>{applicationStatuses[status]}</span>
    <span>Ревизия {revisionNumber}</span>
    {publishedRevisionNumber !== null && <span className="publication-status">В каталоге · ревизия {publishedRevisionNumber}</span>}
  </div>
}

export function ApplicationBack({ to, children }: { to: string; children: ReactNode }) {
  const navigate = useNavigate()
  const back = useCallback(() => { void navigate(to, { replace: true }) }, [navigate, to])
  useTelegramBackButton(back)
  return <Link to={to} className="back-link" replace><ArrowLeft aria-hidden="true" />{children}</Link>
}

export function ActionError({ error, reload }: { error: unknown; reload: () => void }) {
  if (!error) return null
  return <div className="application-error">
    <p role="alert">{applicationError(error)}</p>
    {error instanceof HttpError && error.status === 409 && <button type="button" className="action-button secondary-action" onClick={reload}>
      Обновить данные
    </button>}
  </div>
}

export function ApplicationDetails({ fields }: { fields: Application['fields'] }) {
  const category = categories.find(({ id }) => id === fields.category)?.label
  return <section className="application-section">
    <h2>Данные товара</h2>
    <dl className="application-details">
      {[
        ['Категория', category], ['Цена', fields.priceKopecks === null ? null : formatPrice(fields.priceKopecks / 100)],
        ['Размер', fields.size], ['Состояние', fields.condition], ['Город', fields.city],
        ['Метки', fields.tags.join(', ')], ['Ссылка продавца', fields.sellerUrl],
        ['Описание товара', fields.description],
        ['Отправка вне Авито', fields.shipsOutsideAvito == null ? null : fields.shipsOutsideAvito ? 'Да' : 'Нет'],
      ].filter(([, value]) => value).map(([label, value]) => <div key={label}>
        <dt>{label}</dt><dd>{value}</dd>
      </div>)}
    </dl>
  </section>
}

function PrivatePhoto({ url, number }: { url: string; number: number }) {
  const [failed, setFailed] = useState(false)
  return <div className="product-media">
    {failed ? <div className="product-image-fallback"><ImageOff aria-hidden="true" />Фото {number} недоступно</div>
      : <a href={url} target="_blank" rel="noreferrer">
        <img src={url} alt={`Открыть фото ${number}`} loading="lazy" decoding="async" onError={() => setFailed(true)} />
      </a>}
  </div>
}

export function ApplicationPhotos({ photos, url, renderAction }: {
  photos: Application['photos']; url: string; renderAction?: (id: string, number: number) => ReactNode
}) {
  if (!photos.length) return <p className="application-hint">Фотографии пока не добавлены.</p>
  return <ul className="application-photos">
    {photos.map(({ id }, index) => <li key={id}>
      <PrivatePhoto url={`${url}/photos/${id}`} number={index + 1} />
      <span className="application-hint">Фото {index + 1}</span>
      {renderAction?.(id, index + 1)}
    </li>)}
  </ul>
}

export function ApplicationDecision({ decision, revisionNumber }: {
  decision: NonNullable<Application['decision']>; revisionNumber?: number
}) {
  return <section className="application-section application-decision">
    <h2>{revisionNumber === undefined ? 'Решение эксперта' : `Запрос эксперта по ревизии ${revisionNumber}`}</h2>
    <p className="application-hint"><time dateTime={decision.date}>{checkDate.format(new Date(decision.date))}</time> · {verificationMethods[decision.method]}</p>
    <p className="application-hint">{decision.checklistVersion === photoChecklist.version ? photoChecklist.label : 'Чек-лист'} · версия {decision.checklistVersion}</p>
    <p><strong>{applicationStatuses[decision.result]}</strong></p>
    {decision.note && <p className="application-note">{decision.note}</p>}
    {decision.features.length > 0 && <div>
      <h3>Проверенные признаки</h3>
      <ul>{decision.features.map((feature) => <li key={feature}>{feature}</li>)}</ul>
    </div>}
    {decision.limitations && <div>
      <h3>Ограничения</h3><p className="application-note">{decision.limitations}</p>
    </div>}
  </section>
}

import { photoChecklist, reviewDecisionSchema, videoReviewLimitations } from '@rayl/shared'
import type { Application } from '@rayl/shared'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { changeApplication, useApplicationAction } from './applicationApi'
import { ActionError, ApplicationDecision, ApplicationDetails, ApplicationMeta, ApplicationPhotos, applicationTitle } from './ApplicationContent'
import { ApplicationVideo } from './ApplicationVideo'

type Props = { initial: Application; csrfToken: string; url: string; reload: () => void }

export function ExpertReview({ initial, csrfToken, url, reload }: Props) {
  const [application, setApplication] = useState(initial)
  const [result, setResult] = useState('')
  const [reviewedVideo, setReviewedVideo] = useState(false)
  const action = useApplicationAction()
  const { decision, fields, photos, video, status, version } = application
  const approving = result === 'approved'

  function decide(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void action.run(async () => {
      const features = data.getAll('features')
      if (approving && !features.length) throw 'Для одобрения отметьте хотя бы один проверенный признак.'
      const note = String(data.get('note') ?? '').trim()
      if (!note) throw 'Добавьте текст решения.'
      const payload = reviewDecisionSchema.safeParse({
        version, checklistVersion: photoChecklist.version, features, result, note,
        limitations: String(data.get('limitations') ?? '').trim() || null,
        publicPhotoIds: approving ? data.getAll('publicPhotoIds') : [],
        reviewedVideo: reviewedVideo || undefined,
        publicVideoId: approving && reviewedVideo && data.has('publishVideo') ? video?.id : undefined,
      })
      if (!payload.success) throw 'Проверьте решение и заполненные поля.'
      setApplication(await changeApplication(`${url}/decision`, csrfToken, 'POST', payload.data))
    })
  }

  return <div className="application-page">
    <header className="application-heading">
      {application.brand && <p className="application-hint">{application.brand}</p>}
      <h1>{applicationTitle(application)}</h1>
      <ApplicationMeta application={application} />
    </header>
    {decision && <ApplicationDecision decision={decision} />}
    <ApplicationDetails fields={fields} />
    <section className="application-section">
      <h2>Материалы проверки</h2>
      <ApplicationPhotos photos={photos} url={url} />
      {video && <ApplicationVideo key={video.id} id={video.id} url={url} />}
    </section>
    {status === 'in_review' && <form className="application-form" onSubmit={decide}>
      <fieldset className="application-section" disabled={action.pending}>
        <legend>{photoChecklist.label}</legend>
        <p className="application-hint">Версия {photoChecklist.version}</p>
        <div className="application-options">
          {photoChecklist.features.map(({ id, label }) => <label key={id} className="application-option">
            <input type="checkbox" name="features" value={id} />{label}
          </label>)}
        </div>
      </fieldset>
      {video && <fieldset className="application-section" disabled={action.pending}>
        <legend>Проверка по видео</legend>
        <label className="application-option">
          <input type="checkbox" checked={reviewedVideo} onChange={(event) => setReviewedVideo(event.currentTarget.checked)} />
          Видео использовано при проверке
        </label>
      </fieldset>}
      <fieldset className="application-section" disabled={action.pending}>
        <legend>Ограничения проверки</legend>
        <p>{reviewedVideo ? videoReviewLimitations : photoChecklist.limitations}</p>
        <label>Дополнительные ограничения <span className="application-hint">по желанию</span>
          <textarea name="limitations" rows={3} maxLength={1000} />
        </label>
      </fieldset>
      <fieldset className="application-section" disabled={action.pending}>
        <legend>Заключение</legend>
        <label>Решение
          <select required value={result} onChange={(event) => setResult(event.currentTarget.value)}>
            <option value="">Выберите решение</option>
            <option value="changes_requested">Запросить дополнения</option>
            <option value="approved">Одобрить</option>
            <option value="rejected">Отклонить</option>
          </select>
        </label>
        <label>{approving ? 'Резюме для публикации' : result === 'changes_requested'
          ? 'Что нужно дополнить' : result === 'rejected' ? 'Причина отклонения' : 'Текст решения'}
          <textarea name="note" required rows={4} maxLength={2000} />
        </label>
      </fieldset>
      {approving && photos.length > 0 && <fieldset className="application-section" disabled={action.pending}>
        <legend>Фото для публикации</legend>
        <p className="application-hint">Выберите фото из материалов выше. Если оставить выбор пустым, карточка появится без фото.</p>
        <div className="application-options">
          {photos.map(({ id }, index) => <label key={id} className="application-option">
            <input type="checkbox" name="publicPhotoIds" value={id} />Опубликовать фото {index + 1}
          </label>)}
        </div>
      </fieldset>}
      {approving && video && reviewedVideo && <fieldset className="application-section" disabled={action.pending}>
        <legend>Видео для покупателей</legend>
        <label className="application-option">
          <input type="checkbox" name="publishVideo" />Опубликовать видео
        </label>
      </fieldset>}
      <button type="submit" className="action-button" disabled={action.pending}>Зафиксировать решение</button>
    </form>}
    <ActionError error={action.error} reload={reload} />
    <p className="application-hint" role="status">{action.pending ? 'Сохраняем…' : ''}</p>
  </div>
}

import { ChevronDown, ClipboardCheck, FileSearch } from 'lucide-react'
import type { ListingDetail } from '@rayl/shared'

const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeZone: 'UTC' })
export const verificationMethods = {
  photo: 'Дистанционно, по фото',
  photo_video: 'Дистанционно, по фото и видео',
  in_person: 'Физический осмотр',
}

export function VerificationHistory({ history, checkId }: { history?: ListingDetail['history']; checkId?: string }) {
  if (!history) return <>
    <section className="verification-demo" aria-labelledby="verification-demo-title">
      <FileSearch aria-hidden="true" />
      <div>
        <h2 id="verification-demo-title">Экспертиза не проводилась</h2>
        <p>Это демо-лот. У него нет заключения эксперта и материалов проверки.</p>
      </div>
    </section>
    <section className="verification-guide">
      <h2>Что проверяют по фото</h2>
      <ul>
        <li>Маркировку и бирки</li>
        <li>Швы, материалы и фурнитуру</li>
        <li>Соответствие деталей модели</li>
      </ul>
    </section>
    <section className="verification-limitations">
      <h2>Ограничения метода</h2>
      <p>По фото можно оценить только то, что видно в кадре. Физический осмотр проводится отдельно.</p>
    </section>
  </>

  return (
    <details className="review verification-history" open>
      <summary><ClipboardCheck aria-hidden="true" />История проверки<ChevronDown aria-hidden="true" /></summary>
      {checkId && <p className="verification-id">ID проверки <code>{checkId}</code></p>}
      {history.length ? history.map((check, index) => (
        <div className="review-copy" key={check.date + index}>
          <p className="verification-record-date"><time dateTime={check.date}>{dateFormat.format(new Date(check.date))}</time> · {verificationMethods[check.method]}</p>
          <p><strong>Одобрено к публикации</strong></p>
          {check.summary && <p>{check.summary}</p>}
          {check.features.length > 0 && <>
            <p><strong>Проверенные признаки</strong></p>
            <ul>{check.features.map((feature, index) => <li key={index}>{feature}</li>)}</ul>
          </>}
          <p><strong>Ограничения</strong></p>
          <p>{check.limitations || 'Не указаны.'}</p>
          {check.materials.some(({ mimeType }) => mimeType.startsWith('image/')) && <div className="verification-materials">
            {check.materials.filter(({ mimeType }) => mimeType.startsWith('image/')).map(({ url }, index) =>
              <a key={url} href={url} target="_blank" rel="noreferrer">
                <img src={url} alt={`Материал проверки ${index + 1}`} loading="lazy" />
              </a>,
            )}
          </div>}
        </div>
      )) : <div className="review-copy"><p>Сведения о проверке недоступны.</p></div>}
    </details>
  )
}

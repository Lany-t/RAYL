import { draftFieldsSchema, listingDescriptionMax, photoLimits, videoLimits } from '@rayl/shared'
import type { Application, DraftFields } from '@rayl/shared'
import { Camera, Copy, Video } from 'lucide-react'
import { useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { categories, formatPrice } from '../catalog/catalog'
import { changeApplication, useApplicationAction } from './applicationApi'
import { ActionError, ApplicationDecision, ApplicationDetails, ApplicationMeta, ApplicationPhotos, applicationTitle } from './ApplicationContent'
import { ApplicationVideo } from './ApplicationVideo'

type Props = { initial: Application; csrfToken: string; url: string; reload: () => void }
type SellerCommand = 'submit' | 'revise' | 'publish' | 'withdraw'
const priceDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeZone: 'Europe/Moscow' })

const copyFields = [
  { name: 'model', label: 'Модель', max: 120 },
  { name: 'brand', label: 'Бренд', max: 120 },
  { name: 'size', label: 'Размер', max: 40 },
  { name: 'condition', label: 'Состояние', max: 120 },
  { name: 'city', label: 'Город', max: 120 },
] as const

function readDraft(data: FormData) {
  const text = (name: string) => String(data.get(name) ?? '').trim()
  const price = text('price').replace(',', '.')
  const delivery = text('shipsOutsideAvito')
  if (price && !/^\d+(\.\d{1,2})?$/.test(price)) throw 'Укажите цену в рублях с точностью до двух знаков после запятой.'
  const parsed = draftFieldsSchema.safeParse({
    model: text('model') || null,
    brand: text('brand') || null,
    category: text('category') || null,
    priceKopecks: price ? Math.round(Number(price) * 100) : null,
    size: text('size') || null,
    condition: text('condition') || null,
    city: text('city') || null,
    tags: text('tags').split(',').map((tag) => tag.trim()).filter(Boolean),
    sellerUrl: text('sellerUrl') || null,
    description: text('description') || null,
    shipsOutsideAvito: delivery === '' ? null : delivery === 'yes',
  })
  if (!parsed.success) {
    if (parsed.error.issues.some(({ path }) => path[0] === 'sellerUrl')) throw 'Укажите HTTPS-ссылку продавца.'
    if (parsed.error.issues.some(({ path }) => path[0] === 'priceKopecks')) throw 'Допустимая цена от 0,01 до 1 000 000 000 ₽.'
    if (parsed.error.issues.some(({ path }) => path[0] === 'tags')) throw 'Добавьте до 12 меток длиной не более 40 символов каждая.'
    throw 'Проверьте значения полей.'
  }
  return parsed.data
}

export function SellerApplication({ initial, csrfToken, url, reload }: Props) {
  const [application, setApplication] = useState(initial)
  const [notice, setNotice] = useState('')
  const [uploadingVideo, setUploadingVideo] = useState(false)
  const [confirmSold, setConfirmSold] = useState(false)
  const copyId = useRef<string>(undefined)
  const navigate = useNavigate()
  const action = useApplicationAction()
  const { fields, status, photos, video, version, decision, previousDecision, publishedRevisionNumber,
    revisionId, revisionNumber, sellerHosts, availability, priceHistory, moderationReason } = application
  const isDraft = status === 'draft'
  const canRevise = status === 'changes_requested' || status === 'approved' || status === 'rejected'
  const canPublish = status === 'approved' && publishedRevisionNumber !== revisionNumber && !moderationReason

  function run(update: () => Promise<void>) {
    void action.run(async () => {
      setNotice('')
      await update()
    })
  }

  function commandVersion(command: SellerCommand, currentVersion: number) {
    return changeApplication(`${url}/${command}`, csrfToken, 'POST', { version: currentVersion })
  }

  function command(command: SellerCommand) {
    run(async () => {
      setApplication(await commandVersion(command, version))
    })
  }

  function duplicate() {
    run(async () => {
      copyId.current ??= crypto.randomUUID()
      const copy = await changeApplication(`${url}/duplicate`, csrfToken, 'POST', { id: copyId.current })
      await navigate('/applications/' + copy.id)
    })
  }

  function setAvailability(availability: NonNullable<Application['availability']>) {
    run(async () => {
      setApplication(await changeApplication(`${url}/availability`, csrfToken, 'POST', { version, availability }))
      setConfirmSold(false)
      setNotice(availability === 'sold' ? 'Товар перенесён в архив.' : 'Наличие обновлено.')
    })
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const send = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'submit'

    run(async () => {
      const draft = readDraft(data)
      if (send && (!readyToSubmit(draft) || photos.length === 0)) {
        throw 'Для подачи заполните обязательные поля и добавьте хотя бы одно фото.'
      }
      const saved = JSON.stringify(draft) === JSON.stringify(fields) ? application
        : await changeApplication(url, csrfToken, 'PUT', { version, fields: draft })
      setApplication(saved)
      if (send) setApplication(await commandVersion('submit', saved.version))
      else setNotice('Черновик сохранён.')
    })
  }

  function upload(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''
    if (!files.length) return
    run(async () => {
      if (files.length + photos.length > photoLimits.count) throw `Можно добавить до ${photoLimits.count} фотографий.`
      if (files.some((file) => file.size > photoLimits.bytes)) throw 'Каждое фото должно быть не больше 8 МБ.'
      let currentVersion = version
      for (const file of files) {
        const updated = await changeApplication(`${url}/photos?version=${currentVersion}`, csrfToken, 'POST', file)
        currentVersion = updated.version
        setApplication(updated)
      }
      setNotice(files.length === 1 ? 'Фото добавлено.' : 'Фотографии добавлены.')
    })
  }

  function removePhoto(assetId: string) {
    run(async () => {
      setApplication(await changeApplication(`${url}/photos/${assetId}`, csrfToken, 'DELETE', { version }))
      setNotice('Фото удалено из черновика.')
    })
  }

  function uploadVideo(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    run(async () => {
      if (file.size > videoLimits.bytes) throw 'Видео должно быть не больше 32 МБ.'
      setUploadingVideo(true)
      try {
        setApplication(await changeApplication(`${url}/video?version=${version}`, csrfToken, 'POST', file))
        setNotice('Видео добавлено.')
      } finally {
        setUploadingVideo(false)
      }
    })
  }

  function removeVideo(assetId: string) {
    run(async () => {
      setApplication(await changeApplication(`${url}/video/${assetId}`, csrfToken, 'DELETE', { version }))
      setNotice('Видео удалено из черновика.')
    })
  }

  const photoSection = <section className="application-section">
    <h2>Фотографии</h2>
    {isDraft && <p className="application-hint">До {photoLimits.count} фото, не больше 8 МБ каждое. JPEG, PNG или WebP.</p>}
    <ApplicationPhotos photos={photos} url={url} renderAction={isDraft ? (id, number) =>
      <button type="button" className="action-button secondary-action" disabled={action.pending} onClick={() => removePhoto(id)}>
        Удалить фото {number}
      </button> : undefined} />
    {isDraft && photos.length < photoLimits.count && <label className="upload-button action-button secondary-action">
      <input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={upload} disabled={action.pending} />
      <Camera aria-hidden="true" />Добавить фото
    </label>}
  </section>
  const videoSection = (isDraft || video) && <section className="application-section">
    <h2>Видео товара</h2>
    {video ? <>
      <ApplicationVideo key={video.id} id={video.id} url={url} />
      {isDraft && <button type="button" className="action-button secondary-action" disabled={action.pending}
        onClick={() => removeVideo(video.id)}>Удалить видео</button>}
    </> : <>
      <p className="application-hint" id="video-hint">
        Покажите бирки, маркировку и детали вещи. Один ролик MP4 или MOV до 1 минуты и 32 МБ. Звук удаляется.
      </p>
      <label className="upload-button action-button secondary-action">
        <input type="file" accept=".mp4,.mov,video/mp4,video/quicktime" aria-describedby="video-hint" onChange={uploadVideo}
          disabled={action.pending} />
        <Video aria-hidden="true" />Добавить видео
      </label>
    </>}
  </section>

  return <div className="application-page">
    <header className="application-heading">
      {application.brand && <p className="application-hint">{application.brand}</p>}
      <h1>{applicationTitle(application)}</h1>
      <ApplicationMeta application={application} />
      {availability === 'sold' && <p className="availability-label">Продано</p>}
    </header>
    {decision && <ApplicationDecision decision={decision} />}
    {previousDecision && <ApplicationDecision decision={previousDecision.decision} revisionNumber={previousDecision.revisionNumber} />}
    {isDraft ? <form className="application-form" key={revisionId} onSubmit={save}>
      <fieldset disabled={action.pending} className="application-section">
        <legend>Данные товара</legend>
        <p className="application-hint">Для подачи заполните обязательные поля и добавьте хотя бы одно фото.</p>
        <div className="application-fields">
          {copyFields.map(({ name, label, max }) => <label key={name}>{label}
            <input name={name} maxLength={max} defaultValue={fields[name] ?? ''} />
          </label>)}
          <label>Категория
            <select name="category" defaultValue={fields.category ?? ''}>
              <option value="">Выберите категорию</option>
              {categories.filter(({ id }) => id !== 'all').map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label>Цена в ₽
            <input name="price" inputMode="decimal" maxLength={14} defaultValue={fields.priceKopecks === null ? '' : fields.priceKopecks / 100} />
          </label>
          <label>Метки <span className="application-hint">необязательно, через запятую</span>
            <input name="tags" defaultValue={fields.tags.join(', ')} maxLength={502} />
          </label>
          <label className="application-field-wide">Ссылка продавца
            <input name="sellerUrl" type="url" maxLength={2048} defaultValue={fields.sellerUrl ?? ''} aria-describedby="seller-hosts" />
            <span id="seller-hosts" className="application-hint">{sellerHosts.length ? `Разрешены ссылки на ${sellerHosts.join(', ')}.` : 'Площадки для публикаций пока недоступны.'}</span>
          </label>
          <label className="application-field-wide">Описание товара <span className="application-hint">необязательно</span>
            <textarea name="description" maxLength={listingDescriptionMax} rows={4} defaultValue={fields.description ?? ''} />
          </label>
          <label className="application-field-wide">Отправка вне Авито <span className="application-hint">необязательно</span>
            <select name="shipsOutsideAvito" defaultValue={fields.shipsOutsideAvito == null ? '' : fields.shipsOutsideAvito ? 'yes' : 'no'}>
              <option value="">Не указана</option>
              <option value="yes">Готов отправить</option>
              <option value="no">Не отправляю</option>
            </select>
          </label>
        </div>
      </fieldset>
      {photoSection}
      {videoSection}
      <div className="application-actions">
        <button type="submit" value="save" className="action-button secondary-action" disabled={action.pending}>Сохранить черновик</button>
        <button type="submit" value="submit" className="action-button" disabled={action.pending}>Отправить на проверку</button>
      </div>
    </form> : <>
      <ApplicationDetails fields={fields} />
      {photoSection}
      {videoSection}
    </>}
    {(canPublish || canRevise || publishedRevisionNumber !== null || moderationReason) && <section className="application-section">
      <h2>Публикация</h2>
      {moderationReason && <div className="application-error">
        <strong>Публикация заблокирована администратором</strong>
        <p className="application-note">{moderationReason}</p>
      </div>}
      {canPublish && <p className="application-hint">Имя продавца будет видно покупателям. Изменить его можно в
        <Link className="legal-document-link" to="/applications/profile">профиле продавца</Link>.
      </p>}
      <div className="application-actions">
        {canPublish && <button type="button" className="action-button" disabled={action.pending} onClick={() => command('publish')}>
          {publishedRevisionNumber === null ? (availability === 'sold' ? 'Вернуть в продажу' : 'Опубликовать') : 'Заменить публикацию'}
        </button>}
        {canRevise && <button type="button" className="action-button secondary-action" disabled={action.pending} onClick={() => command('revise')}>
          {status === 'changes_requested' ? 'Дополнить заявку' : 'Создать новую ревизию'}
        </button>}
        {publishedRevisionNumber !== null && <>
          <Link to={`/items/${application.id}`} className="action-button secondary-action">Открыть в каталоге</Link>
          <button type="button" className="action-button secondary-action" disabled={action.pending} onClick={() => command('withdraw')}>
            Снять с публикации
          </button>
        </>}
      </div>
      {publishedRevisionNumber !== null && availability && <div className="availability-controls">
        <p className="availability-label">{availability === 'reserved' ? 'Забронировано' : 'В наличии'}</p>
        <div className="buyer-tools">
          <button type="button" className="buyer-button" disabled={action.pending}
            onClick={() => setAvailability(availability === 'reserved' ? 'available' : 'reserved')}>
            {availability === 'reserved' ? 'Снять бронь' : 'Отметить бронь'}
          </button>
          {!confirmSold && <button type="button" className="buyer-button" disabled={action.pending}
            onClick={() => setConfirmSold(true)}>Отметить проданным</button>}
        </div>
        {confirmSold && <div className="availability-controls">
          <p>Товар исчезнет из каталога и появится в архиве.</p>
          <div className="buyer-tools">
            <button type="button" className="buyer-button" disabled={action.pending} onClick={() => setAvailability('sold')}>Подтвердить продажу</button>
            <button type="button" className="buyer-button" disabled={action.pending} onClick={() => setConfirmSold(false)}>Отмена</button>
          </div>
        </div>}
      </div>}
    </section>}
    {!!priceHistory?.length && <section className="application-section">
      <h2>История опубликованных цен</h2>
      <ul className="buyer-rows">
        {priceHistory.map(({ date, priceKopecks, currency }, index) => <li key={date + index}>
          <time dateTime={date}>{priceDate.format(new Date(date))}</time>
          <strong className="price">{formatPrice(priceKopecks / 100, currency)}</strong>
        </li>)}
      </ul>
    </section>}
    <section className="application-section">
      <button type="button" className="buyer-button" disabled={action.pending} onClick={duplicate}>
        <Copy aria-hidden="true" />Дублировать объявление
      </button>
      <p className="application-hint">В новый черновик попадут характеристики. Добавьте фотографии и ссылку для новой вещи.</p>
    </section>
    <ActionError error={action.error} reload={reload} />
    <p className="application-hint" role="status">{uploadingVideo ? 'Загружаем и обрабатываем видео…'
      : action.pending ? 'Сохраняем…' : notice}</p>
  </div>
}

function readyToSubmit({ model, brand, category, priceKopecks, size, condition, city, sellerUrl }: DraftFields) {
  return Boolean(model && brand && category && priceKopecks && size && condition && city && sellerUrl)
}

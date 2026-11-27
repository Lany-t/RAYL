import { applicationSchema } from '@rayl/shared'
import type { ApiErrorCode } from '@rayl/shared'
import { HttpError, requestJson } from '../api'

export { useAction as useApplicationAction } from '../api'

export function changeApplication(url: string, csrfToken: string, method: string, payload: object) {
  const file = payload instanceof File
  return requestJson(url, applicationSchema, {
    method,
    headers: { 'X-CSRF-Token': csrfToken, 'Content-Type': file ? 'application/octet-stream' : 'application/json' },
    body: file ? payload : JSON.stringify(payload),
  })
}

const errorMessages: Partial<Record<ApiErrorCode, string>> = {
  bad_request: 'Проверьте значения полей и повторите попытку.',
  unauthorized: 'Сессия истекла. Откройте мини-приложение заново из Telegram.',
  forbidden: 'Действие недоступно для вашей роли или заявка вам больше не назначена.',
  not_found: 'Заявка или материал больше недоступны.',
  body_too_large: 'Файл превышает допустимый размер.',
  unsupported_media_type: 'Загрузите файл в поддерживаемом формате.',
  rate_limited: 'Слишком много запросов. Повторите попытку чуть позже.',
  version_conflict: 'Заявка изменилась. Обновите данные перед продолжением. Несохранённые изменения будут сброшены.',
  invalid_transition: 'Действие уже недоступно. Обновите данные заявки.',
  incomplete_draft: 'Для подачи заполните данные товара, добавьте фото и укажите ссылку продавца.',
  seller_url_not_allowed: 'Ссылка продавца должна вести на разрешённую площадку.',
  invalid_photo: 'Не удалось обработать фото. Проверьте формат и разрешение.',
  photo_limit: 'Достигнут лимит фотографий.',
  invalid_video: 'Не удалось обработать видео. Проверьте формат, длительность и качество файла.',
  video_limit: 'В заявке уже есть видео. Удалите его, чтобы загрузить другое.',
  video_processing_unavailable: 'Обработка видео временно недоступна. Повторите попытку позже.',
  moderated_revision: 'Эту ревизию снял модератор. Создайте новую ревизию и отправьте её на проверку.',
}

export function applicationError(error: unknown) {
  if (typeof error === 'string') return error
  if (error instanceof HttpError) {
    if (error.code && errorMessages[error.code]) return errorMessages[error.code]
    if (error.status === 413) return errorMessages.body_too_large
    if (error.status === 429) return errorMessages.rate_limited
    if (error.status === 401) return errorMessages.unauthorized
    if (error.status === 403) return errorMessages.forbidden
    if (error.status === 409) return errorMessages.version_conflict
  }
  return 'Не удалось выполнить действие. Попробуйте ещё раз.'
}


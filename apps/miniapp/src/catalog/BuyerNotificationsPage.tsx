import { buyerNotificationSettingSchema } from '@rayl/shared'
import type { Session } from '@rayl/shared'
import { Bell, BellOff } from 'lucide-react'
import { useCallback, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { mutateJson, mutationError, useAction, useResource } from '../api'
import { EmptyState } from '../components/EmptyState'
import { RequestState } from '../components/RequestState'
import { canRequestTelegramWriteAccess, requestTelegramWriteAccess, useTelegramBackButton } from '../telegram'

const endpoint = '/api/buyer/notifications'

export function BuyerNotificationsPage({ session }: { session: { data?: Session; pending: boolean; retry: () => void } }) {
  const navigate = useNavigate()
  const back = useCallback(() => { void navigate('/saved', { replace: true }) }, [navigate])
  useTelegramBackButton(back)
  return <section className="standalone-page">
    <Link className="back-link" to="/saved">К сохранённому</Link>
    <h1>Уведомления</h1>
    {session.data ? <Settings key={session.data.user.id} session={session.data} />
      : session.pending ? <RequestState {...session} />
        : <EmptyState title="Войдите через Telegram"><p>Откройте RAYL через бота, чтобы управлять уведомлениями.</p></EmptyState>}
  </section>
}

function Settings({ session }: { session: Session }) {
  const remote = useResource(endpoint, buyerNotificationSettingSchema, undefined, session.user.id)
  const [changed, setChanged] = useState<typeof remote.data>()
  const [notice, setNotice] = useState<string>()
  const action = useAction()
  const settings = changed ?? remote.data
  const supported = canRequestTelegramWriteAccess()

  if (!settings) return <RequestState {...remote} />

  function toggle(enabled: boolean) {
    setNotice(undefined)
    void action.run(async () => {
      if (enabled && !await requestTelegramWriteAccess()) {
        setNotice('Разрешите боту присылать сообщения в Telegram, чтобы включить уведомления.')
        return
      }
      setChanged(await mutateJson(endpoint, buyerNotificationSettingSchema, session.csrfToken, 'PUT', { enabled }))
    })
  }

  return <div className="buyer-preferences">
    <p>Бот сообщает о новых объявлениях по подпискам и поискам, снижении отслеживаемых цен и решениях по вашим заявкам.</p>
    <p><strong>{settings.enabled && settings.available ? 'Включены' : 'Выключены'}</strong></p>
    {!settings.available && <p>Рассылка пока недоступна.</p>}
    {settings.blocked && <p>Бот не смог отправить сообщение. Проверьте, что бот разблокирован, и включите уведомления снова.</p>}
    {!settings.enabled && settings.available && !supported && <p>Откройте эту страницу из мини-приложения Telegram, чтобы дать разрешение на сообщения.</p>}
    {settings.enabled || (settings.available && supported) ? <button className="buyer-button" type="button"
      disabled={action.pending} onClick={() => toggle(!settings.enabled)}>
      {settings.enabled ? <BellOff aria-hidden="true" /> : <Bell aria-hidden="true" />}
      {settings.enabled ? 'Выключить уведомления' : 'Включить уведомления'}
    </button> : null}
    {notice && <p role="status">{notice}</p>}
    {action.error !== undefined && <p role="alert">{mutationError(action.error)}</p>}
  </div>
}

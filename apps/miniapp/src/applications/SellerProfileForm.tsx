import { sellerProfileEditSchema, sellerProfileSchema } from '@rayl/shared'
import type { SellerProfileEdit } from '@rayl/shared'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { ActionError, ApplicationBack } from './ApplicationContent'
import { mutateJson, useAction, useResource } from '../api'
import { RequestState } from '../components/RequestState'

const url = '/api/seller/profile'
const profileResponse = sellerProfileSchema.pick({ displayName: true, publicNickname: true })

export function SellerProfileForm({ csrfToken }: { csrfToken: string }) {
  const profile = useResource(url, profileResponse)
  return <>
    <ApplicationBack to="/applications">К заявкам</ApplicationBack>
    <div className="application-page">
      <header className="application-heading"><h1>Профиль продавца</h1></header>
      {profile.data ? <ProfileFields initial={profile.data} csrfToken={csrfToken} reload={profile.retry} />
        : <RequestState {...profile} />}
    </div>
  </>
}

function ProfileFields({ initial, csrfToken, reload }: {
  initial: SellerProfileEdit; csrfToken: string; reload: () => void
}) {
  const [name, setName] = useState(initial.displayName)
  const [contact, setContact] = useState(initial.publicNickname ?? '')
  const [saved, setSaved] = useState(false)
  const action = useAction()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = sellerProfileEditSchema.safeParse({ displayName: name, publicNickname: contact.trim() || null })
    if (!result.success) {
      const field = result.error.issues[0]?.path[0] === 'displayName' ? 'displayName' : 'publicNickname'
      const input = event.currentTarget.elements.namedItem(field) as HTMLInputElement
      input.setCustomValidity(field === 'displayName' ? 'Проверьте имя продавца.' : 'Укажите контакт в формате @username.')
      input.reportValidity()
      return
    }
    void action.run(async () => {
      setSaved(false)
      const profile = await mutateJson(url, sellerProfileEditSchema, csrfToken, 'PUT', result.data)
      setName(profile.displayName)
      setContact(profile.publicNickname ?? '')
      setSaved(true)
    })
  }

  return <>
    <form className="application-form" onSubmit={submit}>
      <p>Эти данные видны покупателям в карточках и профиле продавца.</p>
      <label htmlFor="seller-display-name">Имя на витрине</label>
      <input id="seller-display-name" name="displayName" value={name} maxLength={257} required disabled={action.pending}
        onChange={(event) => { event.currentTarget.setCustomValidity(''); setName(event.target.value); setSaved(false) }} />
      <label htmlFor="seller-public-contact">Публичный контакт в Telegram</label>
      <input id="seller-public-contact" name="publicNickname" value={contact} placeholder="@username" maxLength={33}
        disabled={action.pending} autoCapitalize="none" spellCheck={false} aria-describedby="seller-contact-hint"
        onChange={(event) => { event.currentTarget.setCustomValidity(''); setContact(event.target.value); setSaved(false) }} />
      <p id="seller-contact-hint" className="application-hint">Чтобы скрыть контакт, оставьте поле пустым.</p>
      <button className="action-button" type="submit" disabled={action.pending}>Сохранить профиль</button>
      <p className="application-hint" role="status">{action.pending ? 'Сохраняем…' : saved ? 'Профиль сохранён' : ''}</p>
    </form>
    <ActionError error={action.error} reload={reload} />
  </>
}

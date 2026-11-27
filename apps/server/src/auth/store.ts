import type { Session } from '@rayl/shared'

export type SessionIdentity = Omit<Session, 'csrfToken'>

export type StartSession = {
  telegramId: bigint
  telegramUsername: string | null
  telegramFirstName?: string
  telegramLastName?: string | null
  displayName: string
  telegramHash: string
  startParam?: string
  tokenHash: string
  now: Date
  expiresAt: Date
}

export type SessionStore = {
  start(data: StartSession): Promise<SessionIdentity | 'forbidden' | null>
  find(tokenHash: string, now: Date): Promise<SessionIdentity | null>
  revoke(tokenHash: string, now: Date): Promise<void>
}

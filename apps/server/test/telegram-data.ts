import { createHmac, randomUUID } from 'node:crypto'

export const botToken = '123456:synthetic-bot-token'
export const telegramId = 4_000_000_000_123
export const initialTime = Date.parse('2026-01-01T12:00:00Z')

export function signedData(authDate = initialTime / 1000, userId = telegramId, username?: string, startParam?: string) {
  const fields = new URLSearchParams({
    user: JSON.stringify({ id: userId, first_name: 'Test + &', last_name: 'User', username }),
    signature: 'synthetic-ed25519-field',
    query_id: randomUUID(),
    auth_date: String(authDate),
  })
  if (startParam) fields.set('start_param', startParam)
  const key = createHmac('sha256', 'WebAppData').update(botToken).digest()
  const values = [...fields.keys()].sort().map((name) => name + '=' + fields.get(name))
  fields.set('hash', createHmac('sha256', key).update(values.join('\n')).digest('hex'))
  return fields.toString()
}

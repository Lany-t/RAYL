import { createHmac, timingSafeEqual } from 'node:crypto'
import { telegramUsernameSchema } from '@rayl/shared'
import { z } from 'zod'

const maxAgeSeconds = 300
const futureSkewSeconds = 30
const hexDigest = /^[a-f0-9]{64}$/i
const name = z.string().max(128).refine((part) => !part.includes('\0'))
const telegramUserSchema = z.object({
  id: z.number().int().positive().max(2 ** 52 - 1),
  first_name: name.trim().min(1),
  last_name: name.trim().optional(),
  username: telegramUsernameSchema.optional().catch(undefined),
})

function decodeFormValue(value: string) {
  return decodeURIComponent(value.replaceAll('+', ' '))
}

function parseFields(initData: string) {
  const fields = new Map<string, string>()
  try {
    for (const pair of initData.split('&')) {
      const separator = pair.indexOf('=')
      if (separator < 1) return null
      const key = decodeFormValue(pair.slice(0, separator))
      const value = decodeFormValue(pair.slice(separator + 1))
      if (!/^[a-z][a-z0-9_]*$/.test(key) || fields.has(key) || /[\r\n\0]/.test(value)) return null
      fields.set(key, value)
    }
  } catch {
    return null
  }
  return fields
}

export function telegramVerifier(botToken: string) {
  const key = createHmac('sha256', 'WebAppData').update(botToken).digest()

  return (initData: string, now: Date) => {
    const fields = parseFields(initData)
    const hash = fields?.get('hash')
    if (!fields || !hash || !hexDigest.test(hash)) return null

    fields.delete('hash')
    const checkString = [...fields.keys()].sort().map((name) => name + '=' + fields.get(name)).join('\n')
    const expected = createHmac('sha256', key).update(checkString).digest()
    if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return null

    const authDate = fields.get('auth_date')
    const user = fields.get('user')
    if (!authDate || !/^[1-9][0-9]{0,11}$/.test(authDate) || !user) return null
    const age = Math.floor(now.getTime() / 1000) - Number(authDate)
    if (age > maxAgeSeconds || age < -futureSkewSeconds) return null

    try {
      const parsed = telegramUserSchema.safeParse(JSON.parse(user))
      if (!parsed.success) return null
      const { id, first_name, last_name, username } = parsed.data
      return {
        telegramId: BigInt(id),
        telegramFirstName: first_name,
        telegramLastName: last_name || null,
        telegramUsername: username?.toLowerCase() ?? null,
        displayName: [first_name, last_name].filter(Boolean).join(' '),
        telegramHash: expected.toString('hex'),
        startParam: fields.get('start_param'),
      }
    } catch {
      return null
    }
  }
}

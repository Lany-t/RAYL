import { z } from 'zod'

export const buyerNotificationSettingSchema = z.strictObject({
  enabled: z.boolean(),
  blocked: z.boolean(),
  available: z.boolean(),
})

export const buyerNotificationCommandSchema = z.strictObject({ enabled: z.boolean() })

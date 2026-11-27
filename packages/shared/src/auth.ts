import { z } from 'zod'

export const userRoles = ['buyer', 'seller', 'expert', 'admin', 'moderator', 'founder', 'finance'] as const
export const userRoleSchema = z.enum(userRoles)
export type UserRole = z.infer<typeof userRoleSchema>

export const telegramIdSchema = z.string().regex(/^[1-9][0-9]{0,15}$/)
  .refine((id) => Number(id) <= 2 ** 52 - 1)
export const telegramUsernameSchema = z.string().regex(/^[a-z\d_]{1,32}$/i)

export const telegramExchangeSchema = z.strictObject({
  initData: z.string().min(1).max(12_288),
})
export type TelegramExchange = z.infer<typeof telegramExchangeSchema>

export const csrfTokenSchema = z.string().regex(/^[a-f0-9]{64}$/)

export const sessionUserSchema = z.strictObject({
  id: z.uuid(),
  telegramId: telegramIdSchema,
  displayName: z.string().min(1).max(257),
})

export const sessionSchema = z.strictObject({
  user: sessionUserSchema,
  roles: z.array(userRoleSchema),
  csrfToken: csrfTokenSchema,
})
export type Session = z.infer<typeof sessionSchema>

export const adminAccessSchema = z.strictObject({ role: z.literal('admin') })

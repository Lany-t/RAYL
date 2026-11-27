import { z } from 'zod'

export const databaseUrlSchema = z.url().refine((value) => {
  const protocol = URL.parse(value)?.protocol
  return protocol === 'postgres:' || protocol === 'postgresql:'
})

export const configSchema = z.object({
  DATABASE_URL: databaseUrlSchema,
  TELEGRAM_BOT_TOKEN: z.string().regex(/^[0-9]+:[A-Za-z0-9_-]+$/),
  RAYL_ORIGIN: z.url().refine((value) => {
    const url = URL.parse(value)
    return url?.protocol === 'https:' && url.origin === value
  }),
  RAYL_BUYER_NOTIFICATIONS: z.enum(['0', '1']).default('1').transform((value) => value === '1'),
  RAYL_TELEGRAM_APP: z.preprocess((value) => value === '' ? undefined : value, z.url().refine((value) => {
    const url = URL.parse(value)
    return url?.origin === 'https://t.me' && !url.username && !url.password && !url.search && !url.hash
      && /^\/[A-Za-z\d_]{5,32}(?:\/[A-Za-z\d_]{3,30})?\/?$/.test(url.pathname)
  }).optional()),
  RAYL_HOST: z.string().min(1).default('127.0.0.1'),
  RAYL_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  RAYL_TRUSTED_PROXY: z.union([z.ipv4(), z.ipv6()]).optional(),
  RAYL_PUBLIC_MEDIA_DIR: z.string().min(1).optional(),
  RAYL_FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
  RAYL_SELLER_HOSTS: z.string().default('').transform((value) =>
    new Set(value.split(',').map((host) => host.trim().toLowerCase()).filter(Boolean))),
})

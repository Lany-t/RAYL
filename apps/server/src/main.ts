import { openDatabase } from '@rayl/database'
import { adminStore } from './admin/store.js'
import { createApp } from './app.js'
import { postgresSessionStore } from './auth/postgres-store.js'
import { catalogStore } from './catalog/store.js'
import { notificationStore, startBuyerNotifications, telegramDigestSender } from './catalog/notifications.js'
import { wishlistStore } from './catalog/wishlists.js'
import { applicationsStore } from './applications/store.js'
import { configSchema } from './config.js'
import { wantedStore } from './wanted/store.js'

const config = configSchema.safeParse(process.env)
if (!config.success) {
  console.error('Invalid server environment:', [...new Set(config.error.issues.map((issue) => issue.path[0]))].join(', '))
  process.exit(1)
}

const env = config.data
const { db, close } = openDatabase(env.DATABASE_URL)
const catalog = catalogStore(db, env.RAYL_SELLER_HOSTS)
const notifications = notificationStore(db, catalog, env.RAYL_BUYER_NOTIFICATIONS)
const app = createApp({
  db, telegramApp: env.RAYL_TELEGRAM_APP,
  store: postgresSessionStore(db),
  botToken: env.TELEGRAM_BOT_TOKEN,
  origin: env.RAYL_ORIGIN,
  trustedProxy: env.RAYL_TRUSTED_PROXY,
  catalogOptions: {
    catalog, notifications, wishlists: wishlistStore(db, catalog),
    publicMediaDir: env.RAYL_PUBLIC_MEDIA_DIR,
  },
  applicationsOptions: { applications: applicationsStore(db, env.RAYL_SELLER_HOSTS, env.RAYL_FFMPEG_PATH) },
  adminOptions: { admin: adminStore(db) },
  wanted: wantedStore(db, catalog),
})
let stopNotifications: (() => Promise<void>) | undefined
app.addHook('onClose', async () => {
  await stopNotifications?.()
  await close()
})

try {
  await app.listen({ host: env.RAYL_HOST, port: env.RAYL_PORT })
  if (env.RAYL_BUYER_NOTIFICATIONS) {
    stopNotifications = startBuyerNotifications(
      notifications, telegramDigestSender(env.TELEGRAM_BOT_TOKEN), env.RAYL_ORIGIN, env.RAYL_TELEGRAM_APP,
    )
  }
  console.log('RAYL API listening on port', env.RAYL_PORT)
  const shutdown = () => {
    void app.close().catch(() => {
      console.error('RAYL API could not shut down cleanly')
      process.exitCode = 1
    })
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
} catch {
  console.error('RAYL API failed to start')
  process.exitCode = 1
  await app.close()
}

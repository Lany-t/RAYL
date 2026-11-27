import { openDatabase } from '@rayl/database'
import { telegramIdSchema } from '@rayl/shared'
import { bootstrapAdmin } from './auth/bootstrap-admin.js'
import { databaseUrlSchema } from './config.js'

const url = databaseUrlSchema.safeParse(process.env.DATABASE_URL)
const telegramId = telegramIdSchema.safeParse(process.argv[2])
if (process.argv.length !== 3 || !url.success || !telegramId.success) {
  console.error('Set DATABASE_URL and pass one active user’s Telegram ID')
  process.exit(1)
}

const { db, close } = openDatabase(url.data)
try {
  const result = await bootstrapAdmin(db, BigInt(telegramId.data))
  if (result === 'created') {
    console.log('First administrator created')
  } else {
    console.error(result === 'admin_exists' ? 'An administrator already exists' : 'Active user not found')
    process.exitCode = 1
  }
} catch {
  console.error('Failed to create the first administrator')
  process.exitCode = 1
} finally {
  await close()
}

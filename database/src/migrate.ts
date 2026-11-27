import { fileURLToPath } from 'node:url'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { openDatabase } from './index.js'

const connectionString = process.env.DATABASE_URL
if (!connectionString) {
  console.error('DATABASE_URL is required')
  process.exitCode = 1
} else {
  const { db, close } = openDatabase(connectionString)
  try {
    await migrate(db, { migrationsFolder: fileURLToPath(new URL('../migrations/', import.meta.url)) })
    console.log('Database migrations applied')
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined
    const code = (cause ?? error) as { code?: unknown }
    const diagnostic = typeof code?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code.code) ? code.code : undefined
    console.error(diagnostic ? 'Database migration failed (' + diagnostic + ')' : 'Database migration failed')
    process.exitCode = 1
  } finally {
    await close()
  }
}

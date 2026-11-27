import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema.js'

export { schema }

export function openDatabase(connectionString: string) {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5000 })
  pool.on('error', () => console.error('Idle database connection failed'))
  return { db: drizzle(pool, { schema }), close: () => pool.end() }
}

export type Database = ReturnType<typeof openDatabase>['db']
export type DatabaseTransaction = Parameters<Parameters<Database['transaction']>[0]>[0]

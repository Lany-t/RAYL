import { schema } from '@rayl/database'
import type { DatabaseTransaction } from '@rayl/database'
import type { UserRole } from '@rayl/shared'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { ApiError } from '../errors.js'

const { userRoles, users } = schema

export function lockAdminRoles(tx: DatabaseTransaction) {
  return tx.execute(sql`SELECT pg_advisory_xact_lock(1380014412, 1)`)
}

export async function lockCurrentRole(tx: DatabaseTransaction, userId: string, role: UserRole, updateUser = false) {
  const [current] = await tx.select({ userId: userRoles.userId }).from(userRoles)
    .innerJoin(users, eq(users.id, userRoles.userId))
    .where(and(eq(userRoles.userId, userId), inArray(userRoles.role, role === 'moderator' ? ['admin', 'moderator'] : [role]), eq(users.state, 'active')))
    .for(updateUser ? 'no key update' : 'share', { of: [userRoles, users] })
  if (!current) throw new ApiError(403, 'forbidden')
}

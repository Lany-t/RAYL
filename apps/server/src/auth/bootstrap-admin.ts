import { randomUUID } from 'node:crypto'
import { schema } from '@rayl/database'
import type { Database } from '@rayl/database'
import { and, eq } from 'drizzle-orm'
import { lockAdminRoles } from './roles.js'

const { auditEvents, userRoles, users } = schema

export function bootstrapAdmin(db: Database, telegramId: bigint) {
  return db.transaction(async (tx) => {
    // Serialize bootstrap operations, including those targeting different users.
    await lockAdminRoles(tx)
    const [existing] = await tx.select({ id: userRoles.userId })
      .from(userRoles).where(eq(userRoles.role, 'admin')).limit(1)
    if (existing) return 'admin_exists'

    const [target] = await tx.select({ id: users.id }).from(users)
      .where(and(eq(users.telegramId, telegramId), eq(users.state, 'active'))).for('update')
    if (!target) return 'user_not_found'

    await tx.insert(userRoles).values({ userId: target.id, role: 'admin' })
    await tx.insert(auditEvents).values({
      objectType: 'user',
      objectId: target.id,
      action: 'bootstrap_admin',
      requestId: randomUUID(),
    })
    return 'created'
  })
}

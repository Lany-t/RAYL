import { schema } from '@rayl/database'
import type { Database } from '@rayl/database'
import { and, asc, eq, gt, isNull, lte } from 'drizzle-orm'
import type { SessionStore } from './store.js'
import { recordLaunch } from '../insights/events.js'

const { sessions, telegramExchanges, userRoles, users } = schema
const dayMillis = 24 * 60 * 60 * 1000
const identityFields = { id: users.id, telegramId: users.telegramId, displayName: users.displayName }

export function postgresSessionStore(db: Database): SessionStore {
  return {
    start: (input) => db.transaction(async (tx) => {
      const [claim] = await tx.insert(telegramExchanges).values({
        hash: input.telegramHash,
        expiresAt: new Date(input.now.getTime() + dayMillis),
      }).onConflictDoNothing().returning({ hash: telegramExchanges.hash })
      if (!claim) return null

      const [created] = await tx.insert(users).values({
        telegramId: input.telegramId,
        telegramUsername: input.telegramUsername,
        telegramFirstName: input.telegramFirstName,
        telegramLastName: input.telegramLastName,
        displayName: input.displayName,
        createdAt: input.now,
        updatedAt: input.now,
      }).onConflictDoNothing({ target: users.telegramId }).returning(identityFields)
      const [updated] = created ? [] : await tx.update(users).set({
        displayName: input.displayName,
        telegramUsername: input.telegramUsername,
        telegramFirstName: input.telegramFirstName,
        telegramLastName: input.telegramLastName,
        updatedAt: input.now,
      }).where(and(eq(users.telegramId, input.telegramId), eq(users.state, 'active'))).returning(identityFields)
      const user = created ?? updated
      if (!user) return 'forbidden'
      if (created) await tx.insert(userRoles).values({ userId: user.id, role: 'buyer', assignedAt: input.now })
      await recordLaunch(tx, user.id, !!created, input.now, input.startParam)

      await tx.insert(sessions).values({
        userId: user.id,
        tokenHash: input.tokenHash,
        createdAt: input.now,
        expiresAt: input.expiresAt,
      })
      await tx.delete(telegramExchanges).where(lte(telegramExchanges.expiresAt, input.now))
      await tx.delete(sessions).where(lte(sessions.expiresAt, new Date(input.now.getTime() - dayMillis)))

      const roles = await tx.select({ role: userRoles.role }).from(userRoles)
        .where(eq(userRoles.userId, user.id)).orderBy(asc(userRoles.role))
      return {
        user: { ...user, telegramId: user.telegramId.toString() },
        roles: roles.map((entry) => entry.role),
      }
    }),

    async find(tokenHash, now) {
      const rows = await db.select({ user: identityFields, role: userRoles.role })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .leftJoin(userRoles, eq(userRoles.userId, users.id))
        .where(and(
          eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now),
          isNull(sessions.revokedAt), eq(users.state, 'active'),
        ))
        .orderBy(asc(userRoles.role))
      if (rows.length === 0) return null
      const { user } = rows[0]
      return {
        user: { ...user, telegramId: user.telegramId.toString() },
        roles: rows.flatMap(({ role }) => role ? [role] : []),
      }
    },

    async revoke(tokenHash, now) {
      await db.update(sessions).set({ revokedAt: now })
        .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)))
    },
  }
}

import { schema } from '@rayl/database'
import type { Database } from '@rayl/database'
import { catalogPageLimit } from '@rayl/shared'
import type { AdminListingQuery, AdminReport, AdminUser, ChangeRole, ChangeUserState, CreateReport,
  ModerateListing, ReportDecision, ReportQueueQuery, UserRole } from '@rayl/shared'
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { withdrawActive } from '../applications/publication.js'
import { lockAdminRoles, lockCurrentRole } from '../auth/roles.js'
import { ApiError } from '../errors.js'

const { auditEvents, listingDailyMetrics, listingRevisions, listings, publications, reports, sessions, userRoles, users } = schema
const workingRevision = alias(listingRevisions, 'working_revision')
const userFields = {
  id: users.id, telegramId: users.telegramId, displayName: users.displayName, state: users.state,
  telegramUsername: users.telegramUsername,
}
const pageSize = 20
type Reader = Pick<Database, 'select'>
type Actor = { id: string; requestId: string }

async function withRoles(connection: Reader, rows: Pick<typeof users.$inferSelect, keyof typeof userFields>[]): Promise<AdminUser[]> {
  if (!rows.length) return []
  const roleRows = await connection.select({ userId: userRoles.userId, role: userRoles.role }).from(userRoles)
    .where(inArray(userRoles.userId, rows.map(({ id }) => id))).orderBy(asc(userRoles.role))
  const byId = new Map<string, UserRole[]>()
  for (const { userId, role } of roleRows) {
    const roles = byId.get(userId) ?? []
    roles.push(role)
    byId.set(userId, roles)
  }
  return rows.map((row) => ({ ...row, telegramId: row.telegramId.toString(), roles: byId.get(row.id) ?? [] }))
}

function reportRows(connection: Reader) {
  return connection.select({ report: reports, reporter: { id: users.id, displayName: users.displayName },
    model: listingRevisions.model, revisionId: publications.revisionId }).from(reports)
    .innerJoin(users, eq(users.id, reports.reporterId))
    .leftJoin(publications, eq(publications.id, reports.publicationId))
    .leftJoin(listingRevisions, eq(listingRevisions.id, publications.revisionId))
}

function serializeReport({ report, reporter, model }: Awaited<ReturnType<typeof reportRows>>[number]): AdminReport {
  const { id, listingId, publicationId, reason, createdAt, outcome, decision, decidedAt } = report
  return { id, listingId, publicationId, model, reporter, reason, createdAt: createdAt.toISOString(),
    decision: decision !== null && decidedAt ? { outcome, reason: decision, decidedAt: decidedAt.toISOString() } : null }
}

function replayReport(saved: typeof reports.$inferSelect, input: CreateReport, listingId: string, reporterId: string) {
  if (saved.listingId !== listingId || saved.reporterId !== reporterId || saved.reason !== input.reason ||
    saved.publicationId !== input.publicationId) throw new ApiError(409, 'version_conflict')
  return { id: saved.id }
}

async function requireOtherAdmin(connection: Reader, userId: string) {
  const [other] = await connection.select({ id: userRoles.userId }).from(userRoles)
    .innerJoin(users, eq(users.id, userRoles.userId))
    .where(and(eq(userRoles.role, 'admin'), eq(users.state, 'active'), ne(users.id, userId))).limit(1)
  if (!other) throw new ApiError(409, 'last_admin')
}

function listingRows(connection: Reader) {
  function total(column: typeof listingDailyMetrics.views | typeof listingDailyMetrics.outbound) {
    return sql<number>`(select coalesce(sum(${column}), 0) from ${listingDailyMetrics}
      where ${listingDailyMetrics.listingId} = ${listings.id}
        and ${listingDailyMetrics.day} >= (now() at time zone 'UTC')::date - 29)`.mapWith(Number)
  }
  return connection.select({
    id: listings.id,
    version: listings.version,
    model: sql<string | null>`coalesce(${listingRevisions.model}, ${workingRevision.model})`,
    sellerName: sql<string>`coalesce(${users.publicDisplayName}, ${users.displayName})`,
    moderationReason: listings.moderationReason,
    published: sql<boolean>`${publications.id} is not null and ${users.state} = 'active'
      and ${listings.availability} <> 'sold' and ${listings.moderationReason} is null`,
    views: total(listingDailyMetrics.views),
    outbound: total(listingDailyMetrics.outbound),
  }).from(listings).innerJoin(users, eq(users.id, listings.ownerId))
    .leftJoin(publications, and(eq(publications.listingId, listings.id), isNull(publications.withdrawnAt)))
    .leftJoin(listingRevisions, eq(listingRevisions.id, publications.revisionId))
    .leftJoin(workingRevision, eq(workingRevision.id, listings.workingRevisionId))
}

export function adminStore(db: Database) {
  return {
    searchUsers(actor: string, query: string, page = 1) {
      const normalized = query.normalize('NFKC').trim().replace(/\s+/gu, ' ')
      const handle = normalized.startsWith('@')
      const term = handle ? normalized.slice(1) : normalized
      return db.transaction(async (tx) => {
        await lockCurrentRole(tx, actor, 'admin')
        if (!term) return { items: [], hasNext: false }
        const needle = sql`rayl_search_text(${term})`
        const haystack = sql`rayl_user_search(${users.id}, ${users.telegramId}, ${users.telegramUsername},
          ${users.displayName}, ${users.publicDisplayName}, ${users.publicNickname}, ${users.telegramFirstName}, ${users.telegramLastName})`
        const fields = [users.telegramUsername, users.displayName, users.publicDisplayName, users.publicNickname, users.telegramFirstName, users.telegramLastName]
        const exact = or(eq(sql`${users.id}::text`, needle), eq(sql`${users.telegramId}::text`, needle),
          ...fields.map(field => eq(sql`rayl_search_text(${field})`, needle)))
        const match = handle ? sql`strpos(rayl_search_text(${users.telegramUsername}), ${needle}) > 0`
          : sql`strpos(${haystack}, ${needle}) > 0`
        const rows = await tx.select(userFields).from(users).where(and(match,
          term.length >= 3 ? sql`rayl_trigrams(${haystack}) @> rayl_trigrams(${needle})` : undefined))
          .orderBy(desc(sql`coalesce(${exact}, false)`), asc(users.displayName), asc(users.id))
          .limit(pageSize + 1).offset((page - 1) * pageSize)
        return { items: await withRoles(tx, rows.slice(0, pageSize)), hasNext: rows.length > pageSize && page < catalogPageLimit }
      })
    },

    changeRole(userId: string, actor: Actor, input: ChangeRole) {
      return db.transaction(async (tx) => {
        await lockAdminRoles(tx)
        await lockCurrentRole(tx, actor.id, 'admin')
        const [target] = await tx.select(userFields).from(users).where(eq(users.id, userId))
        if (!target) throw new ApiError(404, 'not_found')
        const [before] = await withRoles(tx, [target])
        if (before.roles.includes('founder') || (actor.id === userId && input.enabled && !before.roles.includes(input.role))) throw new ApiError(403, 'forbidden')
        if (before.roles.includes(input.role) === input.enabled) return before

        if (input.enabled) {
          await tx.insert(userRoles).values({ userId, role: input.role, assignedBy: actor.id })
        } else {
          if (input.role === 'admin' && target.state === 'active') await requireOtherAdmin(tx, userId)
          await tx.delete(userRoles).where(and(eq(userRoles.userId, userId), eq(userRoles.role, input.role)))
        }
        await tx.insert(auditEvents).values({
          actorId: actor.id, objectType: 'user', objectId: userId, requestId: actor.requestId,
          action: `${input.enabled ? 'grant_role' : 'revoke_role'}:${input.role}`,
        })
        const [updated] = await withRoles(tx, [target])
        return updated
      })
    },

    changeUserState(userId: string, actor: Actor, input: ChangeUserState) {
      return db.transaction(async (tx) => {
        await lockAdminRoles(tx)
        await lockCurrentRole(tx, actor.id, 'admin')
        const [target] = await tx.select(userFields).from(users).where(eq(users.id, userId)).for('no key update')
        if (!target) throw new ApiError(404, 'not_found')
        const [before] = await withRoles(tx, [target])
        if (before.roles.includes('founder')) throw new ApiError(403, 'forbidden')
        const state = input.suspended ? 'suspended' : 'active'
        if (before.state === state) return before
        if (input.suspended && before.roles.includes('admin')) await requireOtherAdmin(tx, userId)

        await tx.update(users).set({ state }).where(eq(users.id, userId))
        if (input.suspended) {
          await tx.update(sessions).set({ revokedAt: new Date() })
            .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
        }
        await tx.insert(auditEvents).values({
          actorId: actor.id, objectType: 'user', objectId: userId, requestId: actor.requestId,
          action: input.suspended ? 'suspend_user' : 'reinstate_user', reason: input.reason,
        })
        return { ...before, state }
      })
    },

    listings({ id, page }: AdminListingQuery, actor: string) {
      return db.transaction(async (tx) => {
        await lockCurrentRole(tx, actor, 'moderator')
        const rows = await listingRows(tx).where(id ? eq(listings.id, id) : undefined)
          .orderBy(desc(listings.createdAt), desc(listings.id)).limit(pageSize + 1).offset((page - 1) * pageSize)
        return { items: rows.slice(0, pageSize), hasNext: rows.length > pageSize && page < catalogPageLimit }
      })
    },

    moderateListing(id: string, actor: Actor, input: ModerateListing) {
      return db.transaction(async (tx) => {
        await lockCurrentRole(tx, actor.id, 'moderator')
        const [target] = await tx.select({ version: listings.version, reason: listings.moderationReason })
          .from(listings).where(eq(listings.id, id)).for('update')
        if (!target) throw new ApiError(404, 'not_found')
        if (target.version !== input.version) throw new ApiError(409, 'version_conflict')
        const moderationReason = input.blocked ? input.reason : null
        if (target.reason !== moderationReason) {
          if (input.blocked) await withdrawActive(tx, actor, id, new Date(), { reason: input.reason })
          await tx.update(listings).set({ moderationReason, version: target.version + 1 }).where(eq(listings.id, id))
          await tx.insert(auditEvents).values({
            actorId: actor.id, objectType: 'listing', objectId: id, requestId: actor.requestId,
            action: input.blocked ? 'block_listing' : 'unblock_listing', reason: input.reason,
          })
        }
        const [updated] = await listingRows(tx).where(eq(listings.id, id))
        return updated
      })
    },

    createReport(listingId: string, reporterId: string, input: CreateReport) {
      return db.transaction(async (tx) => {
        await lockCurrentRole(tx, reporterId, 'buyer')
        const [listing] = await tx.select({ id: listings.id }).from(listings).where(eq(listings.id, listingId)).for('update')
        if (!listing) throw new ApiError(404, 'not_found')
        const readReport = () => tx.select().from(reports).where(eq(reports.id, input.id))
        const [previous] = await readReport()
        if (previous) return replayReport(previous, input, listingId, reporterId)

        const [active] = await tx.select({ id: publications.id }).from(publications)
          .innerJoin(listings, eq(listings.id, publications.listingId))
          .innerJoin(users, eq(users.id, listings.ownerId))
          .where(and(eq(publications.listingId, listingId), isNull(publications.withdrawnAt), eq(users.state, 'active')))
        if (!active) throw new ApiError(404, 'not_found')
        if (input.publicationId !== active.id) throw new ApiError(409, 'version_conflict')
        const [created] = await tx.insert(reports).values({ ...input, listingId, reporterId })
          .onConflictDoNothing().returning({ id: reports.id })
        if (created) return created
        const [concurrent] = await readReport()
        return replayReport(concurrent, input, listingId, reporterId)
      })
    },

    reportQueue({ state, page }: ReportQueueQuery, actor: string) {
      const open = state === 'open'
      const order = open ? asc : desc
      return db.transaction(async (tx) => {
        await lockCurrentRole(tx, actor, 'moderator')
        const rows = await reportRows(tx).where(open ? isNull(reports.decidedAt) : isNotNull(reports.decidedAt))
          .orderBy(order(reports.createdAt), order(reports.id)).limit(pageSize + 1).offset((page - 1) * pageSize)
        return { items: rows.slice(0, pageSize).map(serializeReport), hasNext: rows.length > pageSize && page < catalogPageLimit }
      })
    },

    decideReport(id: string, actor: Actor, input: ReportDecision) {
      return db.transaction(async (tx) => {
        await lockCurrentRole(tx, actor.id, 'moderator')
        const [target] = await tx.select({ listingId: reports.listingId }).from(reports).where(eq(reports.id, id))
        if (!target) throw new ApiError(404, 'not_found')
        const { listingId } = target
        await tx.select({ id: listings.id }).from(listings).where(eq(listings.id, listingId)).for('update')
        const readReport = () => reportRows(tx).where(eq(reports.id, id))
        const [row] = await readReport()
        if (row.report.decidedAt) {
          if (row.report.outcome === input.outcome && row.report.decision === input.reason) return serializeReport(row)
          throw new ApiError(409, 'report_decided')
        }

        const now = new Date()
        if (input.outcome === 'withdraw') {
          if (!row.revisionId) throw new ApiError(409, 'invalid_transition')
          const withdrawn = await withdrawActive(tx, actor, listingId, now, { revisionId: row.revisionId, reason: input.reason })
          if (withdrawn) await tx.update(listings).set({ version: sql`${listings.version} + 1` }).where(eq(listings.id, listingId))
        }
        await tx.update(reports).set({ outcome: input.outcome, decision: input.reason, decidedBy: actor.id, decidedAt: now })
          .where(eq(reports.id, id))
        await tx.insert(auditEvents).values({
          actorId: actor.id, objectType: 'report', objectId: id, action: `report_${input.outcome}`, requestId: actor.requestId,
        })
        const [updated] = await readReport()
        return serializeReport(updated)
      })
    },
  }
}

export type AdminStore = ReturnType<typeof adminStore>

import { randomUUID } from 'node:crypto'
import { openDatabase, schema } from '@rayl/database'
import { telegramIdSchema } from '@rayl/shared'
import { and, eq, inArray } from 'drizzle-orm'
import { databaseUrlSchema } from '../config.js'
import { lockAdminRoles } from '../auth/roles.js'

const [command, role, rawId] = process.argv.slice(2)
const telegramId = telegramIdSchema.safeParse(rawId)
const url = databaseUrlSchema.safeParse(process.env.DATABASE_URL)
if (process.argv.length !== 5 || (command !== 'grant' && command !== 'revoke') ||
    (role !== 'founder' && role !== 'finance') || !telegramId.success || !url.success) {
  console.error('Set DATABASE_URL. Usage: access-cli <grant|revoke> <founder|finance> <Telegram ID>')
  process.exit(1)
}
const { users, userRoles, auditEvents } = schema
const { db, close } = openDatabase(url.data)
try {
  const result = await db.transaction(async tx => {
    await lockAdminRoles(tx)
    const [user] = await tx.select({ id: users.id, state: users.state }).from(users)
      .where(eq(users.telegramId, BigInt(telegramId.data))).for('update')
    if (!user || (command === 'grant' && user.state !== 'active')) return 'Active account required to grant access'
    if (command === 'grant' && role === 'finance') {
      const [founder] = await tx.select({ id:userRoles.userId }).from(userRoles)
        .where(and(eq(userRoles.userId,user.id),eq(userRoles.role,'founder')))
      if (!founder) return 'Finance access requires founder access'
    }
    const changed = command === 'grant'
      ? await tx.insert(userRoles).values({ userId:user.id, role }).onConflictDoNothing().returning({ role:userRoles.role })
      : await tx.delete(userRoles).where(and(eq(userRoles.userId,user.id),
        inArray(userRoles.role,role==='founder' ? ['founder','finance'] : ['finance']))).returning({ role:userRoles.role })
    if (changed.length) await tx.insert(auditEvents).values(changed.map(row=>({
      objectType:'user',objectId:user.id,action:command+'_role:'+row.role,requestId:randomUUID(),
    })))
    return null
  })
  if (result) { console.error(result); process.exitCode=1 }
  else console.log('Access updated')
} catch {
  console.error('Access update failed')
  process.exitCode=1
} finally {
  await close()
}

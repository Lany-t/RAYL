import { access, statfs } from 'node:fs/promises'
import { constants } from 'node:fs'
import type { DatabaseTransaction } from '@rayl/database'
import { sql } from 'drizzle-orm'
import { systemReport } from '@rayl/shared'

export function systemMonitor() {
  const started = new Date().toISOString()
  let errors = 0
  let sampled = performance.now()
  let usage = process.cpuUsage()
  let percent: number | null = null
  return {
    recordError() { errors++ },
    async report(tx: DatabaseTransaction, mediaDir?: string, botToken?: string) {
      const elapsed = performance.now() - sampled
      if (elapsed >= 1000) {
        const delta = process.cpuUsage(usage)
        percent = Math.round((delta.system + delta.user) / (elapsed * 10))
        usage = process.cpuUsage()
        sampled = performance.now()
      }
      const backup = (await tx.execute(sql`SELECT to_json(succeeded_at) AS backup, to_json(restored_at) AS restored FROM backup_status`)).rows[0]
      await tx.execute(sql`SELECT 1 FROM application_media LIMIT 1`)
      const media = mediaDir ? await access(mediaDir,constants.R_OK).then(()=>true,()=>false) : true
      const disk = await statfs(mediaDir ?? '.').then(s=>s.blocks>0 ? Math.round((1-s.bavail/s.blocks)*100) : null,()=>null)
      const bot = botToken ? await fetch(`https://api.telegram.org/bot${botToken}/getMe`,{signal:AbortSignal.timeout(2500),redirect:'error'})
        .then(async r=> r.ok && (await r.json() as {ok?:boolean}).ok===true,()=>false).catch(()=>false) : null
      return systemReport.parse({database:true,media,bot,disk,errors,started,cpu:percent,rss:process.memoryUsage().rss,
        version:process.env.RAYL_RELEASE?.match(/^(v?\d+(?:\.\d+){1,3}|[a-f0-9]{7,40})$/i)?.[0] ?? null,
        deployed:process.env.RAYL_DEPLOYED_AT && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(process.env.RAYL_DEPLOYED_AT) ? process.env.RAYL_DEPLOYED_AT : null,
        backup:backup?.backup ?? null,restored:backup?.restored ?? null})
    },
  }
}

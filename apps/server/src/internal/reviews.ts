import type { DatabaseTransaction as Tx } from '@rayl/database'
import { photoChecklist, reviewBoard, reviewHistory, type reviewFilter, type reviewCommand } from '@rayl/shared'
import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import { ApiError } from '../errors.js'
import { lockCurrentRole } from '../auth/roles.js'
import type { Actor } from './routes.js'

export async function reviews(tx: Tx, actor: Actor, filter: z.infer<typeof reviewFilter>) {
  const restricted = actor.role === 'expert'
  const visible = restricted ? sql`l.owner_id <> ${actor.id} AND (r.status='submitted' OR c.expert_id=${actor.id})` : sql`true`
  const joined = sql`FROM listing_revisions r JOIN listings l ON l.id=r.listing_id
    LEFT JOIN checks c ON c.revision_id=r.id AND c.released_at IS NULL
    WHERE r.status <> 'draft' AND ${visible}`
  const submittedAt = sql`coalesce((SELECT max(e.occurred_at) FROM listing_status_events e
    WHERE e.revision_id=r.id AND e.to_status='submitted'),r.created_at)`
  const waiting = sql`greatest(0,extract(epoch FROM(coalesce((
    SELECT min(started.created_at) FROM checks started WHERE started.revision_id=r.id
    AND started.created_at >= ${submittedAt}),now()) - ${submittedAt}))/3600)`
  const items = (await tx.execute(sql`SELECT r.id,r.model,r.category,r.brand,r.status,l.version,l.owner_id AS owner,
    c.expert_id AS expert,${waiting} AS hours ${joined}
    AND strpos(rayl_search_text(r.brand),rayl_search_text(${filter.brand}))>0
    AND strpos(rayl_search_text(r.category),rayl_search_text(${filter.category}))>0
    AND (${filter.status ?? null}::text IS NULL OR r.status::text=${filter.status ?? null})
    AND ${waiting} >= ${filter.hours} ORDER BY r.updated_at DESC,r.id LIMIT 21 OFFSET ${(filter.page-1)*20}`)).rows
  const counts = (await tx.execute(sql`SELECT r.status,count(*)::int AS count ${joined} GROUP BY r.status`)).rows
  const experts = (await tx.execute(sql`SELECT u.id,u.display_name AS name,
    count(c.id) FILTER (WHERE c.closed_at IS NULL AND c.released_at IS NULL)::int AS load,
    count(c.closed_at)::int AS completed,
    count(c.id) FILTER (WHERE c.result='changes_requested')::int AS requested,
    avg(extract(epoch FROM(c.closed_at-c.created_at))/60) AS mean,
    percentile_cont(0.5) WITHIN GROUP(ORDER BY extract(epoch FROM(c.closed_at-c.created_at))/60) AS median
    FROM users u JOIN user_roles ur ON ur.user_id=u.id AND ur.role='expert'
    LEFT JOIN checks c ON c.expert_id=u.id WHERE u.state='active'
    GROUP BY u.id ORDER BY u.display_name,u.id`)).rows
  return reviewBoard.parse({ items:items.slice(0,20), hasNext:items.length>20, counts, experts })
}

export async function reviewNotes(tx: Tx, actor: Actor, revision: string) {
  if (actor.role==='expert') {
    const allowed = await tx.execute(sql`SELECT 1 FROM checks c JOIN listing_revisions r ON r.id=c.revision_id
      JOIN listings l ON l.id=r.listing_id WHERE c.revision_id=${revision} AND c.released_at IS NULL
      AND c.expert_id=${actor.id} AND l.owner_id<>${actor.id}`)
    if (!allowed.rowCount) throw new ApiError(403,'forbidden')
  }
  return reviewHistory.parse((await tx.execute(sql`SELECT n.kind,u.display_name AS name,p.display_name AS previous,
    t.display_name AS next,n.note,to_json(n.created_at) AS date FROM review_notes n JOIN users u ON u.id=n.author_id
    LEFT JOIN users p ON p.id=n.previous_expert LEFT JOIN users t ON t.id=n.next_expert
    WHERE n.revision_id=${revision} ORDER BY n.created_at DESC,n.id DESC`)).rows)
}

export async function changeReview(tx: Tx, actor: Actor, revision: string, input: z.infer<typeof reviewCommand>) {
  const [row] = (await tx.execute<{ listing:string; owner:string; version:number }>(sql`SELECT l.id AS listing,l.owner_id AS owner,l.version
    FROM listings l JOIN listing_revisions r ON r.id=l.working_revision_id WHERE r.id=${revision} AND r.status='in_review' FOR UPDATE OF l`)).rows
  if (!row) throw new ApiError(409,'invalid_transition')
  const [check] = (await tx.execute<{id:string; expert:string}>(sql`SELECT id,expert_id AS expert FROM checks
    WHERE revision_id=${revision} AND closed_at IS NULL AND released_at IS NULL FOR UPDATE`)).rows
  if (!check || row.owner===actor.id || (actor.role==='expert' && (check.expert!==actor.id || input.kind==='release'))) throw new ApiError(403,'forbidden')
  if (row.version!==input.version) throw new ApiError(409,'version_conflict')
  const assign = input.kind==='second' || input.kind==='transfer'
  if (assign) {
    if (!input.next || input.next===check.expert || input.next===row.owner) throw new ApiError(400,'bad_request')
    await lockCurrentRole(tx,input.next,'expert').catch(error=>{
      if (error instanceof ApiError && error.status===403) throw new ApiError(400,'bad_request')
      throw error
    })
  } else if (input.next) throw new ApiError(400,'bad_request')
  if (input.kind!=='comment') {
    await tx.execute(sql`UPDATE checks SET released_at=now() WHERE id=${check.id}`)
    if (assign) {
      await tx.execute(sql`INSERT INTO checks(revision_id,expert_id,method,checklist_version)
        VALUES(${revision},${input.next},'photo',${photoChecklist.version})`)
    } else {
      await tx.execute(sql`UPDATE listing_revisions SET status='submitted' WHERE id=${revision}`)
      await tx.execute(sql`INSERT INTO listing_status_events(revision_id,from_status,to_status,actor_id,check_id,reason)
        VALUES(${revision},'in_review','submitted',${actor.id},${check.id},'queue_return')`)
    }
    await tx.execute(sql`UPDATE listing_revisions SET updated_at=now() WHERE id=${revision}`)
    await tx.execute(sql`UPDATE listings SET version=version+1 WHERE id=${row.listing}`)
  }
  await tx.execute(sql`INSERT INTO review_notes(revision_id,author_id,previous_expert,next_expert,kind,note)
    VALUES(${revision},${actor.id},${check.expert},${input.next},${input.kind},${input.note})`)
}

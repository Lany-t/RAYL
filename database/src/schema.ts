import { sql } from 'drizzle-orm'
import {
  bigint, boolean, check, customType, date, foreignKey, index, integer, jsonb, pgEnum, pgTable,
  primaryKey, text, timestamp, unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

const timestampTz = (name: string) => timestamp(name, { withTimezone: true })
const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })

export const role = pgEnum('user_role', ['buyer', 'seller', 'expert', 'admin', 'moderator', 'founder', 'finance'])
export const userState = pgEnum('user_state', ['active', 'suspended'])
export const revisionStatus = pgEnum('listing_revision_status', [
  'draft', 'submitted', 'in_review', 'changes_requested', 'approved', 'rejected',
])
export const mediaStatus = pgEnum('media_status', ['pending', 'ready', 'rejected'])
export const checkMethod = pgEnum('check_method', ['photo', 'photo_video', 'in_person'])
export const checkResult = pgEnum('check_result', ['approved', 'rejected', 'changes_requested'])
export const publicationAction = pgEnum('publication_action', ['published', 'withdrawn'])
export const listingAvailability = pgEnum('listing_availability', ['available', 'reserved', 'sold'])
export const reportOutcome = pgEnum('report_outcome', ['keep', 'withdraw'])
export const wantedStatus = pgEnum('wanted_status', ['pending', 'open', 'rejected', 'closed'])
export const settingType = pgEnum('setting_type', ['boolean', 'number', 'string', 'array', 'object'])

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  telegramId: bigint('telegram_id', { mode: 'bigint' }).notNull().unique(),
  telegramUsername: text('telegram_username'),
  telegramFirstName: text('telegram_first_name'),
  telegramLastName: text('telegram_last_name'),
  displayName: text('display_name').notNull(),
  publicDisplayName: text('public_display_name'),
  publicNickname: text('public_nickname'),
  state: userState('state').notNull().default('active'),
  createdAt: timestampTz('created_at').notNull().defaultNow(),
  updatedAt: timestampTz('updated_at').notNull().defaultNow(),
}, (table) => [
  check('users_telegram_id_range', sql`${table.telegramId} BETWEEN 1 AND 4503599627370495`),
  index('users_telegram_username').on(table.telegramUsername).where(sql`${table.telegramUsername} IS NOT NULL`),
  check('users_display_name_length', sql`length(${table.displayName}) BETWEEN 1 AND 257`),
  check('users_public_display_name_length', sql`length(${table.publicDisplayName}) BETWEEN 1 AND 257`),
])

export const userRoles = pgTable('user_roles', {
  userId: uuid('user_id').notNull().references(() => users.id),
  role: role('role').notNull(),
  assignedBy: uuid('assigned_by').references(() => users.id),
  assignedAt: timestampTz('assigned_at').notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.userId, table.role] })])

export const buyerPreferences = pgTable('buyer_preferences', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  state: jsonb('state').notNull(),
}, (table) => [check('buyer_preferences_state_object', sql`jsonb_typeof(${table.state}) = 'object'`)])

export const buyerNotifications = pgTable('buyer_notifications', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  enabledSince: timestampTz('enabled_since'),
  nextCheckAt: timestampTz('next_check_at').notNull().defaultNow(),
  blocked: boolean('blocked').notNull().default(false),
}, (table) => [
  index('buyer_notifications_due').on(table.nextCheckAt).where(sql`${table.enabledSince} IS NOT NULL`),
  check('buyer_notifications_blocked_disabled', sql`NOT ${table.blocked} OR ${table.enabledSince} IS NULL`),
])

export const buyerNotificationDeliveries = pgTable('buyer_notification_deliveries', {
  userId: uuid('user_id').notNull().references(() => buyerNotifications.userId, { onDelete: 'cascade' }),
  eventKey: text('event_key').notNull(),
  sentAt: timestampTz('sent_at').notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.eventKey] }),
  index('buyer_notification_deliveries_expiry').on(table.sentAt),
])

export const sessions = pgTable('sessions', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: timestampTz('created_at').notNull().defaultNow(),
  expiresAt: timestampTz('expires_at').notNull(),
  revokedAt: timestampTz('revoked_at'),
}, (table) => [
  index('sessions_user').on(table.userId),
  index('sessions_expiry').on(table.expiresAt),
  check('sessions_expiry_after_creation', sql`${table.expiresAt} > ${table.createdAt}`),
  check('sessions_token_hash_format', sql`${table.tokenHash} ~ '^[a-f0-9]{64}$'`),
])

export const telegramExchanges = pgTable('telegram_exchanges', {
  hash: text('hash').primaryKey(),
  expiresAt: timestampTz('expires_at').notNull(),
}, (table) => [
  index('telegram_exchanges_expiry').on(table.expiresAt),
  check('telegram_exchanges_hash_format', sql`${table.hash} ~ '^[a-f0-9]{64}$'`),
])

export const listings = pgTable('listings', {
  id: uuid('id').defaultRandom().primaryKey(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  availability: listingAvailability('availability').notNull().default('available'),
  moderationReason: text('moderation_reason'),
  workingRevisionId: uuid('working_revision_id'),
  version: integer('version').notNull().default(0),
  createdAt: timestampTz('created_at').notNull().defaultNow(),
}, (table) => [
  index('listings_owner').on(table.ownerId),
  check('listings_nonnegative_version', sql`${table.version} >= 0`),
  check('listings_moderation_reason_length', sql`length(${table.moderationReason}) BETWEEN 1 AND 1000`),
  foreignKey({
    name: 'listings_own_working_revision_fk',
    columns: [table.id, table.workingRevisionId],
    foreignColumns: [listingRevisions.listingId, listingRevisions.id],
  }),
])

export const listingDailyMetrics = pgTable('listing_daily_metrics', {
  listingId: uuid('listing_id').notNull().references(() => listings.id),
  day: date('day').notNull(),
  views: bigint('views', { mode: 'number' }).notNull().default(0),
  outbound: bigint('outbound', { mode: 'number' }).notNull().default(0),
}, (table) => [
  primaryKey({ columns: [table.listingId, table.day] }),
  check('listing_daily_metrics_nonnegative', sql`${table.views} >= 0 AND ${table.outbound} >= 0`),
])

export const listingRevisions = pgTable('listing_revisions', {
  id: uuid('id').defaultRandom().primaryKey(),
  listingId: uuid('listing_id').notNull().references((): AnyPgColumn => listings.id),
  revisionNumber: integer('revision_number').notNull(),
  status: revisionStatus('status').notNull().default('draft'),
  model: text('model'),
  brand: text('brand'),
  category: text('category'),
  priceKopecks: bigint('price_kopecks', { mode: 'number' }),
  currency: text('currency').notNull().default('RUB'),
  size: text('size'),
  condition: text('condition'),
  city: text('city'),
  tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
  sellerUrl: text('seller_url'),
  description: text('description'),
  shipsOutsideAvito: boolean('ships_outside_avito'),
  createdAt: timestampTz('created_at').notNull().defaultNow(),
  updatedAt: timestampTz('updated_at').notNull().defaultNow(),
}, (table) => [
  unique('listing_revisions_listing_number_unique').on(table.listingId, table.revisionNumber),
  unique('listing_revisions_listing_id_unique').on(table.listingId, table.id),
  unique('listing_revisions_listing_id_status_unique').on(table.listingId, table.id, table.status),
  check('listing_revisions_positive_number', sql`${table.revisionNumber} > 0`),
  check('listing_revisions_price_range', sql`${table.priceKopecks} BETWEEN 1 AND 100000000000`),
  check('listing_revisions_currency_format', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  check('listing_revisions_seller_https', sql`${table.sellerUrl} LIKE 'https://%'`),
  index('listing_revisions_queue').on(table.status, table.createdAt),
  index('listing_revisions_category').on(table.category),
])

export const mediaAssets = pgTable('media_assets', {
  id: uuid('id').defaultRandom().primaryKey(),
  storageKey: text('storage_key').notNull().unique(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  mimeType: text('mime_type').notNull(),
  byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
  sha256: text('sha256').notNull(),
  status: mediaStatus('status').notNull().default('pending'),
  createdAt: timestampTz('created_at').notNull().defaultNow(),
}, (table) => [
  check('media_assets_positive_bytes', sql`${table.byteSize} > 0`),
  check('media_assets_hash_format', sql`${table.sha256} ~ '^[a-f0-9]{64}$'`),
])

export const applicationMedia = pgTable('application_media', {
  assetId: uuid('asset_id').primaryKey().references(() => mediaAssets.id, { onDelete: 'cascade' }),
  visibility: text('visibility', { enum: ['private', 'public'] }).notNull(),
  bytes: bytea('bytes').notNull(),
}, (table) => [
  check('application_media_visibility', sql`${table.visibility} IN ('private', 'public')`),
  check('application_media_bytes', sql`octet_length(${table.bytes}) BETWEEN 1 AND 8388608`),
])

export const revisionMedia = pgTable('revision_media', {
  revisionId: uuid('revision_id').notNull().references(() => listingRevisions.id),
  assetId: uuid('asset_id').notNull().references(() => mediaAssets.id),
  purpose: text('purpose').notNull(),
  position: integer('position').notNull(),
}, (table) => [
  primaryKey({ columns: [table.revisionId, table.assetId] }),
  unique('revision_media_position_unique').on(table.revisionId, table.purpose, table.position),
  check('revision_media_position_range', sql`${table.position} >= 0`),
])

export const checks = pgTable('checks', {
  id: uuid('id').defaultRandom().primaryKey(),
  revisionId: uuid('revision_id').notNull().references(() => listingRevisions.id),
  expertId: uuid('expert_id').notNull().references(() => users.id),
  method: checkMethod('method').notNull(),
  checklistVersion: text('checklist_version').notNull(),
  inspectedFeatures: text('inspected_features').array().notNull().default(sql`'{}'::text[]`),
  result: checkResult('result'),
  limitations: text('limitations'),
  publicSummary: text('public_summary'),
  createdAt: timestampTz('created_at').notNull().defaultNow(),
  releasedAt: timestampTz('released_at'),
  closedAt: timestampTz('closed_at'),
}, (table) => [
  index('checks_expert_revisions').on(table.expertId, table.revisionId),
  unique('checks_revision_id_unique').on(table.revisionId, table.id),
  unique('checks_revision_id_result_unique').on(table.revisionId, table.id, table.result),
  check('checks_closed_with_result', sql`(${table.closedAt} IS NULL) = (${table.result} IS NULL)`),
  check('checks_released_open', sql`${table.releasedAt} IS NULL OR ${table.closedAt} IS NULL`),
])

export const checkMedia = pgTable('check_media', {
  checkId: uuid('check_id').notNull().references(() => checks.id),
  sourceAssetId: uuid('source_asset_id').notNull().references(() => mediaAssets.id),
  publicAssetId: uuid('public_asset_id').references(() => mediaAssets.id),
}, (table) => [
  primaryKey({ columns: [table.checkId, table.sourceAssetId] }),
  check('check_media_distinct_derivative', sql`${table.sourceAssetId} <> ${table.publicAssetId}`),
])

export const listingStatusEvents = pgTable('listing_status_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  revisionId: uuid('revision_id').notNull().references(() => listingRevisions.id),
  fromStatus: revisionStatus('from_status'),
  toStatus: revisionStatus('to_status').notNull(),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  occurredAt: timestampTz('occurred_at').notNull().defaultNow(),
  reason: text('reason'),
  checkId: uuid('check_id'),
  publicationAction: publicationAction('publication_action'),
}, (table) => [
  foreignKey({
    name: 'listing_status_events_own_check_fk',
    columns: [table.revisionId, table.checkId],
    foreignColumns: [checks.revisionId, checks.id],
  }),
  check('listing_status_events_status_change', sql`
    CASE WHEN ${table.publicationAction} IS NULL THEN ${table.fromStatus} IS DISTINCT FROM ${table.toStatus}
    ELSE ${table.fromStatus} IS NOT DISTINCT FROM 'approved' AND ${table.toStatus} = 'approved'
      AND ${table.checkId} IS NOT NULL END`),
  index('listing_status_events_history').on(table.revisionId, table.occurredAt),
])

export const publications = pgTable('publications', {
  id: uuid('id').defaultRandom().primaryKey(),
  listingId: uuid('listing_id').notNull(),
  revisionId: uuid('revision_id').notNull(),
  revisionStatus: revisionStatus('revision_status').notNull().default('approved'),
  checkId: uuid('check_id').notNull(),
  approval: checkResult('approval').notNull().default('approved'),
  publishedAt: timestampTz('published_at').notNull().defaultNow(),
  withdrawnAt: timestampTz('withdrawn_at'),
}, (table) => [
  foreignKey({
    name: 'publications_own_revision_fk',
    columns: [table.listingId, table.revisionId, table.revisionStatus],
    foreignColumns: [listingRevisions.listingId, listingRevisions.id, listingRevisions.status],
  }),
  check('publications_revision_approval_required', sql`${table.revisionStatus} = 'approved'`),
  foreignKey({
    name: 'publications_approved_check_fk',
    columns: [table.revisionId, table.checkId, table.approval],
    foreignColumns: [checks.revisionId, checks.id, checks.result],
  }),
  check('publications_approval_required', sql`${table.approval} = 'approved'`),
  check('publications_withdrawal_after_publication', sql`${table.withdrawnAt} >= ${table.publishedAt}`),
  unique('publications_listing_id_unique').on(table.listingId, table.id),
  uniqueIndex('publications_one_active').on(table.listingId).where(sql`${table.withdrawnAt} IS NULL`),
  index('publications_active_by_date').on(table.publishedAt.desc()).where(sql`${table.withdrawnAt} IS NULL`),
])

export const favorites = pgTable('favorites', {
  userId: uuid('user_id').notNull().references(() => users.id),
  listingId: uuid('listing_id').notNull().references(() => listings.id),
  createdAt: timestampTz('created_at').notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.userId, table.listingId] })])

export const wishlists = pgTable('wishlists', {
  id: uuid('id').defaultRandom().primaryKey(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  shareToken: uuid('share_token').unique(),
  createdAt: timestampTz('created_at').notNull().defaultNow(),
}, (table) => [
  index('wishlists_owner').on(table.ownerId, table.createdAt),
  check('wishlists_title_length', sql`char_length(${table.title}) BETWEEN 1 AND 60`),
])

export const wishlistItems = pgTable('wishlist_items', {
  wishlistId: uuid('wishlist_id').notNull().references(() => wishlists.id, { onDelete: 'cascade' }),
  listingId: uuid('listing_id').notNull().references(() => listings.id, { onDelete: 'cascade' }),
  addedAt: timestampTz('added_at').notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.wishlistId, table.listingId] }),
  index('wishlist_items_listing').on(table.listingId),
])

export const wishlistVotes = pgTable('wishlist_votes', {
  wishlistId: uuid('wishlist_id').notNull(),
  voterId: uuid('voter_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  listingId: uuid('listing_id').notNull(),
}, (table) => [
  primaryKey({ columns: [table.wishlistId, table.voterId] }),
  foreignKey({
    name: 'wishlist_votes_item_fk',
    columns: [table.wishlistId, table.listingId],
    foreignColumns: [wishlistItems.wishlistId, wishlistItems.listingId],
  }).onDelete('cascade'),
  index('wishlist_votes_items').on(table.wishlistId, table.listingId),
])

export const wantedRequests = pgTable('wanted_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  buyerId: uuid('buyer_id').notNull().references(() => users.id),
  title: text('title').notNull(),
  category: text('category').notNull(),
  brand: text('brand'),
  size: text('size'),
  description: text('description'),
  budgetKopecks: bigint('budget_kopecks', { mode: 'number' }),
  status: wantedStatus('status').notNull().default('pending'),
  createdAt: timestampTz('created_at').notNull().defaultNow(),
  openedAt: timestampTz('opened_at'),
}, (table) => [
  index('wanted_requests_board').on(table.status, table.openedAt.desc(), table.id),
  index('wanted_requests_owner').on(table.buyerId, table.createdAt.desc()),
  index('wanted_requests_queue').on(table.createdAt, table.id).where(sql`${table.status} = 'pending'`),
  check('wanted_requests_title_length', sql`char_length(${table.title}) BETWEEN 1 AND 120`),
  check('wanted_requests_budget', sql`${table.budgetKopecks} BETWEEN 1 AND 100000000000`),
  check('wanted_requests_category', sql`${table.category} IN ('clothing', 'shoes', 'accessories')`),
  check('wanted_requests_opened_at', sql`${table.status} <> 'open' OR ${table.openedAt} IS NOT NULL`),
])

export const wantedOffers = pgTable('wanted_offers', {
  requestId: uuid('request_id').notNull().references(() => wantedRequests.id, { onDelete: 'cascade' }),
  listingId: uuid('listing_id').notNull().references(() => listings.id, { onDelete: 'cascade' }),
  createdAt: timestampTz('created_at').notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.requestId, table.listingId] }),
  index('wanted_offers_listing').on(table.listingId),
])

export const reports = pgTable('reports', {
  id: uuid('id').defaultRandom().primaryKey(),
  listingId: uuid('listing_id').notNull().references(() => listings.id),
  publicationId: uuid('publication_id'),
  reporterId: uuid('reporter_id').notNull().references(() => users.id),
  reason: text('reason').notNull(),
  createdAt: timestampTz('created_at').notNull().defaultNow(),
  decision: text('decision'),
  outcome: reportOutcome('outcome'),
  decidedBy: uuid('decided_by').references(() => users.id),
  decidedAt: timestampTz('decided_at'),
}, (table) => [
  check('reports_complete_decision', sql`num_nonnulls(${table.decision}, ${table.decidedBy}, ${table.decidedAt}) IN (0, 3)`),
  check('reports_outcome_matches_decision', sql`
    (${table.outcome} IS NULL OR ${table.decision} IS NOT NULL)
    AND (${table.publicationId} IS NULL OR (${table.decision} IS NULL) = (${table.outcome} IS NULL))
    AND (${table.outcome} IS DISTINCT FROM 'withdraw' OR ${table.publicationId} IS NOT NULL)`),
  foreignKey({
    name: 'reports_own_publication_fk',
    columns: [table.listingId, table.publicationId],
    foreignColumns: [publications.listingId, publications.id],
  }),
  index('reports_queue').on(sql`(${table.decidedAt} IS NOT NULL)`, table.createdAt, table.id),
  index('reports_withdrawals').on(table.publicationId).where(sql`${table.outcome} = 'withdraw'`),
])

export const auditEvents = pgTable('audit_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  actorId: uuid('actor_id').references(() => users.id),
  objectType: text('object_type').notNull(),
  objectId: text('object_id').notNull(),
  action: text('action').notNull(),
  reason: text('reason'),
  requestId: text('request_id').notNull(),
  occurredAt: timestampTz('occurred_at').notNull().defaultNow(),
})

export const platformSettings = pgTable('platform_settings', {
  key: text('key').primaryKey(),
  type: settingType('type').notNull(),
  value: jsonb('value').$type<boolean | number | string | unknown[] | Record<string, unknown>>().notNull(),
  updatedBy: uuid('updated_by').references(() => users.id),
  updatedAt: timestampTz('updated_at').notNull().defaultNow(),
}, (table) => [
  check('platform_settings_matching_type', sql`jsonb_typeof(${table.value}) = ${table.type}::text`),
])

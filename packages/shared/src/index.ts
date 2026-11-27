import { z } from 'zod'

export * from './catalog.js'
export * from './buyer.js'
export * from './wishlists.js'
export * from './notifications.js'
export * from './wanted.js'
export * from './applications.js'
export * from './auth.js'
export * from './admin.js'
export * from './insights.js'
export * from './operations.js'

export const apiErrorSchema = z.strictObject({
  code: z.enum([
    'bad_request', 'invalid_init_data', 'unauthorized', 'forbidden', 'not_found',
    'init_data_used', 'body_too_large', 'unsupported_media_type', 'rate_limited', 'internal_error',
    'version_conflict', 'invalid_transition', 'incomplete_draft', 'seller_url_not_allowed',
    'invalid_photo', 'photo_limit', 'last_admin', 'report_decided', 'moderated_revision',
    'invalid_video', 'video_limit', 'video_processing_unavailable',
    'preference_limit',
  ]),
})
export type ApiErrorCode = z.infer<typeof apiErrorSchema>['code']

import { createHash, randomUUID } from 'node:crypto'
import { schema } from '@rayl/database'
import type { Database } from '@rayl/database'

export const applicationMediaTypes = { photo: 'image/jpeg', video: 'video/mp4' } as const
export type MediaPurpose = keyof typeof applicationMediaTypes

export async function storeMedia(
  tx: Pick<Database, 'insert'>, ownerId: string, bytes: Buffer, purpose: MediaPurpose, visibility: 'private' | 'public',
) {
  const [asset] = await tx.insert(schema.mediaAssets).values({
    ownerId, storageKey: visibility + '/' + randomUUID(), status: 'ready', mimeType: applicationMediaTypes[purpose],
    byteSize: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  }).returning({ id: schema.mediaAssets.id })
  await tx.insert(schema.applicationMedia).values({ assetId: asset.id, bytes, visibility })
  return asset.id
}

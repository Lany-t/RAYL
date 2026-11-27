import { photoLimits } from '@rayl/shared'
import sharp from 'sharp'
import { ApiError } from '../errors.js'

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const jpegSignature = Buffer.from([0xff, 0xd8, 0xff])
const imageOptions = { limitInputPixels: photoLimits.pixels, failOn: 'warning' } as const

export async function normalizePhoto(bytes: Buffer) {
  if (bytes.length > photoLimits.bytes) throw new ApiError(413, 'body_too_large')
  const signature = bytes.subarray(0, 8).equals(pngSignature) ? 'png'
    : bytes.subarray(0, 3).equals(jpegSignature) ? 'jpeg'
    : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'webp'
    : null
  if (!signature) throw new ApiError(415, 'unsupported_media_type')

  let normalized: Buffer
  try {
    const photo = sharp(bytes, imageOptions)
    const { format, width, height, pages = 1 } = await photo.metadata()
    if (format !== signature || !width || !height || pages !== 1 ||
      Math.max(width, height) > photoLimits.edge || width * height > photoLimits.pixels) {
      throw new Error('Unsupported photo dimensions or format')
    }
    normalized = await photo.autoOrient().flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer()
  } catch {
    throw new ApiError(400, 'invalid_photo')
  }
  if (normalized.length > photoLimits.bytes) throw new ApiError(413, 'body_too_large')
  return normalized
}

export function publicDerivative(bytes: Buffer) {
  return sharp(bytes, imageOptions).resize({
    width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true,
  }).jpeg({ quality: 82 }).toBuffer()
}


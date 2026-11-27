import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { videoLimits } from '@rayl/shared'
import { ApiError } from '../errors.js'

const exec = promisify(execFile)
let encoding = false

export async function normalizeVideo(
  ffmpeg: string, bytes: Buffer, visibility: 'private' | 'public',
) {
  if (bytes.length > videoLimits.bytes) throw new ApiError(413, 'body_too_large')
  if (bytes.length < 16 || bytes.toString('latin1', 4, 8) !== 'ftyp') {
    throw new ApiError(415, 'unsupported_media_type')
  }
  if (encoding) throw new ApiError(429, 'rate_limited')
  encoding = true
  let directory: string | undefined
  try {
    directory = await mkdtemp(join(tmpdir(), 'rayl-video-'))
    const input = join(directory, 'input.mov')
    const output = join(directory, 'output.mp4')
    await writeFile(input, bytes, { flag: 'wx', mode: 0o600 })
    const edge = visibility === 'public' ? 960 : 1080
    const crf = visibility === 'public' ? '22' : '19'
    const { stdout } = await exec(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror',
      '-max_alloc', '134217728', '-filter_threads', '2',
      '-protocol_whitelist', 'file', '-enable_drefs', '0', '-use_absolute_path', '0',
      '-f', 'mov', '-max_pixels', '9000000', '-threads', '2', '-i', input,
      '-map', '0:V:0', '-an', '-sn', '-dn',
      '-map_metadata', '-1', '-map_metadata:s:v', '-1', '-map_chapters', '-1',
      '-t', String(videoLimits.seconds + 1), '-fpsmax', '30',
      '-vf', `scale=w='min(iw,${edge})':h='min(ih,${edge})':force_original_aspect_ratio=decrease:force_divisible_by=2`,
      '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-a53cc', '0', '-bf', '0', '-crf', crf, '-maxrate', '900k', '-bufsize', '1800k',
      '-movflags', '+faststart', '-progress', 'pipe:1', output,
    ], { timeout: 40_000, maxBuffer: 64 * 1024, windowsHide: true })
    const duration = Number([...stdout.matchAll(/^out_time_us=(\d+)$/gm)].at(-1)?.[1])
    if (!Number.isFinite(duration) || duration <= 0 || duration > videoLimits.seconds * 1_000_000) {
      throw new ApiError(400, 'invalid_video')
    }
    const { size } = await stat(output)
    if (!size || size > videoLimits.storedBytes) throw new ApiError(400, 'invalid_video')
    return await readFile(output)
  } catch (error) {
    if (error instanceof ApiError) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (typeof code === 'string' && code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new ApiError(503, 'video_processing_unavailable')
    }
    throw new ApiError(400, 'invalid_video')
  } finally {
    try {
      if (directory) await rm(directory, { recursive: true, force: true })
    } finally {
      encoding = false
    }
  }
}

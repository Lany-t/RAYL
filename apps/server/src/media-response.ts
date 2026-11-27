import type { FileHandle } from 'node:fs/promises'
import type { FastifyReply, FastifyRequest } from 'fastify'

function videoRange(header: string | undefined, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header ?? '')
  if (!match) return
  const [, first, last] = match
  if (!first && !last) return
  if (first && last && Number(first) > Number(last)) return
  const start = first ? Number(first) : Math.max(0, size - Number(last))
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1
  return { start, end }
}

export async function sendMedia(
  request: FastifyRequest, reply: FastifyReply, mimeType: string, data: Buffer | { file: FileHandle; size: number },
) {
  const size = Buffer.isBuffer(data) ? data.length : data.size
  reply.type(mimeType).header('X-Content-Type-Options', 'nosniff')
  if (mimeType.startsWith('video/')) {
    reply.header('Accept-Ranges', 'bytes')
    const range = request.method === 'GET' && !request.headers['if-range']
      ? videoRange(request.headers.range, size) : undefined
    if (range) {
      const { start, end } = range
      if (start > end) {
        if (!Buffer.isBuffer(data)) await data.file.close()
        return reply.code(416).header('Content-Range', `bytes */${size}`).send()
      }
      return reply.code(206).header('Content-Range', `bytes ${start}-${end}/${size}`)
        .header('Content-Length', end - start + 1)
        .send(Buffer.isBuffer(data) ? data.subarray(start, end + 1) : data.file.createReadStream(range))
    }
  }
  return reply.header('Content-Length', size).send(Buffer.isBuffer(data) ? data : data.file.createReadStream())
}

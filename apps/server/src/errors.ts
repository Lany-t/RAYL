import type { ApiErrorCode } from '@rayl/shared'

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: ApiErrorCode) {
    super(code)
  }
}

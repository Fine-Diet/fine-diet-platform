export type MemberApiCode =
  | 'not_authorized'
  | 'not_found'
  | 'invalid'
  | 'conflict'
  | 'unconfirmed'
  | 'expired'
  | 'stale'
  | 'unavailable'
  | 'rate_limited';

export class MemberApiError extends Error {
  readonly code: MemberApiCode;
  readonly httpStatus: number;
  readonly retryAfterSeconds: number | null;

  constructor(
    code: MemberApiCode,
    message: string,
    httpStatus: number,
    retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'MemberApiError';
    Object.setPrototypeOf(this, new.target.prototype);
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function notAuthorized(): MemberApiError {
  return new MemberApiError('not_authorized', 'Not authorized.', 403);
}

export function notFound(): MemberApiError {
  return new MemberApiError('not_found', 'Not found.', 404);
}

export function invalid(message: string): MemberApiError {
  return new MemberApiError('invalid', message, 422);
}

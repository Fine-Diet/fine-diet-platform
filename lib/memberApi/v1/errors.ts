export type MemberApiCode =
  | 'not_authorized'
  | 'not_found'
  | 'invalid'
  | 'conflict'
  | 'unconfirmed'
  | 'expired'
  | 'stale'
  | 'unavailable';

export class MemberApiError extends Error {
  readonly code: MemberApiCode;
  readonly httpStatus: number;

  constructor(code: MemberApiCode, message: string, httpStatus: number) {
    super(message);
    this.name = 'MemberApiError';
    this.code = code;
    this.httpStatus = httpStatus;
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

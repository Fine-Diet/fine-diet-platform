import 'server-only';
import { PAYMENTS_QA_BRANCH, PAYMENTS_QA_PROJECT_ID } from './siteOrigin';

export const QA_EMAIL_ORIGIN = 'https://qa-email.myfinediet.com';

export class EmailPublicOriginError extends Error {
  readonly code = 'EMAIL_PUBLIC_ORIGIN_INVALID';

  constructor() {
    super('EMAIL_PUBLIC_ORIGIN_INVALID');
    this.name = 'EmailPublicOriginError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

type Env = Record<string, string | undefined>;

/** QA Preview identity used only for email-link origin. Does not change siteOrigin. */
export function isQaEmailPreview(env: Env = process.env): boolean {
  return env.VERCEL_PROJECT_ID === PAYMENTS_QA_PROJECT_ID
    && env.VERCEL_ENV === 'preview'
    && env.VERCEL_GIT_COMMIT_REF === PAYMENTS_QA_BRANCH;
}

/**
 * QA Preview must use the exact public email host before any DOI queue or
 * welcome send. Every other runtime, including Production, keeps the existing
 * site URL fallback.
 */
export function resolveEmailPublicOrigin(env: Env = process.env): string {
  if (isQaEmailPreview(env)) {
    if (env.EMAIL_PUBLIC_ORIGIN?.trim() !== QA_EMAIL_ORIGIN) {
      throw new EmailPublicOriginError();
    }
    return QA_EMAIL_ORIGIN;
  }
  const configured = env.NEXT_PUBLIC_SITE_URL?.trim();
  return configured || 'https://myfinediet.com';
}

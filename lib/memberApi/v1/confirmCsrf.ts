import { randomBytes, timingSafeEqual } from 'crypto';

export const MEMBER_CONFIRM_COOKIE = 'fd_member_confirm';

export function issueConfirmToken(): string {
  return randomBytes(32).toString('base64url');
}

export function confirmCookieValue(previewId: string, token: string): string {
  return `${previewId}.${token}`;
}

export function confirmCookieHeader(previewId: string, token: string): string {
  const value = confirmCookieValue(previewId, token);
  return `${MEMBER_CONFIRM_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/api/member/v1/food-log/confirm; Max-Age=300`;
}

/**
 * The confirmation page sets this cookie and places the same token in the
 * form. A session cookie by itself cannot confirm a preview.
 *
 * Max-Age stays 5 minutes. Journal previews last 15 minutes. The cookie is
 * issued when the review page renders, so a reload while the preview is still
 * pending issues a new cookie. A session cookie alone cannot approve a preview.
 */
export function confirmTokenMatches(
  cookieValue: string | undefined,
  previewId: string,
  token: unknown,
): boolean {
  if (!cookieValue || typeof token !== 'string' || !token) return false;
  const expected = Buffer.from(confirmCookieValue(previewId, token));
  const actual = Buffer.from(cookieValue);
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

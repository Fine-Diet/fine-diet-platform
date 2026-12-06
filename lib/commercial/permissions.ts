export type AppRole = 'user' | 'editor' | 'admin' | 'staff' | 'coach' | string;

export function canManageCommercial(role: AppRole | null | undefined): boolean {
  return role === 'admin';
}

export function isCommercialAdminPath(pathname: string): boolean {
  return pathname === '/admin/commercial' || pathname.startsWith('/admin/commercial/');
}

export function isPartnerPath(pathname: string): boolean {
  return pathname === '/partner' || pathname.startsWith('/partner/');
}

/** Marketing extracts never carry health answers, scores, or contact identities. */
export const MARKETING_FORBIDDEN_KEYS = [
  'answer',
  'answers',
  'score',
  'scores',
  'email',
  'phone',
  'avatar',
  'primary_avatar',
  'health',
] as const;

export function assertMarketingSafe(record: Record<string, unknown>): void {
  for (const key of Object.keys(record)) {
    if ((MARKETING_FORBIDDEN_KEYS as readonly string[]).includes(key)) {
      throw new Error(`Marketing extract contains forbidden field "${key}".`);
    }
  }
}

export interface PartnerViewer {
  role: AppRole;
  authUserId: string | null;
  /** Admin preview only. Ignored for every other role. */
  previewPartnerId?: string | null;
}

/**
 * A partner sees only rows linked to their auth user.
 * An admin may preview one partner at a time. That preview is labeled.
 * Editors, staff, coaches, and other partners receive nothing.
 */
export function visiblePartnerIds(
  partners: Array<{ id: string; authUserId: string | null }>,
  viewer: PartnerViewer,
): { mode: 'self' | 'admin_preview' | 'none'; ids: string[] } {
  if (viewer.role === 'admin' && viewer.previewPartnerId) {
    const match = partners.filter((partner) => partner.id === viewer.previewPartnerId);
    return { mode: 'admin_preview', ids: match.map((partner) => partner.id) };
  }
  // Editors, staff, and coaches keep the CMS roles they already have.
  // A partner desk is only for a member account linked to that partner.
  if (viewer.role !== 'user' || !viewer.authUserId) return { mode: 'none', ids: [] };
  const mine = partners.filter((partner) => partner.authUserId === viewer.authUserId);
  return { mode: mine.length > 0 ? 'self' : 'none', ids: mine.map((partner) => partner.id) };
}

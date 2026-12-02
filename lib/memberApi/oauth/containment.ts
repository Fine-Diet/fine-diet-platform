/**
 * A Member API access token is an opaque random string. Supabase Auth,
 * PostgREST, Storage, and Realtime accept a user JWT or a project API key.
 * This check is structural: it does not call a hosted Supabase project.
 */
export function looksLikeSupabaseCredential(value: string): boolean {
  const token = value.trim();
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length === 3 && parts.every((part) => part.length > 0)) return true;
  if (token.startsWith('eyJ')) return true;
  if (token.startsWith('sb_')) return true;
  return false;
}

export function assertOpaqueMemberCredential(token: string): void {
  if (!token || looksLikeSupabaseCredential(token)) {
    throw new Error('Member API token is not an opaque credential.');
  }
}

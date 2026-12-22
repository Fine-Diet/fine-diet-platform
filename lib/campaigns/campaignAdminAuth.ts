import type { GetServerSidePropsContext } from 'next';
import {
  getCurrentUserWithRoleFromSSR,
  type AuthenticatedUser,
} from '@/lib/authServer';

export async function requireCampaignEditorFromSSR(
  context: GetServerSidePropsContext,
): Promise<AuthenticatedUser | { redirect: { destination: string; permanent: false } }> {
  const user = await getCurrentUserWithRoleFromSSR(context);
  if (!user) {
    return { redirect: { destination: '/login?redirect=/admin/campaign-landings&ctx=generic', permanent: false } };
  }
  if (user.role !== 'editor' && user.role !== 'admin') {
    return { redirect: { destination: '/admin', permanent: false } };
  }
  return user;
}

export function isAuthRedirect(
  value: AuthenticatedUser | { redirect: { destination: string; permanent: false } },
): value is { redirect: { destination: string; permanent: false } } {
  return 'redirect' in value;
}

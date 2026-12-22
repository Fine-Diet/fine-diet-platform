import type { GetServerSidePropsContext } from 'next';

const mockGetCurrentUser = jest.fn();

jest.mock('@/lib/authServer', () => ({
  getCurrentUserWithRoleFromSSR: (...args: unknown[]) => mockGetCurrentUser(...args),
}));

import { isAuthRedirect, requireCampaignEditorFromSSR } from '../campaignAdminAuth';

const context = {} as GetServerSidePropsContext;

describe('campaign editor SSR auth', () => {
  it('redirects guests to login', async () => {
    mockGetCurrentUser.mockResolvedValue(null);
    const result = await requireCampaignEditorFromSSR(context);
    expect(isAuthRedirect(result)).toBe(true);
    if (isAuthRedirect(result)) {
      expect(result.redirect.destination).toContain('/login?redirect=/admin/campaign-landings');
    }
  });

  it.each(['user', 'staff', 'coach'])('keeps %s out of the campaign editor', async (role) => {
    mockGetCurrentUser.mockResolvedValue({ id: 'member-1', role });
    const result = await requireCampaignEditorFromSSR(context);
    expect(isAuthRedirect(result)).toBe(true);
    if (isAuthRedirect(result)) {
      expect(result.redirect.destination).toBe('/admin');
    }
  });

  it('allows editor and admin readers', async () => {
    mockGetCurrentUser.mockResolvedValue({ id: 'editor-1', role: 'editor', email: 'editor@example.com' });
    await expect(requireCampaignEditorFromSSR(context)).resolves.toMatchObject({ role: 'editor' });

    mockGetCurrentUser.mockResolvedValue({ id: 'admin-1', role: 'admin', email: 'admin@example.com' });
    await expect(requireCampaignEditorFromSSR(context)).resolves.toMatchObject({ role: 'admin' });
  });
});

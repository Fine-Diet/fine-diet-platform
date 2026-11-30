import { createMemoryOauthStore, hashCredential, hashingAdapter } from '../adapter';

describe('oauth grant concurrency and revocation', () => {
  it('lets one consume win and refuses a later write for a revoked grant', async () => {
    const store = createMemoryOauthStore();
    const adapter = hashingAdapter(store, 'test-only-cookie-key');
    const tokens = new adapter('RefreshToken');
    await tokens.upsert('refresh-raw', {
      jti: 'refresh-raw',
      grantId: 'grant-1',
      accountId: 'auth-user',
      clientId: 'synthetic-public',
      scope: 'food.read',
    }, 600);
    const hashed = hashCredential('refresh-raw');
    const [first, second] = await Promise.all([
      store.consume('RefreshToken', hashed),
      store.consume('RefreshToken', hashed),
    ]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    const seen = await tokens.find('refresh-raw');
    expect(seen?.consumed).toEqual(expect.any(Number));

    await store.revokeByGrantId('grant-1');
    await expect(tokens.find('refresh-raw')).resolves.toBeUndefined();
    const access = new adapter('AccessToken');
    await expect(access.upsert('access-raw', {
      jti: 'access-raw',
      grantId: 'grant-1',
      accountId: 'auth-user',
      clientId: 'synthetic-public',
    }, 60)).rejects.toThrow(/revoked/);
    expect(await store.listGrantIds('auth-user', 'synthetic-public')).toEqual([]);
  });

  it('throws when a second adapter consume loses the compare-and-swap', async () => {
    const store = createMemoryOauthStore();
    const adapter = hashingAdapter(store, 'test-only-cookie-key');
    const codes = new adapter('AuthorizationCode');
    await codes.upsert('code-raw', { grantId: 'grant-2', accountId: 'auth-user' }, 60);
    const results = await Promise.allSettled([
      codes.consume('code-raw'),
      codes.consume('code-raw'),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const found = await codes.find('code-raw');
    expect(found?.consumed).toEqual(expect.any(Number));
  });
});

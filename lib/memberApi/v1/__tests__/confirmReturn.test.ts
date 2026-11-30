import { confirmLoginRedirect } from '../confirmReturn';

describe('confirm login return', () => {
  it('returns only the confirm path', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(confirmLoginRedirect(id)).toBe(`/login?redirect=${encodeURIComponent(`/app/log/confirm/${id}`)}`);
  });

  it('drops a preview id that is not a uuid', () => {
    expect(confirmLoginRedirect('https://evil.example')).toBe('/login');
    expect(confirmLoginRedirect('//evil.example')).toBe('/login');
  });
});

import { updatedAtMillisecondWindow } from '../updatedAtLock';

describe('journal updated_at lock', () => {
  it('covers the microseconds inside the millisecond version the API returns', () => {
    const window = updatedAtMillisecondWindow('2026-12-01T15:45:06.051Z');
    expect(window).toEqual({
      start: '2026-12-01T15:45:06.051Z',
      end: '2026-12-01T15:45:06.052Z',
    });
    const stored = Date.parse('2026-12-01T15:45:06.051456Z');
    expect(stored).toBeGreaterThanOrEqual(Date.parse(window!.start));
    expect(stored).toBeLessThan(Date.parse(window!.end));
  });

  it('does not cover the next millisecond', () => {
    const window = updatedAtMillisecondWindow('2026-12-01T15:45:06.051Z');
    expect(Date.parse('2026-12-01T15:45:06.052Z')).toBe(Date.parse(window!.end));
  });
});

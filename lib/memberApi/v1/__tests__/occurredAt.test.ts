import { resolveOccurredInstant } from '../occurredAt';

describe('member API occurrence', () => {
  it('keeps a UTC instant after local midnight on the previous Chicago day', () => {
    const resolved = resolveOccurredInstant('2026-06-02T03:30:00.000Z', 'America/Chicago');
    expect(resolved.dateLocal).toBe('2026-06-01');
  });

  it('rejects a missing spring-forward wall time and an ambiguous fall-back wall time', () => {
    expect(() => resolveOccurredInstant('2026-03-08T02:30:00', 'America/Chicago')).toThrow(/does not exist/);
    expect(() => resolveOccurredInstant('2026-11-01T01:30:00', 'America/Chicago')).toThrow(/ambiguous/);
  });

  it('accepts a backdated local time', () => {
    const resolved = resolveOccurredInstant('2026-01-03T21:00:00', 'America/Chicago');
    expect(resolved.dateLocal).toBe('2026-01-03');
  });
});

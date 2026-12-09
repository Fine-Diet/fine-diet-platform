let getDetailMock: jest.Mock;
let getDeliveryMock: jest.Mock;
let getLatestVersionMock: jest.Mock;
let getSummaryMock: jest.Mock;
let listEnrollmentsMock: jest.Mock;
let resolvePersonMock: jest.Mock;
let requireAuthMock: jest.Mock;

jest.mock('@/lib/access/requireJournalAccess', () => {
  requireAuthMock = jest.fn();
  resolvePersonMock = jest.fn();
  return {
    requireJournalAuth: (...args: unknown[]) => requireAuthMock(...args),
    resolveJournalTargetPerson: (...args: unknown[]) => resolvePersonMock(...args),
  };
});
jest.mock('@/lib/programs/programLibraryServerService', () => {
  getDetailMock = jest.fn();
  return { getLibraryDetailForPerson: (...args: unknown[]) => getDetailMock(...args) };
});
jest.mock('@/lib/programs/deliveryModuleDeliveryServerService', () => {
  getDeliveryMock = jest.fn();
  return { getDeliveryModulesForProgramWithFallback: (...args: unknown[]) => getDeliveryMock(...args) };
});
jest.mock('@/lib/programs/programRuntimeServerService', () => {
  getLatestVersionMock = jest.fn();
  getSummaryMock = jest.fn();
  listEnrollmentsMock = jest.fn();
  return {
    getLatestPublishedProgramVersionForSlug: (...args: unknown[]) => getLatestVersionMock(...args),
    getProgramRuntimeSummaryForPerson: (...args: unknown[]) => getSummaryMock(...args),
    listEnrollmentsForPerson: (...args: unknown[]) => listEnrollmentsMock(...args),
  };
});

import handler from '@/pages/api/journal/programs/[slug]/delivery-modules';

function makeResponse() {
  const res: any = {
    statusCode: 200,
    headers: {},
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
    setHeader(name: string, value: string) { this.headers[name] = value; },
  };
  return res;
}

function enrollment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'enrollment-1',
    person_id: 'person-1',
    program_slug: 'gut-reset',
    program_version_id: 'version-enrolled',
    status: 'active',
    updated_at: '2026-10-09T12:00:00Z',
    ...overrides,
  };
}

function summary(overrides: Record<string, unknown> = {}) {
  return {
    enrollment: enrollment(),
    version: { id: 'version-enrolled', status: 'published', duration_days: 21 },
    current_day: 2,
    resolved_status: 'active',
    ...overrides,
  };
}

describe('member delivery authorization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    requireAuthMock.mockResolvedValue({ userId: 'user-1' });
    resolvePersonMock.mockResolvedValue('person-1');
    getDetailMock.mockResolvedValue({ slug: 'gut-reset' });
    listEnrollmentsMock.mockResolvedValue([enrollment()]);
    getSummaryMock.mockResolvedValue(summary());
    getLatestVersionMock.mockResolvedValue({ id: 'latest-version', status: 'published' });
    getDeliveryMock.mockResolvedValue({
      source: 'admin',
      modules: [
        { id: 'day-0', dayStart: 0, statusVisibility: ['pre_start', 'active', 'paused', 'completed'] },
        { id: 'day-2', dayStart: 2, statusVisibility: ['pre_start', 'active', 'paused', 'completed'] },
        { id: 'day-3', dayStart: 3, statusVisibility: ['pre_start', 'active', 'paused', 'completed'] },
        { id: 'day-24', dayStart: 24, statusVisibility: ['pre_start', 'active', 'paused', 'completed'] },
        { id: 'always', dayStart: null, statusVisibility: ['pre_start', 'active', 'paused', 'completed'] },
        { id: 'active-only', dayStart: 1, statusVisibility: ['active'] },
      ],
    });
  });

  test('binds delivery to the person-owned enrolled version and caps future days', async () => {
    const res = makeResponse();
    await handler(
      { method: 'GET', query: { slug: 'gut-reset', version_id: 'version-enrolled' } } as any,
      res,
    );
    expect(getDeliveryMock).toHaveBeenCalledWith({
      programSlug: 'gut-reset',
      programVersionId: 'version-enrolled',
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.modules.map((module: { id: string }) => module.id)).toEqual([
      'day-0', 'day-2', 'always', 'active-only',
    ]);
  });

  test('rejects a caller-selected version from another enrollment', async () => {
    const res = makeResponse();
    await handler(
      { method: 'GET', query: { slug: 'gut-reset', version_id: 'version-other' } } as any,
      res,
    );
    expect(res.statusCode).toBe(403);
    expect(getDeliveryMock).not.toHaveBeenCalled();
  });

  test('does not render a Day 0 preview when the configured default version is invalid', async () => {
    listEnrollmentsMock.mockResolvedValue([]);
    getLatestVersionMock.mockRejectedValue(Object.assign(
      new Error('Configured default enrollment version for \'baseline\' is not a published version of that program.'),
      { code: 'PROGRAM_DEFAULT_VERSION_INVALID' },
    ));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const res = makeResponse();
    await handler({ method: 'GET', query: { slug: 'baseline' } } as any, res);

    expect(res.statusCode).toBe(409);
    expect(getDeliveryMock).not.toHaveBeenCalled();
  });

  test('returns Day 0 for an entitled member of a newly published, unregistered Program before enrollment', async () => {
    getDetailMock.mockResolvedValue({
      slug: 'newly-published-program',
      has_entitlement: true,
      access_state: 'entitled',
    });
    getLatestVersionMock.mockResolvedValue({ id: 'newly-published-version', status: 'published' });
    listEnrollmentsMock.mockResolvedValue([]);
    const res = makeResponse();
    await handler({ method: 'GET', query: { slug: 'newly-published-program' } } as any, res);
    expect(getDeliveryMock).toHaveBeenCalledWith({
      programSlug: 'newly-published-program',
      programVersionId: 'newly-published-version',
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.modules.map((module: { id: string }) => module.id)).toEqual([
      'day-0', 'always',
    ]);
  });

  test('preserves source none on a successful response when the published version has no delivery rows', async () => {
    getDetailMock.mockResolvedValue({
      slug: 'empty-published-program',
      has_entitlement: true,
      access_state: 'entitled',
    });
    getLatestVersionMock.mockResolvedValue({ id: 'empty-published-version', status: 'published' });
    listEnrollmentsMock.mockResolvedValue([]);
    getDeliveryMock.mockResolvedValue({ source: 'none', modules: [] });

    const res = makeResponse();
    await handler({ method: 'GET', query: { slug: 'empty-published-program' } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ source: 'none', modules: [] });
  });

  test('preserves an available source when Day 0 authorization filters every module', async () => {
    getDetailMock.mockResolvedValue({
      slug: 'day-zero-empty-program',
      has_entitlement: true,
      access_state: 'entitled',
    });
    getLatestVersionMock.mockResolvedValue({ id: 'day-zero-version', status: 'published' });
    listEnrollmentsMock.mockResolvedValue([]);
    getDeliveryMock.mockResolvedValue({
      source: 'admin',
      modules: [{
        id: 'day-1',
        dayStart: 1,
        statusVisibility: ['pre_start', 'active', 'paused', 'completed'],
      }],
    });

    const res = makeResponse();
    await handler({ method: 'GET', query: { slug: 'day-zero-empty-program' } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ source: 'admin', modules: [] });
  });

  test('denies cancelled enrollments even when a catalogue entitlement remains', async () => {
    listEnrollmentsMock.mockResolvedValue([enrollment({ status: 'cancelled' })]);
    getSummaryMock.mockResolvedValue(summary({ resolved_status: 'cancelled' }));
    const res = makeResponse();
    await handler({ method: 'GET', query: { slug: 'gut-reset' } } as any, res);
    expect(res.statusCode).toBe(403);
    expect(getDeliveryMock).not.toHaveBeenCalled();
  });

  test('keeps completed members within their historical accessible day', async () => {
    getDeliveryMock.mockResolvedValue({
      source: 'admin',
      modules: [
        { id: 'day-0', moduleType: 'prep', dayStart: 0, dayEnd: 0, statusVisibility: ['pre_start', 'active'] },
        { id: 'day-2', moduleType: 'practice_card', dayStart: 2, dayEnd: 2, statusVisibility: ['active'] },
        { id: 'day-3', moduleType: 'guide', dayStart: 3, dayEnd: 3, statusVisibility: ['active'] },
        { id: 'future', moduleType: 'week', dayStart: 8, dayEnd: 14, statusVisibility: ['active'] },
        { id: 'checkin', moduleType: 'checkin_prompt', dayStart: 2, dayEnd: 2, statusVisibility: ['active'], cta: { label: 'Check in', href: '/check-in' } },
        { id: 'always', moduleType: 'prep', dayStart: null, dayEnd: null, statusVisibility: ['active'] },
      ],
    });
    getSummaryMock.mockResolvedValue(summary({
      current_day: 2,
      resolved_status: 'completed',
    }));
    const res = makeResponse();
    await handler({ method: 'GET', query: { slug: 'gut-reset' } } as any, res);
    expect(res.body.modules.map((module: { id: string }) => module.id)).toEqual([
      'day-0', 'day-2',
    ]);
    expect(res.body.modules.every((module: { cta?: unknown }) => module.cta == null)).toBe(true);
  });

  test('fail-closes a paused response to Day 0 when the reached day is unknown', async () => {
    getDeliveryMock.mockResolvedValue({
      source: 'admin',
      modules: [
        { id: 'day-0', moduleType: 'prep', dayStart: 0, dayEnd: 0, statusVisibility: ['pre_start', 'active', 'paused'] },
        { id: 'day-2', moduleType: 'guide', dayStart: 2, dayEnd: 2, statusVisibility: ['active', 'paused'] },
        { id: 'day-8', moduleType: 'week', dayStart: 8, dayEnd: 14, statusVisibility: ['active', 'paused'] },
        {
          id: 'checkin',
          moduleType: 'checkin_prompt',
          dayStart: 0,
          dayEnd: 0,
          statusVisibility: ['paused'],
          cta: { label: 'Check in', href: '/check-in' },
        },
      ],
    });
    listEnrollmentsMock.mockResolvedValue([enrollment({ status: 'paused' })]);
    getSummaryMock.mockResolvedValue(summary({
      current_day: 0,
      resolved_status: 'paused',
      enrollment: enrollment({ status: 'paused' }),
    }));

    const res = makeResponse();
    await handler({ method: 'GET', query: { slug: 'gut-reset' } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.modules.map((module: { id: string }) => module.id)).toEqual(['day-0']);
  });

  test('keeps paused review modules through the trustworthy reached day', async () => {
    getDeliveryMock.mockResolvedValue({
      source: 'admin',
      modules: [
        { id: 'day-0', moduleType: 'prep', dayStart: 0, dayEnd: 0, statusVisibility: ['paused'] },
        { id: 'day-2', moduleType: 'practice_card', dayStart: 2, dayEnd: 2, statusVisibility: ['active'], cta: { label: 'Open', href: '/open' } },
        { id: 'day-8', moduleType: 'week', dayStart: 8, dayEnd: 14, statusVisibility: ['active'] },
      ],
    });
    listEnrollmentsMock.mockResolvedValue([enrollment({ status: 'paused' })]);
    getSummaryMock.mockResolvedValue(summary({
      current_day: 3,
      resolved_status: 'paused',
      enrollment: enrollment({ status: 'paused' }),
    }));

    const res = makeResponse();
    await handler({ method: 'GET', query: { slug: 'gut-reset' } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.modules.map((module: { id: string }) => module.id)).toEqual(['day-0', 'day-2']);
    expect(res.body.modules.every((module: { cta?: unknown }) => module.cta == null)).toBe(true);
  });
});

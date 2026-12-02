/**
 * Member search must constrain retrieval before ranking and must not enqueue
 * missing-food demand.
 */

const mockOrFilters: string[] = [];
const mockRows: Array<Record<string, unknown>> = [];

jest.mock('@/lib/supabaseServerClient', () => {
  const buildQueryBuilder = (table: string) => {
    const builder: Record<string, unknown> = {};
    const ret = () => builder;
    builder.select = jest.fn(ret);
    builder.eq = jest.fn(ret);
    builder.not = jest.fn(ret);
    builder.is = jest.fn(ret);
    builder.order = jest.fn(ret);
    builder.limit = jest.fn(ret);
    builder.in = jest.fn(ret);
    builder.or = jest.fn((filter: string) => {
      mockOrFilters.push(`${table}:${filter}`);
      return builder;
    });
    builder.insert = jest.fn(() => ({
      then: (resolve: (value: { data: null; error: null }) => void) => resolve({ data: null, error: null }),
    }));
    builder.then = (resolve: (value: { data: unknown[]; error: null }) => void) => {
      resolve({ data: table === 'food_objects' ? mockRows : [], error: null });
    };
    return builder;
  };
  return {
    supabaseAdmin: {
      from: jest.fn((table: string) => buildQueryBuilder(table)),
      rpc: jest.fn(async () => ({ data: [], error: null })),
    },
  };
});

jest.mock('@/lib/missingItems/missingItemRequestServerService', () => ({
  recordMissingItemRequest: jest.fn().mockResolvedValue({ id: 'req-1' }),
}));

import { searchFoods, memberFoodVisibilityFilter } from '../foodServerService';
import { recordMissingItemRequest } from '@/lib/missingItems/missingItemRequestServerService';
import { __resetBrandEvidenceCacheForTests } from '../brandEvidenceCache';

const MEMBER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function row(overrides: Record<string, unknown>) {
  return {
    id: 'food',
    canonical_name: 'Chicken',
    brand_name: null,
    aliases: [],
    source_type: 'common',
    source_provider: 'usda',
    source_id: null,
    source_dataset: 'foundation',
    upc: null,
    serving_size_g: 100,
    serving_unit: 'g',
    serving_description: '100 g',
    household_serving_text: null,
    measures: null,
    calories: 200,
    protein_g: 10,
    carbs_g: 0,
    fat_g: 5,
    fiber_g: 0,
    sugar_g: 0,
    sodium_mg: 0,
    nutrients_extended: {},
    nutrient_provenance: 'usda',
    nutrient_confidence: 'high',
    person_id: null,
    is_verified: true,
    image_url: null,
    category: null,
    tags: [],
    is_deleted: false,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('member food visibility', () => {
  beforeEach(() => {
    mockOrFilters.splice(0, mockOrFilters.length);
    mockRows.splice(0, mockRows.length,
      row({ id: 'shared-chicken', canonical_name: 'Chicken breast' }),
      row({
        id: 'private-chicken',
        canonical_name: 'Chicken private',
        person_id: OTHER,
        source_type: 'user',
        source_provider: 'fine_diet',
      }),
    );
    __resetBrandEvidenceCacheForTests();
    (recordMissingItemRequest as jest.Mock).mockClear();
  });

  it('drops another member row before results and does not record demand', async () => {
    const response = await searchFoods('chicken', MEMBER, {
      memberOwnerId: MEMBER,
      limit: 20,
      debug: true,
    });
    const ids = response.results.map((result) => result.food.id);
    expect(ids).toContain('shared-chicken');
    expect(ids).not.toContain('private-chicken');
    expect(response.debug).toBeUndefined();
    expect(recordMissingItemRequest).not.toHaveBeenCalled();
    expect(mockOrFilters.some((filter) => filter.includes(memberFoodVisibilityFilter(MEMBER)))).toBe(true);
  });
});

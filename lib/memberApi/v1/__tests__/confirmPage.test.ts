process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:9';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'local-test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

describe('confirm page markup', () => {
  it('shows the food, the nutrition, and that nothing is written yet', () => {
    const page = require('@/pages/app/log/confirm/[previewId]').default;
    const html = renderToStaticMarkup(createElement(page, {
      previewId: '11111111-1111-4111-8111-111111111111',
      csrfToken: 'csrf',
      action: 'commit_food_log',
      target: 'Food log',
      occurredAt: '2026-06-02T03:30:00.000Z',
      timeZone: 'America/Chicago',
        summary: null,
        unavailable: false,
      items: [{
        food_id: '33333333-3333-4333-8333-333333333333',
        name: 'Roasted chicken',
        quantity: 150,
        unit: 'g',
        consumed: { calories: 300, protein_g: 15, carbs_g: 0, fat_g: 7.5, fiber_g: 0 },
      }],
    }));
    expect(html).toContain('Roasted chicken');
    expect(html).toContain('150');
    expect(html).toContain('g of Roasted chicken');
    expect(html).toContain('300 kcal');
    expect(html).toContain('15 g protein');
    expect(html).toContain('Food log');
    expect(html).toContain('2026-06-02T03:30:00.000Z');
    expect(html).toContain('Nothing is written until you submit.');
    expect(html).not.toContain('33333333-3333-4333-8333-333333333333');
  });
});

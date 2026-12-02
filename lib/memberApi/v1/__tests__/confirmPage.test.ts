process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:9';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'local-test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { formatJournalWhen } from '../confirmPresentation';

const PREVIEW = '11111111-1111-4111-8111-111111111111';
const OCCURRED = '2026-06-02T03:30:00.000Z';

function render(overrides: Record<string, unknown> = {}): string {
  const page = require('@/pages/app/log/confirm/[previewId]').default;
  return renderToStaticMarkup(createElement(page, {
    previewId: PREVIEW,
    csrfToken: 'csrf',
    action: 'commit_food_log',
    email: 'synthetic-chatgpt-qa@example.com',
    occurredAt: OCCURRED,
    timeZone: 'America/Chicago',
    expiresAt: '2026-06-02T03:45:00.000Z',
    committable: true,
    state: 'review',
    items: [{
      food_id: '33333333-3333-4333-8333-333333333333',
      name: 'Roasted chicken',
      quantity: 150,
      unit: 'g',
      consumed: { calories: 300, protein_g: 15, carbs_g: 6.905, fat_g: 0.085, fiber_g: 0 },
    }],
    ...overrides,
  }));
}

describe('confirm page markup', () => {
  it('shows the action, a rounded nutrient, and a formatted time', () => {
    const html = render();
    expect(html).toContain('Add this to your journal?');
    expect(html).toContain('synthetic-chatgpt-qa@example.com is signed in.');
    expect(html).toContain('Roasted chicken');
    expect(html).toContain('150 g Roasted chicken');
    expect(html).toContain('300 kcal');
    expect(html).toContain('6.9 g carbs');
    expect(html).toContain('0.1 g fat');
    expect(html).toContain(formatJournalWhen(OCCURRED, 'America/Chicago'));
    expect(html).toContain('Approve this entry');
    expect(html).toContain('Cancel');
    expect(html).not.toContain(OCCURRED);
    expect(html).not.toContain('33333333-3333-4333-8333-333333333333');
  });

  it('keeps approved, cancelled, expired, and unavailable distinct from a journal write', () => {
    expect(render({ state: 'approved' })).toContain('ChatGPT can add this');
    expect(render({ state: 'approved' })).not.toContain('saved to your journal');
    expect(render({ state: 'cancelled' })).toContain('Nothing was approved and the journal was not changed.');
    expect(render({ state: 'cancelled' })).toContain('Return to ChatGPT');
    expect(render({ state: 'expired' })).toContain('This approval expired.');
    expect(render({ state: 'expired' })).toContain('Nothing new was saved.');
    expect(render({ state: 'unavailable', email: null, items: [] })).toContain('This approval isn’t available for this account.');
    expect(render({ state: 'reload' })).toContain('Nothing was approved.');
    const blocked = render({ committable: false });
    expect(blocked).toContain('The serving cannot be converted, so it cannot be saved.');
    expect(blocked).not.toContain('Approve this entry');
    const undo = render({ action: 'undo_food_log', items: [] });
    expect(undo).toContain('Remove this journal entry?');
    expect(undo).toContain('Approve removal');
    expect(undo).not.toContain('Roasted chicken');
  });
});

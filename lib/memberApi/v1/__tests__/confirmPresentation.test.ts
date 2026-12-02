import {
  confirmationSentence,
  confirmationUrlFor,
  formatApproveBy,
  formatJournalWhen,
  formatMemberToolText,
  formatNutrientLine,
} from '../confirmPresentation';

const PREVIEW = '11111111-1111-4111-8111-111111111111';

describe('confirmation presentation', () => {
  it('builds an https confirm URL from the site origin only', () => {
    expect(confirmationUrlFor(PREVIEW, 'https://fine-diet-member-qa.vercel.app')).toBe(
      `https://fine-diet-member-qa.vercel.app/app/log/confirm/${PREVIEW}`,
    );
    expect(confirmationUrlFor(PREVIEW, 'https://fine-diet-member-qa.vercel.app/')).toBe(
      `https://fine-diet-member-qa.vercel.app/app/log/confirm/${PREVIEW}`,
    );
    expect(confirmationUrlFor(PREVIEW, 'http://fine-diet-member-qa.vercel.app')).toBeNull();
    expect(confirmationUrlFor('not-a-uuid', 'https://fine-diet-member-qa.vercel.app')).toBeNull();
    expect(confirmationUrlFor(PREVIEW, 'https://user:pass@fine-diet-member-qa.vercel.app')).toBeNull();
  });

  it('puts the absolute URL in a sentence ahead of the JSON tool result', () => {
    const url = `https://fine-diet-member-qa.vercel.app/app/log/confirm/${PREVIEW}`;
    const text = formatMemberToolText({
      action: 'commit_food_log',
      confirmation: { path: `/app/log/confirm/${PREVIEW}`, url },
    });
    expect(text.startsWith(confirmationSentence('commit_food_log', url))).toBe(true);
    expect(text).toContain('\n{');
    expect(JSON.parse(text.slice(text.indexOf('{')))).toMatchObject({ confirmation: { url } });
  });

  it('rounds display nutrients and writes the journal time in the preview zone', () => {
    expect(formatNutrientLine({
      quantity: 118,
      unit: 'g',
      name: 'Banana',
      calories: 52.4,
      protein_g: 0.26,
      carbs_g: 6.905,
      fat_g: 0.085,
      fiber_g: 1,
    })).toBe('118 g Banana. 52 kcal, 0.3 g protein, 6.9 g carbs, 0.1 g fat, 1 g fiber.');
    expect(formatNutrientLine({
      quantity: 100,
      unit: 'g',
      name: 'Rice',
      calories: null,
      protein_g: null,
      carbs_g: null,
      fat_g: null,
      fiber_g: null,
    })).toContain('unknown kcal');
    const when = formatJournalWhen('2026-12-02T01:30:00.000Z', 'America/Chicago');
    expect(when).toBe('Tuesday, December 1, 2026 at 7:30 PM CT.');
    expect(when).not.toContain('2026-12-02T01:30:00.000Z');
    expect(formatJournalWhen('2026-12-02T01:30:00.000Z', null)).toContain('The time zone is unknown.');
    expect(formatApproveBy('2026-12-02T01:47:00.000Z', 'America/Chicago')).toBe('Approve by 7:47 PM CT.');
  });
});

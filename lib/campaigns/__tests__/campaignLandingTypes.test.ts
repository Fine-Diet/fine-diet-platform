import {
  campaignEmailSequenceSchema,
  campaignLandingRecordSchema,
  compositionKey,
  createEmptyEmailSequence,
  emailsKey,
  intendedAssessmentHref,
  landingKey,
} from '../campaignLandingTypes';

describe('campaign landing CMS keys', () => {
  it('keeps landing and assessment slugs independent', () => {
    const parsed = campaignLandingRecordSchema.parse({
      landingSlug: 'discover-your-nutrition-type',
      assessmentSlug: 'eating-typology',
      title: 'Discover Your Nutrition Type',
      destinationMode: 'first-question',
    });

    expect(parsed.landingSlug).toBe('discover-your-nutrition-type');
    expect(parsed.assessmentSlug).toBe('eating-typology');
    expect(landingKey(parsed.landingSlug)).toBe('campaign:landing:discover-your-nutrition-type');
    expect(compositionKey(parsed.landingSlug)).toBe('composition:campaign:discover-your-nutrition-type');
    expect(emailsKey(parsed.landingSlug)).toBe('campaign:emails:discover-your-nutrition-type');
    expect(intendedAssessmentHref(parsed.assessmentSlug, parsed.destinationMode)).toBe(
      '/assessments/eating-typology/start',
    );
  });
});

describe('campaign email drafts', () => {
  it('creates nine disabled no-send drafts', () => {
    const sequence = createEmptyEmailSequence('discover-your-nutrition-type', 'eating-typology');
    const parsed = campaignEmailSequenceSchema.parse(sequence);
    expect(parsed.emails).toHaveLength(9);
    expect(parsed.emails.map((email) => email.key)).toEqual([
      'T0',
      'E1',
      'E2',
      'E3',
      'A1',
      'A2',
      'C1',
      'C2',
      'C3',
    ]);
    expect(parsed.activation).toBe('disabled');
    expect(parsed.deliveryStatus).toBe('not-configured');
    expect(parsed.senderVerified).toBe(false);
  });

  it('rejects a sequence that tries to enable sending', () => {
    const sequence = createEmptyEmailSequence('discover-your-nutrition-type', 'eating-typology');
    const result = campaignEmailSequenceSchema.safeParse({
      ...sequence,
      activation: 'enabled',
    });
    expect(result.success).toBe(false);
  });
});

/**
 * Campaign landing CMS types.
 *
 * Campaign pages are authored as unpublished `site_content` drafts:
 *   campaign:landing:{landingSlug}
 *   composition:campaign:{landingSlug}
 *   campaign:emails:{landingSlug}
 *
 * landingSlug and assessmentSlug are independent first-class fields.
 */

import { z } from 'zod';
import { designSchema } from './emailDesign';

export const CAMPAIGN_LANDING_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const campaignLandingRecordSchema = z
  .object({
    landingSlug: z.string().regex(CAMPAIGN_LANDING_SLUG_RE),
    assessmentSlug: z.string().regex(CAMPAIGN_LANDING_SLUG_RE),
    title: z.string().min(1),
    status: z.enum(['draft', 'published']).default('draft'),
    version: z.number().int().positive().optional(),
    compositionKey: z.string().optional(),
    emailsKey: z.string().optional(),
    entryVariant: z.string().optional(),
    destinationMode: z.enum(['first-question', 'cover']).default('first-question'),
    releaseGate: z.string().optional(),
    notes: z.string().optional(),
    sourcePR: z.string().optional(),
  })
  .passthrough();

export type CampaignLandingRecord = z.infer<typeof campaignLandingRecordSchema>;

export const campaignEmailCategorySchema = z.enum([
  'transactional',
  'education',
  'self-guided',
  'guided-care',
]);

export const campaignEmailDraftSchema = z.object({
  key: z.string().min(1),
  category: campaignEmailCategorySchema,
  timing: z.string(),
  eligibility: z.string(),
  subject: z.string().min(1),
  preheader: z.string(),
  body: z.array(z.string().min(1)).min(1),
  ctaLabel: z.string(),
  ctaDestination: z.string(),
  design: designSchema.optional(),
}).refine(email => !email.design || (email.key !== 'T0' && email.category !== 'transactional'), {
  path: ['design'], message: 'Transactional messages stay live text',
});

export type CampaignEmailDraft = z.infer<typeof campaignEmailDraftSchema>;

export const CAMPAIGN_EMAIL_KEYS = [
  'T0',
  'E1',
  'E2',
  'E3',
  'A1',
  'A2',
  'C1',
  'C2',
  'C3',
] as const;

export const campaignEmailSequenceSchema = z
  .object({
    landingSlug: z.string().regex(CAMPAIGN_LANDING_SLUG_RE),
    assessmentSlug: z.string().regex(CAMPAIGN_LANDING_SLUG_RE),
    version: z.number().int().positive().optional(),
    activation: z.literal('disabled'),
    deliveryStatus: z.literal('not-configured'),
    senderVerified: z.literal(false),
    notes: z.string().optional(),
    sourcePR: z.string().optional(),
    emails: z.array(campaignEmailDraftSchema).length(9),
  })
  .passthrough()
  .superRefine((value, ctx) => {
    const keys = value.emails.map((email) => email.key);
    for (const required of CAMPAIGN_EMAIL_KEYS) {
      if (!keys.includes(required)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Missing required email draft ${required}`,
          path: ['emails'],
        });
      }
    }
  });

export type CampaignEmailSequence = z.infer<typeof campaignEmailSequenceSchema>;

export function landingKey(landingSlug: string): string {
  return `campaign:landing:${landingSlug}`;
}

export function compositionKey(landingSlug: string): string {
  return `composition:campaign:${landingSlug}`;
}

export function emailsKey(landingSlug: string): string {
  return `campaign:emails:${landingSlug}`;
}

export function sanitizeCampaignSlug(slug: string): string {
  return slug.trim().toLowerCase();
}

export function isCampaignSlug(slug: string): boolean {
  return CAMPAIGN_LANDING_SLUG_RE.test(slug);
}

export function intendedAssessmentHref(
  assessmentSlug: string,
  destinationMode: CampaignLandingRecord['destinationMode'] = 'first-question',
): string {
  return destinationMode === 'cover'
    ? `/assessments/${assessmentSlug}`
    : `/assessments/${assessmentSlug}/start`;
}

export function createEmptyEmailSequence(
  landingSlug: string,
  assessmentSlug: string,
): CampaignEmailSequence {
  const emails: CampaignEmailDraft[] = CAMPAIGN_EMAIL_KEYS.map((key) => ({
    key,
    category:
      key === 'T0'
        ? 'transactional'
        : key.startsWith('E')
          ? 'education'
          : key.startsWith('A')
            ? 'self-guided'
            : 'guided-care',
    timing: 'Draft timing',
    eligibility: 'Draft eligibility — sending remains disabled.',
    subject: `${key} draft subject`,
    preheader: `${key} draft preview text`,
    body: [`${key} draft body. Sending is disabled.`],
    ctaLabel: 'Draft CTA',
    ctaDestination: 'Not wired — no-send draft',
  }));

  return {
    landingSlug,
    assessmentSlug,
    version: 1,
    activation: 'disabled',
    deliveryStatus: 'not-configured',
    senderVerified: false,
    notes: 'Nine campaign email drafts. Outbound activation is disabled.',
    emails,
  };
}

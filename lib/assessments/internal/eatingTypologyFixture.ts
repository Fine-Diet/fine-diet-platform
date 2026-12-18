/**
 * Internal Eating Typology factory fixture. Reuses the shared AssessmentRoot,
 * AssessmentProvider and four-choice CMS question schema. No public activation.
 */
import type { AssessmentConfig } from '@/lib/assessmentTypes';
import questionsV1 from '@/content/assessments/eating-typology/questions_v1.json';

export const EATING_TYPOLOGY_FIXTURE_VERSION = 1;
export function getEatingTypologyInternalFixtureConfig(): AssessmentConfig {
  return {
    assessmentType: questionsV1.assessmentType,
    assessmentVersion: EATING_TYPOLOGY_FIXTURE_VERSION,
    questions: questionsV1.questions,
    sections: questionsV1.sections,
    avatars: questionsV1.avatars,
    scoring: {
      thresholds: {
        secondaryAvatarThreshold: 0.15,
        confidenceThresholds: { high: 0.25, medium: 0.1 },
      },
    },
  };
}

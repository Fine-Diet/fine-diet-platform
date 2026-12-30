/**
 * Eating Typology V1.1 (founder-approved wording) scoring adapter.
 * A descriptive, non-clinical behavioral snapshot; no nutritional quality score.
 * Question/result/logic revisions are controlled separately. Q11 and Q12 do not
 * contribute to typology and cannot determine care eligibility or lab packages.
 */
import type { Answer, AssessmentConfig } from '@/lib/assessmentTypes';
import type { AssessmentScoringAdapter } from './types';

export const EATING_TYPOLOGY_ASSESSMENT_TYPE = 'eating-typology';
export const EATING_TYPOLOGY_RULES_VERSION = 'v1';
export const EATING_TYPOLOGY_ADAPTER_ID = 'eating-typology-behavior-v1';
export const EATING_TYPOLOGY_TEMPLATE_ID = 'category-tally-to-persona';
export const EATING_TYPOLOGY_RESULTS_VERSION = 'v1';
export const EATING_TYPOLOGY_OUTCOMES = [
  'rhythm-keeper', 'improviser', 'catch-up-eater',
  'favorites-eater', 'intentional-eater', 'mixed-tendencies',
  'no-clear-pattern',
] as const;
export const EATING_TYPOLOGY_PROFILES = EATING_TYPOLOGY_OUTCOMES.slice(0, 5);
const GROUPS = [
  { id: 'rhythm-keeper', indexes: [1, 6] },
  { id: 'improviser', indexes: [2, 7] },
  { id: 'catch-up-eater', indexes: [3, 8] },
  { id: 'favorites-eater', indexes: [4, 9] },
  { id: 'intentional-eater', indexes: [5, 10] },
] as const;

function readAnswers(answers: Answer[], config: AssessmentConfig): Record<string, number> {
  if (answers.length !== config.questions.length || config.questions.length !== 12) {
    throw new Error('Eating Typology requires 12 completed responses.');
  }
  const byId = new Map(answers.map(answer => [answer.questionId, answer.optionId]));
  if (byId.size !== 12) throw new Error('Duplicate or missing Eating Typology responses.');
  const values: Record<string, number> = {};
  for (let i = 1; i <= 12; i++) {
    const question = config.questions.find(q => q.id === `et-q${i}`);
    if (!question) throw new Error('Question identity missing from Eating Typology content.');
    const selected = byId.get(question.id);
    const option = question.options.find(o => o.id === selected);
    if (!option || typeof option.value !== 'number' || ![0, 1, 2, 3].includes(option.value)) {
      throw new Error('Missing or invalid Eating Typology answer.');
    }
    values[question.id] = option.value;
  }
  return values;
}

export interface EatingTypologyClassification {
  primaryAvatar: typeof EATING_TYPOLOGY_OUTCOMES[number];
  secondaryAvatar?: string;
  scores: Record<string, number>;
}
export function classifyEatingTypology(values: Record<string, number>): EatingTypologyClassification {
  const scores: Record<string, number> = {};
  const supported: string[] = [];
  for (const group of GROUPS) {
    const [a, b] = group.indexes.map(i => values[`et-q${i}`]);
    if (![a,b].every(v => Number.isInteger(v) && v >= 0 && v <= 3)) throw new Error('Invalid typology frequency answer.');
    scores[group.id] = a + b;
    if (a >= 1 && b >= 1 && a+b >= 4) supported.push(group.id);
  }
  supported.sort((a,b) => scores[b]-scores[a] || EATING_TYPOLOGY_PROFILES.indexOf(a as any)-EATING_TYPOLOGY_PROFILES.indexOf(b as any));
  if (!supported.length) return { primaryAvatar: 'no-clear-pattern', scores };
  if (supported.length === 1 || scores[supported[0]] - scores[supported[1]] >= 2) {
    return { primaryAvatar: supported[0] as EatingTypologyClassification['primaryAvatar'], secondaryAvatar: supported[1], scores };
  }
  return { primaryAvatar: 'mixed-tendencies', scores };
}

export const eatingTypologyScoringAdapter: AssessmentScoringAdapter = {
  id: EATING_TYPOLOGY_ADAPTER_ID,
  assessmentType: EATING_TYPOLOGY_ASSESSMENT_TYPE,
  scoringTemplateId: EATING_TYPOLOGY_TEMPLATE_ID,
  description: 'V1 descriptive five-tendency classification; distinct mixed and unclear outcomes, no quality grade.',
  async score({ assessmentType, assessmentVersion, answers, config }) {
    if (assessmentType !== EATING_TYPOLOGY_ASSESSMENT_TYPE || config.assessmentType !== assessmentType) {
      throw new Error('Eating Typology assessment type mismatch.');
    }
    const values = readAnswers(answers, config);
    const result = classifyEatingTypology(values);
    const scoreMap = { ...result.scores, 'mixed-tendencies': 0, 'no-clear-pattern': 0 };
    const normalizedScoreMap = Object.fromEntries(Object.entries(scoreMap).map(([key, value]) => [key,value/6]));
    return {
      assessmentType, assessmentVersion, adapterId: EATING_TYPOLOGY_ADAPTER_ID,
      scoringTemplateId: EATING_TYPOLOGY_TEMPLATE_ID,
      primaryAvatar: result.primaryAvatar, secondaryAvatar: result.secondaryAvatar,
      scoreMap, normalizedScoreMap, confidenceScore: 1,
    };
  },
};

/** Eating Typology V1 category/persona outcome mapping. */
import type { OutcomeMapper, OutcomeMappingInput, PersonaOutcome } from './types';
import { EATING_TYPOLOGY_OUTCOMES, EATING_TYPOLOGY_ASSESSMENT_TYPE } from '../scoring/eatingTypologyAdapter';

export function mapEatingTypologyPersona(input: OutcomeMappingInput): PersonaOutcome {
  if (input.assessmentType !== EATING_TYPOLOGY_ASSESSMENT_TYPE ||
      input.scoringOutput.assessmentType !== input.assessmentType) {
    throw new Error('Eating Typology assessment type mismatch.');
  }
  const id = input.scoringOutput.primaryAvatar;
  if (!EATING_TYPOLOGY_OUTCOMES.some(value => value === id)) {
    throw new Error('Eating Typology produced an undeclared outcome.');
  }
  return { shape: 'persona', personaId: id };
}
export const eatingTypologyPersonaOutcomeMapper: OutcomeMapper = {
  id: 'eating-typology-persona-v1',
  assessmentType: EATING_TYPOLOGY_ASSESSMENT_TYPE,
  shape: 'persona',
  description: 'Versioned nonclinical eating-tendency persona mapping, including mixed and unclear outcomes.',
  map: mapEatingTypologyPersona,
};

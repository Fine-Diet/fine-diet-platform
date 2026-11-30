import { invalid } from './errors';

export type PersonalFoodOrigin = 'member' | 'llm';
export type PersonalFoodEvidence = 'manual' | 'label' | 'estimated';

export interface PersonalFoodNutrients {
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
}

export interface PersonalFoodSpec {
  name: string;
  serving_g: number;
  nutrients: PersonalFoodNutrients;
  origin: PersonalFoodOrigin;
  evidence_class: PersonalFoodEvidence;
  evidence_reference: string | null;
  uncertainty: string | null;
  nutrient_provenance: 'user' | 'label' | 'estimated';
  verification: 'unverified';
  verified: false;
  warning: string | null;
  existing_food_ids: string[];
}

const NUTRIENT_KEYS = ['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g'] as const;

function cleanText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw invalid(`${label} is required.`);
  const text = value.trim();
  if (!text || text.length > max || /[\u0000-\u001f]/.test(text)) throw invalid(`${label} is not valid.`);
  return text;
}

function optionalText(value: unknown, label: string): string | null {
  if (value == null || value === '') return null;
  return cleanText(value, label, 200);
}

function nutrient(value: unknown, label: string): number | null {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw invalid(`${label} must be a finite number of zero or more.`);
  }
  return value;
}

export function parsePersonalFoodSpec(
  input: Record<string, unknown>,
  matches: Array<{ id: string; name: string }>,
): PersonalFoodSpec {
  if ('person_id' in input || 'is_verified' in input || 'verified' in input) {
    throw invalid('Verification and identity are set by the server.');
  }
  const name = cleanText(input.name, 'name', 200);
  const serving = input.serving_g;
  if (typeof serving !== 'number' || !Number.isFinite(serving) || serving <= 0 || serving > 5000) {
    throw invalid('serving_g must be a finite number of grams greater than zero.');
  }
  const rawNutrients = input.nutrients;
  if (!rawNutrients || typeof rawNutrients !== 'object' || Array.isArray(rawNutrients)) {
    throw invalid('nutrients must be an object.');
  }
  const nutrientRecord = rawNutrients as Record<string, unknown>;
  for (const key of Object.keys(nutrientRecord)) {
    if (!NUTRIENT_KEYS.includes(key as (typeof NUTRIENT_KEYS)[number])) {
      throw invalid(`${key} is not a supported nutrient.`);
    }
  }
  const nutrients: PersonalFoodNutrients = {
    calories: nutrient(nutrientRecord.calories, 'calories'),
    protein_g: nutrient(nutrientRecord.protein_g, 'protein_g'),
    carbs_g: nutrient(nutrientRecord.carbs_g, 'carbs_g'),
    fat_g: nutrient(nutrientRecord.fat_g, 'fat_g'),
    fiber_g: nutrient(nutrientRecord.fiber_g, 'fiber_g'),
  };
  const origin = input.origin;
  const evidence = input.evidence_class;
  if (origin !== 'member' && origin !== 'llm') throw invalid('origin must be member or llm.');
  if (evidence !== 'manual' && evidence !== 'label' && evidence !== 'estimated') {
    throw invalid('evidence_class must be manual, label, or estimated.');
  }
  if (origin === 'llm' && evidence !== 'estimated') {
    throw invalid('An LLM origin is an estimate and is not verification.');
  }
  if (origin === 'member' && evidence === 'estimated') {
    throw invalid('A member entry uses manual or label evidence.');
  }
  const nutrientProvenance = evidence === 'label' ? 'label' : evidence === 'estimated' ? 'estimated' : 'user';
  const normalized = name.toLocaleLowerCase();
  const existing = matches.filter((match) => match.name.trim().toLocaleLowerCase() === normalized);
  const warning = macroWarning(nutrients);
  const existingWarning = existing.length > 0
    ? 'A visible food already uses this name. Saving creates a separate personal food.'
    : null;
  return {
    name,
    serving_g: serving,
    nutrients,
    origin,
    evidence_class: evidence,
    evidence_reference: optionalText(input.evidence_reference, 'evidence_reference'),
    uncertainty: optionalText(input.uncertainty, 'uncertainty'),
    nutrient_provenance: nutrientProvenance,
    verification: 'unverified',
    verified: false,
    warning: [warning, existingWarning].filter((item) => item != null).join(' ') || null,
    existing_food_ids: existing.map((match) => match.id),
  };
}

function macroWarning(nutrients: PersonalFoodNutrients): string | null {
  const { calories, protein_g, carbs_g, fat_g } = nutrients;
  if (calories == null || protein_g == null || carbs_g == null || fat_g == null) return null;
  const estimate = protein_g * 4 + carbs_g * 4 + fat_g * 9;
  if (calories === 0) {
    return estimate === 0 ? null : 'Calories do not match the macro estimate.';
  }
  return Math.abs(estimate - calories) / calories > 0.2
    ? 'Calories differ from the macro estimate by more than 20%.'
    : null;
}

export interface PersonalFoodInsert {
  id: string;
  name: string;
  servingG: number;
  calories: number | null;
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
  fiberG: number | null;
  nutrientProvenance: 'user' | 'label' | 'estimated';
  provenance: Record<string, unknown>;
}

export function personalFoodProvenance(
  spec: PersonalFoodSpec,
  personId: string,
): Record<string, unknown> {
  return {
    origin: spec.origin,
    evidence_class: spec.evidence_class,
    evidence_reference: spec.evidence_reference,
    uncertainty: spec.uncertainty,
    verification: 'unverified',
    verified: false,
    actor_person_id: personId,
    nutrient_provenance: spec.nutrient_provenance,
  };
}

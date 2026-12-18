/**
 * Fine Diet general eating typology: INTERNAL review prototype.
 * Versioned, deterministic and entirely side-effect-free. Not a validated health measure.
 * This module does not register a public assessment or persist any responses.
 */
export const TYPOLOGY_VERSION = Object.freeze({
  questions: '1.0.0',
  results: '1.0.0',
  rules: '1.0.0',
  recommendations: '1.0.0',
});

export const PROFILE_IDS = ['rhythm', 'improviser', 'catchup', 'favorites', 'intentional'] as const;
export type ProfileId = typeof PROFILE_IDS[number];
export type ResponseValue = 0 | 1 | 2 | 3 | 'unsure';
export type AnswerRecord = Record<string, string | number>;
export const FREQUENCY_OPTIONS: ReadonlyArray<{ value: ResponseValue; label: string }> = [
  { value: 0, label: '0 days' }, { value: 1, label: '1–2 days' },
  { value: 2, label: '3–4 days' }, { value: 3, label: '5–7 days' },
  { value: 'unsure', label: 'Not sure / prefer not to answer' },
];

export const PROFILES: Record<ProfileId, { label: string; description: string; explore: string }> = {
  rhythm: {
    label: 'The Rhythm Keeper',
    description: 'Your eating often follows a familiar rhythm. Meal times and routines may help make decisions easier. This does not tell us what you eat or whether a routine meets your needs.',
    explore: 'Notice which part of your usual eating routine is easiest to maintain, and which part changes on a busy day.',
  },
  improviser: {
    label: 'The Improviser',
    description: 'You often adapt food choices to what the day brings. Being flexible can be useful; it does not automatically mean your eating lacks structure or quality.',
    explore: 'Think of two food options you enjoy and can access on a busy day. Notice when having them available makes decisions easier.',
  },
  catchup: {
    label: 'The Catch-Up Eater',
    description: 'Other demands sometimes push eating later than you intended. This describes meal timing, not how much you eat or your health.',
    explore: 'Notice what happens just before you postpone eating and whether you would like an earlier opportunity.',
  },
  favorites: {
    label: 'The Favorites Eater',
    description: 'Familiar foods, favorites, and eating rituals often have a place in your day. Enjoyment and familiarity do not tell us whether your overall eating is nutritionally adequate.',
    explore: 'Think of a favorite meal and what makes it appealing. If you are curious, explore a variation that preserves what you enjoy.',
  },
  intentional: {
    label: 'The Intentional Eater',
    description: 'Personal goals and priorities often influence your food choices. Deliberate choices are not, by themselves, proof of dietary quality.',
    explore: 'Choose one personal food-related goal and notice how it fits with your everyday circumstances.',
  },
};

export const FREQUENCY_QUESTIONS: ReadonlyArray<{ id: string; prompt: string; profile: ProfileId }> = [
  { id: 'q1', prompt: 'I ate my main meals at roughly the same times.', profile: 'rhythm' },
  { id: 'q2', prompt: 'I decided what to eat when it was time to eat, rather than in advance.', profile: 'improviser' },
  { id: 'q3', prompt: 'I put off eating longer than I intended because I was occupied with other things.', profile: 'catchup' },
  { id: 'q4', prompt: 'I returned to foods or meals that were familiar favorites.', profile: 'favorites' },
  { id: 'q5', prompt: 'I planned at least one food choice ahead of time with a personal nutrition goal in mind.', profile: 'intentional' },
  { id: 'q6', prompt: 'I followed a familiar sequence of meals or snacks during the day.', profile: 'rhythm' },
  { id: 'q7', prompt: 'I adapted what I ate to the food options or circumstances available at the time.', profile: 'improviser' },
  { id: 'q8', prompt: 'I ate later than I had intended because I had missed an earlier opportunity to eat.', profile: 'catchup' },
  { id: 'q9', prompt: 'I looked forward to a particular favorite food, snack or eating ritual.', profile: 'favorites' },
  { id: 'q10', prompt: 'I made a food choice deliberately because it suited a personal goal or priority.', profile: 'intentional' },
];
export const GOALS = [
  { value: 'routine', label: 'Find a meal routine that works for me' },
  { value: 'choices', label: 'Make food choices that fit my everyday life' },
  { value: 'feel', label: 'Understand how my eating relates to how I feel or perform' },
  { value: 'variety', label: 'Explore food variety or meal ideas' },
  { value: 'curious', label: "I'm simply curious about my habits" },
  { value: 'other', label: 'Something else / not sure' },
] as const;
export const SUPPORT = [
  { value: 'app', label: 'A self-guided tool to notice patterns and make changes on my own' },
  { value: 'care', label: 'Individualized guidance from a nutrition professional' },
  { value: 'education', label: 'Free resources and practical ideas I can explore at my own pace' },
  { value: 'results', label: 'No additional support right now — just show my results' },
  { value: 'unsure', label: "I'm not sure yet" },
] as const;
export const QUESTIONS = [
  ...FREQUENCY_QUESTIONS.map(({ id, prompt }) => ({ id, prompt })),
  { id: 'q11', prompt: 'What would you most like to learn or work on right now?' },
  { id: 'q12', prompt: 'What kind of support, if any, would you prefer right now?' },
] as const;

export interface TypologyResult {
  kind: 'single' | 'mixed' | 'unclear' | 'incomplete';
  primary: ProfileId | null;
  displayed: ProfileId[];
  secondary: ProfileId[];
  scores: Record<ProfileId, number | null>;
  heading: string;
  explanation: string;
  action: string;
  nextStep: { label: string; description: string };
}

const allowedNumbers = [0, 1, 2, 3];
function isFrequency(value: unknown): value is number {
  return typeof value === 'number' && allowedNumbers.includes(value);
}
function recommendation(choice: unknown): TypologyResult['nextStep'] {
  switch (choice) {
    case 'app': return { label: 'Explore Nutrition OS', description: 'See how a self-guided experience can help you notice your eating patterns. No purchase is needed to read these results.' };
    case 'care': return { label: 'Learn about personalized nutrition support', description: 'Explore practitioner-led support and private suitability review. This quiz does not choose a care or lab package.' };
    case 'education': return { label: 'Keep exploring for free', description: 'Explore educational resources at your own pace. Any future email subscription would require separate consent.' };
    default: return { label: 'Keep your result', description: 'You can use this observation without buying anything or signing up for marketing.' };
  }
}

/** Explicit result rules; returns no label for insufficient/incomplete data. */
export function classifyTypology(answers: AnswerRecord): TypologyResult {
  const scores = {} as Record<ProfileId, number | null>;
  const completed = FREQUENCY_QUESTIONS.every(({ id }) => isFrequency(answers[id]));
  for (const profile of PROFILE_IDS) {
    const pair = FREQUENCY_QUESTIONS.filter(q => q.profile === profile).map(q => answers[q.id]);
    scores[profile] = pair.every(isFrequency) ? (pair[0] as number) + (pair[1] as number) : null;
  }
  const nextStep = recommendation(answers.q12);
  const base = { scores, nextStep };
  if (!completed) return { ...base, kind: 'incomplete', primary: null, displayed: [], secondary: [], heading: 'A little more to discover', explanation: 'Some answers were skipped or marked uncertain. We cannot confidently assign an eating tendency from this snapshot.', action: 'Notice how your eating decisions happen over a few ordinary days, if you wish.' };
  const supported = PROFILE_IDS.filter(p => scores[p] !== null && (scores[p] as number) >= 4 &&
    FREQUENCY_QUESTIONS.filter(q => q.profile === p).every(q => (answers[q.id] as number) >= 1));
  const sorted = supported.slice().sort((a, b) => (scores[b] as number) - (scores[a] as number));
  if (!sorted.length) return { ...base, kind: 'unclear', primary: null, displayed: [], secondary: [], heading: 'No single pattern stands out', explanation: 'Your answers do not point strongly to any one recurring tendency in the past week. That is a meaningful result, not a failed assessment.', action: 'If you feel curious, notice what influences your food decisions over the next few days.' };
  if (sorted.length === 1 || (scores[sorted[0]] as number) - (scores[sorted[1]] as number) >= 2) {
    const primary = sorted[0];
    return { ...base, kind: 'single', primary, displayed: [primary], secondary: sorted.slice(1), heading: PROFILES[primary].label, explanation: PROFILES[primary].description, action: PROFILES[primary].explore };
  }
  const high = scores[sorted[0]] as number;
  const displayed = sorted.filter(p => high - (scores[p] as number) <= 1);
  return { ...base, kind: 'mixed', primary: null, displayed, secondary: sorted.filter(p => !displayed.includes(p)), heading: 'Your eating has a few different sides', explanation: 'More than one tendency stands out. These patterns can coexist and may change with your circumstances.', action: 'Choose a pattern below that feels familiar and try its small observation exercise.' };
}

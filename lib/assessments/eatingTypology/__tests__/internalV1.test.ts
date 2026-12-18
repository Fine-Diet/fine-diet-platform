import { classifyTypology, FREQUENCY_QUESTIONS, PROFILES, TYPOLOGY_VERSION, type AnswerRecord } from '../internalV1';

const every = (value: number): AnswerRecord => Object.fromEntries(FREQUENCY_QUESTIONS.map(q => [q.id, value]));
const byProfile = (values: Record<string, [number, number]>): AnswerRecord => {
  const counts: Record<string, number> = {};
  const answers: AnswerRecord = {};
  for (const q of FREQUENCY_QUESTIONS) {
    const i = counts[q.profile] || 0;
    answers[q.id] = values[q.profile][i];
    counts[q.profile] = i + 1;
  }
  return answers;
};

describe('eating typology internal V1 - deterministic, versioned and nonclinical', () => {
  it('declares distinct question/result/rule/recommendation revisions', () => {
    expect(TYPOLOGY_VERSION.questions).toBe('1.0.0');
    expect(TYPOLOGY_VERSION.results).toBe('1.0.0');
    expect(TYPOLOGY_VERSION.rules).toBe('1.0.0');
    expect(TYPOLOGY_VERSION.recommendations).toBe('1.0.0');
  });
  it('keeps all five names distinct', () => {
    expect(new Set(Object.values(PROFILES).map(x => x.label)).size).toBe(5);
  });
  it('assigns a single profile only on supported evidence', () => {
    const r = classifyTypology(byProfile({ rhythm:[3,3], improviser:[1,1], catchup:[0,0], favorites:[1,2], intentional:[2,2] }));
    expect(r.kind).toBe('single');
    expect(r.primary).toBe('rhythm');
    expect(r.secondary).toEqual(['intentional']);
  });
  it('shows mixed profile on tied top results', () => {
    const r = classifyTypology(byProfile({ rhythm:[3,2], improviser:[2,3], catchup:[0,0], favorites:[1,1], intentional:[1,1] }));
    expect(r.kind).toBe('mixed');
    expect(r.displayed).toEqual(['rhythm','improviser']);
  });
  it('does not assign a top type if evidence is weak', () => {
    const r = classifyTypology(every(0));
    expect(r.kind).toBe('unclear');
    expect(r.primary).toBeNull();
  });
  it('does not assign a type on missing or unsure answers', () => {
    expect(classifyTypology({ ...every(2), q2:'unsure' }).kind).toBe('incomplete');
    expect(classifyTypology({ ...every(2), q4:undefined as unknown as number }).primary).toBeNull();
  });
  it('keeps purpose and support preference out of profile scoring', () => {
    const base = every(3);
    const app = classifyTypology({ ...base, q11:'routine', q12:'app' });
    const care = classifyTypology({ ...base, q11:'feel', q12:'care' });
    expect(app.kind).toBe(care.kind);
    expect(app.displayed).toEqual(care.displayed);
    expect(app.nextStep.label).not.toBe(care.nextStep.label);
  });
  it('treats all five equally strong types as mixed', () => {
    const r = classifyTypology(every(3));
    expect(r.kind).toBe('mixed');
    expect(r.displayed).toHaveLength(5);
  });
  it('protects a preference for only results from sales recommendations', () => {
    const r = classifyTypology({ ...every(3), q12:'results' });
    expect(r.nextStep.label).toBe('Keep your result');
  });
  it('does not count a single high response as a pattern', () => {
    const r = classifyTypology(byProfile({ rhythm:[3,0], improviser:[0,0], catchup:[0,0], favorites:[0,0], intentional:[0,0] }));
    expect(r.kind).toBe('unclear');
  });
});

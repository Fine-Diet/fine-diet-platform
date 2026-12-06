/**
 * Assessment analytics insert contract.
 *
 * `scripts/createAssessmentTables.sql` stores `event_type` and `metadata`.
 * The previous handler wrote `event_name` and `properties` and returned HTTP 200
 * when the insert failed. This mapper is the candidate contract. Hosted
 * Supabase was not queried, so production release stays unauthorized until
 * that table is confirmed.
 */

export interface AssessmentEventInput {
  assessmentType: string;
  assessmentVersion?: number;
  sessionId: string;
  eventType: string;
  primaryAvatar?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AssessmentEventRow {
  assessment_type: string;
  assessment_version: number;
  session_id: string;
  event_type: string;
  primary_avatar: string | null;
  metadata: Record<string, unknown>;
}

export function buildAssessmentEventRows(events: AssessmentEventInput[]): AssessmentEventRow[] {
  return events.map((event) => ({
    assessment_type: event.assessmentType,
    assessment_version: event.assessmentVersion || 1,
    session_id: event.sessionId,
    event_type: event.eventType,
    primary_avatar: event.primaryAvatar || null,
    metadata: event.metadata || {},
  }));
}

export interface AssessmentEventFailure {
  success: false;
  inserted: 0;
  counted: false;
  error: string;
}

export function assessmentEventFailure(error: string): AssessmentEventFailure {
  return { success: false, inserted: 0, counted: false, error };
}

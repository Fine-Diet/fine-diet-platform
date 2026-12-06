/**
 * Assessment analytics insert contract.
 *
 * `scripts/createAssessmentTables.sql` stores `event_type` and `metadata`.
 * Production commit 7a292095 stores `event_name` and `properties`.
 * The insert accepts either shape: it writes the script columns first, and
 * retries the production columns only when that insert reports those columns
 * are missing. It does not query the hosted database for the schema, and a
 * failed insert stays uncounted.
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

export interface AssessmentEventNameRow {
  assessment_type: string;
  assessment_version: number;
  session_id: string;
  event_name: string;
  primary_avatar: string | null;
  properties: Record<string, unknown>;
}

export function buildAssessmentEventNameRows(events: AssessmentEventInput[]): AssessmentEventNameRow[] {
  return events.map((event) => ({
    assessment_type: event.assessmentType,
    assessment_version: event.assessmentVersion || 1,
    session_id: event.sessionId,
    event_name: event.eventType,
    primary_avatar: event.primaryAvatar || null,
    properties: event.metadata || {},
  }));
}

/** True only when the error says this column is absent. A constraint failure is not a missing column. */
export function isMissingAssessmentColumn(message: string, column: string): boolean {
  const lower = message.toLowerCase();
  if (!lower.includes(column.toLowerCase())) return false;
  return (
    lower.includes('does not exist') ||
    lower.includes('could not find') ||
    lower.includes('schema cache') ||
    lower.includes('undefined column')
  );
}

export interface AssessmentInsertAttempt {
  error?: { message: string } | null;
  count?: number;
}

/**
 * Write one batch in whichever column pair the table has.
 * A successful first insert is not repeated. A non-column error is not retried.
 */
export async function insertAssessmentEventsAcceptingEitherShape(
  insert: (rows: AssessmentEventRow[] | AssessmentEventNameRow[]) => Promise<AssessmentInsertAttempt>,
  events: AssessmentEventInput[],
): Promise<{ ok: true; inserted: number } | { ok: false; message: string }> {
  const primary = buildAssessmentEventRows(events);
  const first = await insert(primary);
  if (!first.error) return { ok: true, inserted: first.count ?? primary.length };
  const missingPrimary =
    isMissingAssessmentColumn(first.error.message, 'event_type') ||
    isMissingAssessmentColumn(first.error.message, 'metadata');
  if (!missingPrimary) return { ok: false, message: first.error.message };
  const alternate = buildAssessmentEventNameRows(events);
  const second = await insert(alternate);
  if (!second.error) return { ok: true, inserted: second.count ?? alternate.length };
  return { ok: false, message: second.error.message };
}

export function assessmentEventFailure(error: string): AssessmentEventFailure {
  return { success: false, inserted: 0, counted: false, error };
}

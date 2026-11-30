import { timingSafeEqual } from 'crypto';
import type { NextApiRequest } from 'next';
import { ASSESSMENT_SESSION_HEADER } from '@/lib/assessmentSession';

export type AssessmentSubmissionViewer = 'owner' | 'guest';

export interface AssessmentSubmissionAccessRow {
  session_id: string | null;
  user_id: string | null;
}

const RESULT_METADATA_KEYS = ['resultsPackRef', 'questionsRef', 'secondary_modifier', 'confidence_label'] as const;

export function presentedAssessmentSession(req: NextApiRequest): string | undefined {
  const raw = req.headers[ASSESSMENT_SESSION_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || value.length > 200) return undefined;
  return value;
}

export function assessmentSessionMatches(presented: string | undefined, stored: string | null): boolean {
  if (!presented || !stored) return false;
  const left = Buffer.from(presented);
  const right = Buffer.from(stored);
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

/**
 * The owning account may read from any browser. A guest may read only by
 * presenting the session id stored in that browser. Any other account or
 * session is denied.
 */
export function assessmentSubmissionViewer(
  row: AssessmentSubmissionAccessRow,
  userId: string | null,
  presentedSessionId: string | undefined,
): AssessmentSubmissionViewer | null {
  if (userId && row.user_id && userId === row.user_id) return 'owner';
  if (assessmentSessionMatches(presentedSessionId, row.session_id)) return 'guest';
  return null;
}

export function projectAssessmentSubmission<T extends AssessmentSubmissionAccessRow & {
  metadata?: Record<string, unknown> | null;
  email?: string | null;
}>(row: T, viewer: AssessmentSubmissionViewer) {
  const source = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const metadata: Record<string, unknown> = {};
  for (const key of RESULT_METADATA_KEYS) {
    if (source[key] !== undefined) metadata[key] = source[key];
  }
  const { session_id: storedSessionId, ...rest } = row;
  const projected = {
    ...rest,
    email: row.email ?? null,
    user_id: viewer === 'owner' ? row.user_id : null,
    metadata,
  };
  if (viewer === 'owner' && typeof storedSessionId === 'string' && storedSessionId.length > 0) {
    return { ...projected, session_id: storedSessionId };
  }
  return projected;
}
